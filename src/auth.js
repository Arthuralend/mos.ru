'use strict';

// Пароль к сайту (один, общий) и сессии по cookie.
const crypto = require('crypto');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function checkPassword(stored, password) {
  if (!stored || !stored.salt || !stored.hash) return false;
  const a = Buffer.from(hashPassword(password, stored.salt).hash, 'hex');
  const b = Buffer.from(stored.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const SESSION_TTL = 365 * 86400000;

function createSessions(store, now = Date.now) {
  return {
    create() {
      const sid = crypto.randomBytes(32).toString('hex');
      store.data.sessions[sid] = now();
      for (const [k, at] of Object.entries(store.data.sessions)) if (now() - at > SESSION_TTL) delete store.data.sessions[k];
      store.save();
      return sid;
    },
    valid(sid) {
      const at = sid && Object.prototype.hasOwnProperty.call(store.data.sessions, sid) ? store.data.sessions[sid] : 0;
      return !!at && now() - at < SESSION_TTL;
    },
    destroy(sid) { if (sid && store.data.sessions[sid]) { delete store.data.sessions[sid]; store.save(); } },
    destroyAll() { store.data.sessions = {}; store.save(); },
  };
}

// Не больше 10 неверных паролей за 15 минут с одного адреса.
function createLimiter(limit = 10, windowMs = 15 * 60000, now = Date.now) {
  const fails = new Map();
  return {
    blocked(ip) {
      const f = fails.get(ip);
      if (f && now() - f.since > windowMs) { fails.delete(ip); return false; }
      return !!f && f.count >= limit;
    },
    fail(ip) {
      const f = fails.get(ip);
      if (!f || now() - f.since > windowMs) fails.set(ip, { count: 1, since: now() });
      else f.count++;
    },
    ok(ip) { fails.delete(ip); },
  };
}

module.exports = { hashPassword, checkPassword, createSessions, createLimiter };
