'use strict';
// Задать или сменить пароль к сайту. Все прежние входы с телефонов сбрасываются.
//   sudo -u emias DATA_DIR=/var/lib/emias-notifier node scripts/set-password.js
// Пароль спрашивается с клавиатуры (или берётся из переменной PASSWORD).
const readline = require('readline');
const { createStore } = require('../src/store');
const { hashPassword } = require('../src/auth');

async function ask(q) {
  if (!process.stdin.isTTY) { const rl = readline.createInterface({ input: process.stdin }); for await (const l of rl) return l; return ''; }
  return new Promise((resolve) => {
    process.stdout.write(q);
    const chars = [];
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
    const on = (c) => {
      if (c === '\r' || c === '\n' || c === '\u0004') { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', on); process.stdout.write('\n'); resolve(chars.join('')); }
      else if (c === '\u0003') process.exit(1);
      else if (c === '\u007f') chars.pop();
      else chars.push(c);
    };
    process.stdin.on('data', on);
  });
}

(async () => {
  let p = process.env.PASSWORD || await ask('Новый пароль для сайта (не короче 8 символов): ');
  if (!p || p.length < 8) { console.error('Пароль слишком короткий'); process.exit(1); }
  if (!process.env.PASSWORD && process.stdin.isTTY && await ask('Ещё раз: ') !== p) { console.error('Пароли не совпали'); process.exit(1); }
  const store = createStore(process.env.DATA_DIR || '/var/lib/emias-notifier');
  store.data.password = hashPassword(p);
  store.data.sessions = {};
  store.save();
  console.log('Пароль сохранён.');
})();
