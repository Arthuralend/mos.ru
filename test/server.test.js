'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../src/server');
const { hashPassword } = require('../src/auth');
const { fakeEmias } = require('./fake-emias');

async function start() {
  const fake = fakeEmias({ slotsByResource: { 1: ['2099-06-03T15:00:00'] } });
  const app = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'emias-srv-')), publicUrl: 'https://example.test', fetch: fake.fetch, secureCookie: false, startWatcher: false });
  app.store.data.password = hashPassword('correct horse');
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let cookie = '';
  const call = async (p, body, headers = {}) => {
    const r = await fetch(base + p, body === undefined ? { headers: { cookie, ...headers } } : {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: JSON.stringify(body),
    });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: r.status, json: await r.json().catch(() => null), headers: r.headers };
  };
  return { app, call, base, fake, close: () => new Promise((r) => app.server.close(r)) };
}

test('без пароля API закрыт, с паролем — открыт', async () => {
  const s = await start();
  try {
    assert.strictEqual((await s.call('/api/state')).status, 401);
    assert.strictEqual((await s.call('/api/login', { password: 'wrong' })).status, 401);
    assert.strictEqual((await s.call('/api/state')).status, 401);
    assert.strictEqual((await s.call('/api/login', { password: 'correct horse' })).status, 200);
    const st = await s.call('/api/state');
    assert.strictEqual(st.status, 200);
    assert.strictEqual(st.json.emiasConnected, false);
    assert.ok(st.json.vapidKey);
  } finally { await s.close(); }
});

test('подбор пароля ограничен', async () => {
  const s = await start();
  try {
    for (let i = 0; i < 10; i++) await s.call('/api/login', { password: 'x' + i });
    assert.strictEqual((await s.call('/api/login', { password: 'correct horse' })).status, 429);
  } finally { await s.close(); }
});

test('POST с чужого сайта отклоняется', async () => {
  const s = await start();
  try {
    assert.strictEqual((await s.call('/api/login', { password: 'correct horse' }, { Origin: 'https://evil.test' })).status, 403);
  } finally { await s.close(); }
});

test('подключение ЕМИАС, выбор цели, ответ без полного номера полиса', async () => {
  const s = await start();
  try {
    await s.call('/api/login', { password: 'correct horse' });
    const r = await s.call('/api/emias', { access: 'good', refresh: 'r1', oms: '1234567890123456', birth: '1990-01-01' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.state.options.length, 2);
    assert.strictEqual(r.json.state.identity.oms, '…3456');
    assert.ok(!JSON.stringify(r.json).includes('"good"'), 'токен не должен уходить на страницу');
    const t = await s.call('/api/target', { id: 'appt:900', enabled: true, timeFrom: '9:00', weekdays: [1, 9], doctor: 'петров' });
    assert.deepStrictEqual([t.json.target.timeFrom, t.json.target.weekdays, t.json.target.doctor], ['', [1], 'петров']);
    assert.strictEqual((await s.call('/api/target', { id: 'nope', enabled: true })).status, 404);
  } finally { await s.close(); }
});

test('статика и запрет выхода за папку public', async () => {
  const s = await start();
  try {
    const r = await fetch(s.base + '/');
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
    assert.strictEqual((await fetch(s.base + '/sw.js')).headers.get('service-worker-allowed'), '/');
    assert.strictEqual((await fetch(s.base + '/%2e%2e/package.json')).status, 404);
    assert.strictEqual((await fetch(s.base + '/connect')).status, 200);
  } finally { await s.close(); }
});
