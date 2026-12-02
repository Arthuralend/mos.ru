'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../src/store');
const { createEmias, SessionLost } = require('../src/emias');
const { discover } = require('../src/discover');
const { search, textMatches } = require('../src/search');
const { createWatcher } = require('../src/watcher');
const { fakeEmias } = require('./fake-emias');

const NOW = Date.parse('2099-06-01T09:00:00+03:00');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'emias-'));

function setup(opts) {
  const fake = fakeEmias(opts);
  const store = createStore(tmp());
  store.data.emias = { access: 'good', refresh: 'r1', at: NOW, ttl: 3600000 };
  store.data.identity = { oms: '1234567890123456', birth: '1990-01-01' };
  const emias = createEmias({ store, fetch: fake.fetch, now: () => NOW });
  return { fake, store, emias };
}

test('discover: направление и запись', async () => {
  const { emias, fake } = setup();
  const opts = await discover(emias, NOW);
  assert.deepStrictEqual(opts.map((o) => [o.id, o.kind]), [['appt:900', 'shiftDoctor'], ['ref:101', 'bookDoctor']]);
  // В каждый запрос подставлены полис и дата рождения, токен — в заголовке EI-Token.
  assert.strictEqual(fake.calls[0].body.omsNumber, '1234567890123456');
  assert.strictEqual(fake.calls[0].body.birthDate, '1990-01-01');
  assert.strictEqual(fake.calls[0].headers['EI-Token'], 'good');
});

test('search: фильтры по времени, врачу и «раньше текущей записи»', async () => {
  const { emias } = setup({ slotsByResource: {
    1: ['2099-06-01T09:10:00', '2099-06-03T08:00:00', '2099-06-03T15:00:00', '2099-06-12T09:00:00'],
    2: ['2099-06-04T11:00:00'],
  } });
  const [appt] = await discover(emias, NOW);
  const r = await search(emias, appt, { timeFrom: '09:00', timeTo: '16:00', earlierOnly: true }, { now: NOW, pauseMs: 0 });
  // 09:10 сегодня — слишком скоро; 08:00 — раньше окна; 12 июня — позже текущей записи.
  assert.deepStrictEqual(r.slots.map((s) => s.start), ['2099-06-03T15:00:00', '2099-06-04T11:00:00']);
  assert.strictEqual(r.slots[0].doctor, 'Петров П.П.');
  const r2 = await search(emias, appt, { doctor: 'сидоров', earlierOnly: true }, { now: NOW, pauseMs: 0 });
  assert.deepStrictEqual(r2.slots.map((s) => s.doctor), ['Сидоров С.С.']);
});

test('search: недоступный врач не опрашивается', async () => {
  const { emias, fake } = setup();
  const [, ref] = await discover(emias, NOW);
  await search(emias, ref, {}, { now: NOW, pauseMs: 0 });
  const asked = fake.calls.filter((c) => c.path.endsWith('getAvailableResourceScheduleInfo')).map((c) => c.body.availableResourceId);
  assert.deepStrictEqual(asked, [1, 2]);
  assert.ok(fake.calls.filter((c) => c.path.endsWith('getAvailableResourceScheduleInfo')).every((c) => c.body.referralId === 101));
});

test('textMatches', () => {
  assert.ok(textMatches('Петров П.П.', 'иванов, петров'));
  assert.ok(!textMatches('Петров П.П.', 'иванов'));
  assert.ok(textMatches('Королёв', 'королев'));
  assert.ok(textMatches('что угодно', ''));
});

test('401 → продление входа и повтор', async () => {
  const { store, emias, fake } = setup({ tokenOk: (t) => t === 'fresh', refreshTo: 'fresh' });
  await discover(emias, NOW);
  assert.strictEqual(store.data.emias.access, 'fresh');
  assert.strictEqual(store.data.emias.refresh, 'r2');
  assert.ok(fake.calls.some((c) => c.path === '/web-api/refreshTokens/'));
});

test('вход не продлевается → SessionLost', async () => {
  const { emias } = setup({ tokenOk: () => false, refreshTo: null });
  await assert.rejects(discover(emias, NOW), SessionLost);
});

test('watcher: уведомляет только о новых окнах, теряя вход — просит войти один раз', async () => {
  const slots = { 1: ['2099-06-03T15:00:00'], 2: [] };
  const { store, emias } = setup({ slotsByResource: slots });
  const sent = [];
  const push = { send: async (p) => { sent.push(p); return 1; } };
  let now = NOW;
  const w = createWatcher({ store, emias, push, now: () => now, log: { log() {}, error() {} } });
  await w.refreshOptions(true);
  store.data.targets['appt:900'] = { enabled: true, earlierOnly: true };

  await w.tick();
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].body, /3 июн/);

  await w.tick();                              // то же окно — молчим
  assert.strictEqual(sent.length, 1);

  slots[2].push('2099-06-02T12:00:00');        // появилось новое окно
  await w.tick();
  assert.strictEqual(sent.length, 2);
  assert.match(sent[1].body, /2 июн/);

  store.data.emias.access = 'bad';             // вход закончился
  emias.refresh = async () => false;
  const fake2 = fakeEmias({ tokenOk: () => false, refreshTo: null });
  const emias2 = createEmias({ store, fetch: fake2.fetch, now: () => now });
  const w2 = createWatcher({ store, emias: emias2, push, now: () => now, log: { log() {}, error() {} } });
  await w2.tick();
  await w2.tick();
  assert.strictEqual(sent.length, 3);
  assert.match(sent[2].title, /войти заново/);
  assert.strictEqual(store.data.status.sessionLost, true);
});

test('state.json — права 600', () => {
  const store = createStore(tmp());
  store.save();
  assert.strictEqual(fs.statSync(store.file).mode & 0o777, 0o600);
});
