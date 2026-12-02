'use strict';

// Клиент ЕМИАС. Адреса, заголовки и тела запросов — те же, что в
// emias-slot-hunter (MIT, github.com/polinalamponi/emias-slot-hunter),
// только запросы идут с сервера, а не из вкладки браузера.
// Здесь только ЧТЕНИЕ: списки направлений/записей и расписание.
// Записи на приём, переноса и отмены в этом коде нет.

const { decodeJwt } = require('./util');

const BASE = 'https://emias.info';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

class SessionLost extends Error {
  constructor() { super('Вход в ЕМИАС закончился. Откройте emias.info, войдите и нажмите закладку «→ уведомления».'); this.name = 'SessionLost'; }
}
class EmiasError extends Error {
  constructor(message, status) { super(message); this.name = 'EmiasError'; this.status = status; }
}

function createEmias({ store, fetch = globalThis.fetch, now = Date.now }) {
  let backoffUntil = 0;
  const commonHeaders = { Accept: 'application/json', 'X-App': 'portal', 'User-Agent': UA, Origin: BASE, Referer: BASE + '/' };

  const auth = () => store.data.emias;

  async function refresh() {
    const a = auth();
    if (!a || !a.refresh) return false;
    let r;
    try {
      r = await fetch(BASE + '/web-api/refreshTokens/', {
        method: 'POST',
        headers: { ...commonHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: a.refresh }),
      });
    } catch (e) { return false; }
    const j = r.ok ? await r.json().catch(() => null) : null;
    if (!j || !j.access_token) return false;
    store.data.emias = { access: j.access_token, refresh: j.refresh_token || a.refresh, at: now(), ttl: (j.expires_in || 3600) * 1000 };
    store.save();
    return true;
  }

  // Продлеваем вход заранее, на 60% срока жизни токена, — как оригинал.
  async function keepAlive() {
    const a = auth();
    if (a && now() - (a.at || 0) > (a.ttl || 3600000) * 0.6) await refresh();
  }

  async function request(method, path, body, retried) {
    const a = auth();
    if (!a || !a.access) throw new SessionLost();
    if (now() < backoffUntil) throw new EmiasError('ЕМИАС просил паузу', 429);
    const headers = { ...commonHeaders, 'EI-Token': a.access };
    const opts = { method, headers };
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    let r;
    try { r = await fetch(BASE + '/api-eip/' + path, opts); } catch (e) {
      backoffUntil = now() + 60000;
      throw new EmiasError('Нет связи с ЕМИАС: ' + (e.cause && e.cause.code || e.message), 0);
    }
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { json = null; }
    if (r.status === 401) {
      if (!retried && await refresh()) return request(method, path, body, true);
      throw new SessionLost();
    }
    if (r.status === 429 || r.status >= 500) backoffUntil = now() + 60000;
    const err = json && (json.error || (json.errorCode ? { code: json.errorCode } : null));
    if (!r.ok || err || (json === null && text.trim())) {
      const msg = (err && (err.message || err.code)) || (json && json.message) || `HTTP ${r.status}`;
      throw new EmiasError('ЕМИАС: ' + msg, r.status);
    }
    return json;
  }

  function post(path, body) {
    const id = store.data.identity || {};
    return request('POST', path, { omsNumber: id.oms, birthDate: id.birth, ...body });
  }

  // Дата рождения: из idToken, иначе из списка полисов.
  async function resolveIdentity({ oms, idToken, birth }) {
    if (!birth && idToken) {
      const p = decodeJwt(idToken);
      birth = p && String(p.birthdate || p.birth_date || '').slice(0, 10) || null;
    }
    if (!birth && oms) {
      try {
        const j = await request('GET', 'v2/policy/list');
        const mine = ((j && j.payload && j.payload.policies) || []).find((p) => p && p.omsNumber === oms);
        birth = mine ? String(mine.birthDate || '').slice(0, 10) || null : null;
      } catch (e) { if (e instanceof SessionLost) throw e; }
    }
    return { oms: oms || null, birth: birth || null };
  }

  return { post, request, refresh, keepAlive, resolveIdentity, backoffUntil: () => backoffUntil };
}

module.exports = { createEmias, SessionLost, EmiasError };
