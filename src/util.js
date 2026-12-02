'use strict';

// Время в ЕМИАС — московское. Строки без часового пояса считаем +03:00.
const TZ = 'Europe/Moscow';

const fmt = (d, opts) => d.toLocaleString('sv-SE', { timeZone: TZ, ...opts });
const mskDate = (d = new Date()) => fmt(d, { year: 'numeric', month: '2-digit', day: '2-digit' }).slice(0, 10);
const mskTime = (d = new Date()) => fmt(d, { hour: '2-digit', minute: '2-digit', hour12: false });
const hasZone = (iso) => /[+-]\d\d:?\d\d$|Z$/.test(String(iso).slice(10));
const toMs = (iso) => new Date(hasZone(iso) ? iso : iso + '+03:00').getTime();

// Номер дня недели по Москве: 1 — понедельник … 7 — воскресенье.
function mskWeekday(ms) {
  const name = new Date(ms).toLocaleString('en-US', { timeZone: TZ, weekday: 'short' });
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(name) + 1;
}

const WD = ['', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

// «5 дек, пт 09:20»
function human(ms) {
  const d = mskDate(new Date(ms));
  return `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}, ${WD[mskWeekday(ms)]} ${mskTime(new Date(ms))}`;
}

const addDays = (ymd, n) => mskDate(new Date(toMs(ymd + 'T12:00:00') + n * 86400000));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (ms) => Math.round(ms * (0.8 + Math.random() * 0.4));

function decodeJwt(t) {
  try {
    return JSON.parse(Buffer.from(String(t).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch (e) { return null; }
}

module.exports = { TZ, mskDate, mskTime, toMs, mskWeekday, human, addDays, sleep, jitter, decodeJwt };
