'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { createStore } = require('./store');
const { createEmias, SessionLost } = require('./emias');
const { createPush } = require('./push');
const { createWatcher } = require('./watcher');
const { checkPassword, createSessions, createLimiter } = require('./auth');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(Object.assign(new Error('Неверный JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const ymd = (v) => (/^\d{4}-\d\d-\d\d$/.test(v) ? v : '');
const hm = (v) => (/^\d\d:\d\d$/.test(v) ? v : '');

function cleanTarget(b) {
  return {
    enabled: !!b.enabled,
    dateFrom: ymd(b.dateFrom), dateTo: ymd(b.dateTo),
    timeFrom: hm(b.timeFrom), timeTo: hm(b.timeTo),
    weekdays: Array.isArray(b.weekdays) ? [...new Set(b.weekdays.map(Number).filter((n) => n >= 1 && n <= 7))] : [],
    doctor: str(b.doctor), address: str(b.address),
    earlierOnly: b.earlierOnly !== false,
    purpose: [61, 63].includes(Number(b.purpose)) ? Number(b.purpose) : null,
  };
}

function createApp({ dataDir, publicUrl, fetch = globalThis.fetch, secureCookie = true, startWatcher = true }) {
  const store = createStore(dataDir);
  const emias = createEmias({ store, fetch });
  const push = createPush({ store, subject: publicUrl || 'https://localhost' });
  const watcher = createWatcher({ store, emias, push });
  const sessions = createSessions(store);
  const limiter = createLimiter();

  function send(res, status, body, headers = {}) {
    const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Cache-Control': 'no-store',
      ...(isJson ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
      ...headers,
    });
    res.end(isJson ? JSON.stringify(body) : body);
  }

  function serveStatic(req, res, pathname) {
    if (pathname === '/' || pathname === '/connect') pathname = pathname === '/' ? '/index.html' : '/connect.html';
    const file = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' };
      if (pathname === '/sw.js') headers['Service-Worker-Allowed'] = '/';
      send(res, 200, buf, headers);
    });
  }

  function state() {
    const d = store.data;
    return {
      emiasConnected: !!d.emias,
      emiasAt: d.emias ? d.emias.at : 0,
      identity: d.identity ? { oms: d.identity.oms ? '…' + String(d.identity.oms).slice(-4) : null, birth: d.identity.birth } : null,
      status: d.status,
      options: d.options,
      optionsAt: d.optionsAt,
      targets: d.targets,
      results: watcher.results(),
      settings: d.settings,
      vapidKey: push.publicKey(),
      devices: d.subscriptions.length,
    };
  }

  async function api(req, res, pathname, ip) {
    const sid = cookies(req).sid;
    if (pathname === '/api/login' && req.method === 'POST') {
      if (limiter.blocked(ip)) return send(res, 429, { error: 'Слишком много попыток, подождите 15 минут' });
      const b = await readJson(req);
      if (!checkPassword(store.data.password, b.password)) { limiter.fail(ip); return send(res, 401, { error: 'Неверный пароль' }); }
      limiter.ok(ip);
      const s = sessions.create();
      return send(res, 200, { ok: true }, {
        'Set-Cookie': `sid=${s}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secureCookie ? '; Secure' : ''}`,
      });
    }
    if (!sessions.valid(sid)) return send(res, 401, { error: 'Нужно войти' });
    if (req.method === 'GET' && pathname === '/api/state') return send(res, 200, state());
    if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается' });
    const b = await readJson(req);

    switch (pathname) {
      case '/api/logout':
        sessions.destroy(sid);
        return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0' });
      case '/api/emias': {
        // Данные входа из закладки на emias.info.
        const access = str(b.access, 8000), refresh = str(b.refresh, 8000);
        if (!access || !refresh) return send(res, 400, { error: 'Нет токенов — войдите на emias.info и повторите' });
        const prev = store.data.emias;
        store.data.emias = { access, refresh, at: Date.now(), ttl: 3600000 };
        try {
          const keep = store.data.identity || {};
          const oms = str(b.oms, 32) || keep.oms;
          store.data.identity = await emias.resolveIdentity({ oms, idToken: str(b.id, 8000), birth: ymd(b.birth) || keep.birth });
          store.save();
          await watcher.onNewLogin();
        } catch (e) {
          if (e instanceof SessionLost) { store.data.emias = prev; store.save(); return send(res, 400, { error: 'ЕМИАС не принял вход: токен уже устарел. Обновите страницу emias.info и нажмите закладку ещё раз.' }); }
          store.save();
          return send(res, 200, { ok: true, warning: e.message, state: state() });
        }
        return send(res, 200, { ok: true, state: state() });
      }
      case '/api/identity': {
        const birth = ymd(b.birth);
        if (!birth) return send(res, 400, { error: 'Дата рождения в формате ГГГГ-ММ-ДД' });
        store.data.identity = { ...(store.data.identity || {}), birth };
        if (str(b.oms, 32)) store.data.identity.oms = str(b.oms, 32);
        store.save();
        watcher.onNewLogin().catch(() => {});
        return send(res, 200, { ok: true });
      }
      case '/api/target': {
        const id = str(b.id);
        if (!store.data.options.some((o) => o.id === id)) return send(res, 404, { error: 'Нет такого направления или записи' });
        store.data.targets[id] = cleanTarget(b);
        store.save();
        if (store.data.targets[id].enabled) watcher.tick();
        return send(res, 200, { ok: true, target: store.data.targets[id] });
      }
      case '/api/settings':
        store.data.settings.intervalSec = Math.min(3600, Math.max(30, Number(b.intervalSec) || 60));
        store.save();
        return send(res, 200, { ok: true });
      case '/api/subscribe': {
        const s = b.subscription;
        if (!s || typeof s.endpoint !== 'string' || !/^https:\/\//.test(s.endpoint) || !s.keys) return send(res, 400, { error: 'Неверная подписка' });
        const subs = store.data.subscriptions.filter((x) => x.endpoint !== s.endpoint);
        subs.push({ endpoint: s.endpoint, keys: { p256dh: str(s.keys.p256dh, 200), auth: str(s.keys.auth, 100) } });
        store.data.subscriptions = subs.slice(-10);
        store.save();
        return send(res, 200, { ok: true, devices: store.data.subscriptions.length });
      }
      case '/api/test-push': {
        const n = await push.send({ title: 'Проверка', body: 'Уведомления работают 👍', url: '/' });
        return send(res, 200, { ok: true, sent: n });
      }
      case '/api/check-now':
        await watcher.refreshOptions(true).catch(() => {});
        await watcher.tick();
        return send(res, 200, state());
      default:
        return send(res, 404, { error: 'Нет такого адреса' });
    }
  }

  const server = http.createServer(async (req, res) => {
    const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { return send(res, 400, 'Bad request', { 'Content-Type': 'text/plain' }); }
    try {
      if (pathname.startsWith('/api/')) {
        // Защита от CSRF: запросы к API — только со своего сайта.
        const origin = req.headers.origin;
        if (req.method === 'POST' && origin && publicUrl && origin !== publicUrl) return send(res, 403, { error: 'Чужой сайт' });
        return await api(req, res, pathname, ip);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { 'Content-Type': 'text/plain' });
      return serveStatic(req, res, pathname);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'Ошибка сервера' });
    }
  });

  if (startWatcher) watcher.start();
  return { server, store, watcher, emias, push };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 8090;
  const host = process.env.HOST || '127.0.0.1';
  const app = createApp({ dataDir: process.env.DATA_DIR || '/var/lib/emias-notifier', publicUrl: process.env.PUBLIC_URL || '' });
  if (!app.store.data.password) console.warn('Пароль не задан: запустите  node scripts/set-password.js');
  app.server.listen(port, host, () => console.log(`emias-notifier: http://${host}:${port}`));
  const bye = () => { app.watcher.stop(); app.server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on('SIGTERM', bye);
  process.on('SIGINT', bye);
}

module.exports = { createApp, cleanTarget };
