'use strict';

// Всё состояние — один JSON-файл в каталоге данных (по умолчанию
// /var/lib/emias-notifier). Файл с правами 600: в нём токен входа в ЕМИАС.
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  password: null,        // { salt, hash } — scrypt
  sessions: {},          // токен cookie → время создания
  vapid: null,           // { publicKey, privateKey }
  subscriptions: [],     // push-подписки телефонов
  emias: null,           // { access, refresh, at, ttl }
  identity: null,        // { oms, birth }
  options: [],           // что нашлось в ЕМИАС: направления и записи
  optionsAt: 0,
  targets: {},           // id варианта → настройки слежения
  settings: { intervalSec: 60 },
  status: { lastCheck: 0, lastError: null, sessionLost: false, sessionLostNotified: false },
};

function createStore(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'state.json');
  let data;
  try {
    data = { ...structuredClone(DEFAULTS), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    data = structuredClone(DEFAULTS);
  }
  data.status = { ...DEFAULTS.status, ...data.status };
  data.settings = { ...DEFAULTS.settings, ...data.settings };

  function save() {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  return { get data() { return data; }, save, file };
}

module.exports = { createStore };
