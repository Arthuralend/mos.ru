'use strict';

const { discover } = require('./discover');
const { search } = require('./search');
const { SessionLost } = require('./emias');
const { human, toMs, jitter, sleep } = require('./util');

const DISCOVER_EVERY = 10 * 60000;   // список направлений/записей обновляем раз в 10 минут
const RENOTIFY_AFTER = 30 * 60000;   // одно и то же окно — не чаще раза в 30 минут
const MIN_INTERVAL = 30;             // не чаще раза в 30 секунд, как и оригинал

function createWatcher({ store, emias, push, now = Date.now, log = console }) {
  let timer = null;
  let running = false;
  let stopped = true;
  const results = {};               // id → { at, slots, note, error }

  const st = () => store.data.status;

  async function refreshOptions(force) {
    if (!force && now() - (store.data.optionsAt || 0) < DISCOVER_EVERY && store.data.options.length) return;
    store.data.options = await discover(emias, now());
    store.data.optionsAt = now();
    store.save();
  }

  async function onSessionLost() {
    st().sessionLost = true;
    st().lastError = new SessionLost().message;
    if (!st().sessionLostNotified) {
      st().sessionLostNotified = true;
      await push.send({ title: 'ЕМИАС: нужно войти заново', body: 'Откройте emias.info, войдите и нажмите закладку «→ уведомления».', url: 'https://emias.info/' });
    }
    store.save();
  }

  async function notifyNew(o, slots) {
    // present — окна, которые были при прошлой проверке; notified — когда о
    // каком окне уже сообщали. Сообщаем только о только что появившихся окнах.
    const known = (store.data.known = store.data.known || {});
    const state = known[o.id] || { present: [], notified: {} };
    const present = new Set(state.present);
    const key = (s) => `${s.resourceId}|${s.start}`;
    const fresh = slots.filter((s) => !present.has(key(s)) && now() - (state.notified[key(s)] || 0) > RENOTIFY_AFTER);
    if (fresh.length) {
      const best = fresh[0];
      const more = fresh.length > 1 ? ` (+ ещё ${fresh.length - 1})` : '';
      const sent = await push.send({
        title: `Окно: ${o.title}`,
        body: `${human(toMs(best.start))}${more}\n${best.doctor}${best.address ? ', ' + best.address : ''}`,
        url: 'https://emias.info/',
        tag: o.id,
      });
      for (const s of fresh) state.notified[key(s)] = now();
      log.log(`[${new Date().toISOString()}] ${o.title}: новых окон ${fresh.length}, уведомлений ${sent}`);
    }
    for (const [k, at] of Object.entries(state.notified)) if (now() - at > 86400000) delete state.notified[k];
    state.present = slots.map(key);
    known[o.id] = state;
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      if (!store.data.emias) { st().lastError = 'Нет входа в ЕМИАС — подключите его на странице «Вход в ЕМИАС».'; return; }
      if (st().sessionLost) return;
      await emias.keepAlive();
      await refreshOptions(false);
      const active = store.data.options.filter((o) => store.data.targets[o.id] && store.data.targets[o.id].enabled);
      for (const o of active) {
        try {
          const r = await search(emias, o, store.data.targets[o.id], { now: now() });
          results[o.id] = { at: now(), slots: r.slots.slice(0, 30), note: r.note, error: null };
          await notifyNew(o, r.slots);
        } catch (e) {
          if (e instanceof SessionLost) throw e;
          results[o.id] = { at: now(), slots: (results[o.id] && results[o.id].slots) || [], note: null, error: e.message };
        }
        await sleep(1000);
      }
      st().lastCheck = now();
      st().lastError = null;
    } catch (e) {
      if (e instanceof SessionLost) await onSessionLost();
      else { st().lastError = e.message; log.error('watcher:', e.message); }
    } finally {
      store.save();
      running = false;
    }
  }

  function schedule() {
    if (stopped) return;
    const sec = Math.max(MIN_INTERVAL, Number(store.data.settings.intervalSec) || 60);
    timer = setTimeout(async () => { await tick(); schedule(); }, jitter(sec * 1000));
  }

  return {
    start() { if (!stopped) return; stopped = false; tick().finally(schedule); },
    stop() { stopped = true; clearTimeout(timer); },
    tick,
    refreshOptions,
    results: () => results,
    // Новый вход в ЕМИАС: сбрасываем «сессия потеряна» и сразу проверяем.
    async onNewLogin() {
      st().sessionLost = false;
      st().sessionLostNotified = false;
      st().lastError = null;
      store.save();
      await refreshOptions(true);
      tick();
    },
  };
}

module.exports = { createWatcher };
