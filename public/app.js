'use strict';

const $ = (s, root = document) => root.querySelector(s);
const KIND = {
  bookDoctor: 'направление к врачу', bookLdp: 'направление на исследование', bookLab: 'анализ',
  shiftDoctor: 'запись к врачу — ищу раньше', shiftLdp: 'запись на исследование — ищу раньше', shiftLab: 'запись на анализ — ищу раньше',
};
let state = null;
let pollTimer = null;

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { showLogin(); throw new Error(j.error || 'Нужно войти'); }
  if (!r.ok) throw new Error(j.error || 'Ошибка ' + r.status);
  return j;
}

function fmtTime(iso) {
  const d = new Date(/[+-]\d\d:?\d\d$|Z$/.test(String(iso).slice(10)) ? iso : iso + '+03:00');
  return d.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'short', weekday: 'short', hour: '2-digit', minute: '2-digit' });
}
function ago(ms) {
  if (!ms) return 'ещё не было';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 10) return 'только что';
  if (s < 60) return s + ' с назад';
  if (s < 3600) return Math.round(s / 60) + ' мин назад';
  return new Date(ms).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function showLogin() {
  $('#login').hidden = false;
  $('#main').hidden = true;
  clearInterval(pollTimer);
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    await api('/api/login', { password: $('#password').value });
    $('#password').value = '';
    $('#login').hidden = true;
    await load();
  } catch (err) { $('#login-error').textContent = err.message; }
});

const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

async function swReg() {
  if (!('serviceWorker' in navigator)) return null;
  return navigator.serviceWorker.register('/sw.js', { scope: '/' });
}

async function renderPush() {
  const el = $('#push-status');
  $('#install').hidden = !(isIOS() && !isStandalone());
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    el.textContent = isIOS() && !isStandalone()
      ? 'Сначала добавьте сайт на экран «Домой» и откройте его оттуда.'
      : 'Этот браузер не поддерживает push-уведомления.';
    $('#push-enable').hidden = true;
    return;
  }
  const reg = await swReg();
  const sub = reg && await reg.pushManager.getSubscription();
  const perm = Notification.permission;
  if (sub && perm === 'granted') {
    el.textContent = `Включены на этом устройстве. Всего устройств: ${state ? state.devices : '?'}.`;
    $('#push-enable').textContent = 'Переподключить';
  } else if (perm === 'denied') {
    el.textContent = 'Уведомления запрещены. Включите их: Настройки iPhone → Уведомления → Окна ЕМИАС.';
  } else {
    el.textContent = 'Не включены на этом устройстве.';
    $('#push-enable').textContent = 'Включить уведомления';
  }
}

function b64ToBytes(b64) {
  const s = atob((b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

$('#push-enable').addEventListener('click', async () => {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Разрешение на уведомления не дано');
    const reg = await swReg();
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(state.vapidKey) });
    const r = await api('/api/subscribe', { subscription: sub.toJSON() });
    state.devices = r.devices;
    await renderPush();
  } catch (e) { alert(e.message); }
});

$('#push-test').addEventListener('click', async () => {
  try {
    const r = await api('/api/test-push', {});
    if (!r.sent) alert('Нет ни одного устройства с включёнными уведомлениями.');
  } catch (e) { alert(e.message); }
});

$('#check-now').addEventListener('click', async (e) => {
  e.target.disabled = true;
  e.target.textContent = 'Проверяю…';
  try { state = await api('/api/check-now', {}); render(); } catch (err) { alert(err.message); }
  e.target.disabled = false;
  e.target.textContent = 'Проверить сейчас';
});

$('#identity-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/api/identity', { birth: $('#birth').value }); await load(); } catch (err) { alert(err.message); }
});

$('#interval').addEventListener('change', async (e) => {
  try { await api('/api/settings', { intervalSec: Number(e.target.value) }); } catch (err) { alert(err.message); }
});

$('#logout').addEventListener('click', async () => {
  try { await api('/api/logout', {}); } catch (e) { /* всё равно на вход */ }
  showLogin();
});

function renderEmias() {
  const s = state.status;
  let text;
  if (!state.emiasConnected) text = 'Вход в ЕМИАС не подключён.';
  else if (s.sessionLost) text = '⚠️ Вход в ЕМИАС закончился — подключите заново.';
  else text = `Подключено. Последняя проверка: ${ago(s.lastCheck)}.`;
  $('#emias-status').textContent = text;
  $('#emias-error').textContent = s.lastError && !s.sessionLost ? s.lastError : '';
  $('#identity-form').hidden = !(state.emiasConnected && state.identity && !state.identity.birth);
  $('#hdr-status').textContent = state.emiasConnected && !s.sessionLost ? '● работает' : '● не подключено';
  $('#hdr-status').className = state.emiasConnected && !s.sessionLost ? 'ok' : 'error';
}

function readForm(card) {
  return {
    enabled: $('.f-enabled', card).checked,
    dateFrom: $('.f-dateFrom', card).value, dateTo: $('.f-dateTo', card).value,
    timeFrom: $('.f-timeFrom', card).value, timeTo: $('.f-timeTo', card).value,
    weekdays: [...card.querySelectorAll('.weekdays input:checked')].map((i) => Number(i.value)),
    doctor: $('.f-doctor', card).value, address: $('.f-address', card).value,
    earlierOnly: $('.f-earlierOnly', card).checked,
    purpose: $('.f-purpose', card).value || null,
  };
}

async function saveTarget(o, card) {
  try {
    const r = await api('/api/target', { id: o.id, ...readForm(card) });
    state.targets[o.id] = r.target;
    card.classList.toggle('on', r.target.enabled);
  } catch (e) { alert(e.message); }
}

function renderResult(o, el) {
  const res = state.results[o.id];
  const t = state.targets[o.id];
  el.textContent = '';
  if (!t || !t.enabled) { el.textContent = 'Не отслеживается.'; el.className = 'opt-result small muted'; return; }
  el.className = 'opt-result small';
  if (!res) { el.textContent = 'Жду первой проверки…'; return; }
  if (res.error) { const p = document.createElement('p'); p.className = 'error'; p.textContent = res.error; el.append(p); }
  if (res.slots.length) {
    const p = document.createElement('p');
    p.textContent = `Свободно ${res.slots.length}${res.slots.length >= 30 ? '+' : ''} (проверено ${ago(res.at)}):`;
    const ul = document.createElement('ul');
    for (const s of res.slots.slice(0, 6)) {
      const li = document.createElement('li');
      li.textContent = `${fmtTime(s.start)} — ${s.doctor}${s.address ? ', ' + s.address : ''}`;
      ul.append(li);
    }
    el.append(p, ul);
    const a = document.createElement('a');
    a.href = 'https://emias.info/'; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.className = 'button small-btn';
    a.textContent = 'Записаться на emias.info';
    el.append(a);
  } else if (!res.error) {
    el.textContent = `${res.note || 'Окон нет'} (проверено ${ago(res.at)}).`;
  }
}

function renderOptions() {
  const box = $('#options');
  const open = new Set([...box.querySelectorAll('details[open]')].map((d) => d.closest('.option').dataset.id));
  // Не перерисовываем карточку, в которой человек сейчас что-то вводит.
  const editing = document.activeElement && document.activeElement.closest && document.activeElement.closest('.option');
  if (editing) {
    for (const card of box.querySelectorAll('.option')) {
      const o = state.options.find((x) => x.id === card.dataset.id);
      if (o) renderResult(o, $('.opt-result', card));
    }
    return;
  }
  box.textContent = '';
  $('#options-empty').hidden = state.options.length > 0;
  for (const o of state.options) {
    const card = $('#option-tpl').content.firstElementChild.cloneNode(true);
    card.dataset.id = o.id;
    const t = state.targets[o.id] || { earlierOnly: true, weekdays: [] };
    $('.opt-title', card).textContent = o.title;
    const meta = [KIND[o.kind] || o.kind];
    if (o.current) meta.push('сейчас: ' + fmtTime(o.current));
    if (o.place || o.address) meta.push(o.address || o.place);
    if (o.deadline) meta.push('действует до ' + String(o.deadline).slice(0, 10).split('-').reverse().join('.'));
    $('.opt-meta', card).textContent = meta.join(' · ');
    $('.f-enabled', card).checked = !!t.enabled;
    card.classList.toggle('on', !!t.enabled);
    for (const k of ['dateFrom', 'dateTo', 'timeFrom', 'timeTo', 'doctor', 'address']) $('.f-' + k, card).value = t[k] || '';
    for (const i of card.querySelectorAll('.weekdays input')) i.checked = !t.weekdays || !t.weekdays.length || t.weekdays.includes(Number(i.value));
    $('.f-earlierOnly', card).checked = t.earlierOnly !== false;
    $('.f-earlier-wrap', card).hidden = !o.kind.startsWith('shift');
    $('.f-purpose-wrap', card).hidden = !o.needPurpose;
    $('.f-purpose', card).value = t.purpose || '';
    if (open.has(o.id)) $('details', card).open = true;
    $('.f-enabled', card).addEventListener('change', () => {
      if ($('.f-enabled', card).checked && o.needPurpose && !$('.f-purpose', card).value) {
        $('details', card).open = true;
        alert('Для этого направления выберите цель визита в «Условиях».');
      }
      saveTarget(o, card);
    });
    $('.f-save', card).addEventListener('click', async (e) => { e.preventDefault(); await saveTarget(o, card); document.activeElement.blur(); await load(); });
    renderResult(o, $('.opt-result', card));
    box.append(card);
  }
}

function render() {
  $('#main').hidden = false;
  $('#login').hidden = true;
  renderEmias();
  renderOptions();
  $('#interval').value = String(state.settings.intervalSec);
  renderPush().catch(() => {});
}

async function load() {
  try {
    state = await api('/api/state');
  } catch (e) { return; }
  render();
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    if (document.hidden) return;
    try { state = await api('/api/state'); renderEmias(); renderOptions(); } catch (e) { /* покажется при следующем заходе */ }
  }, 15000);
}

document.addEventListener('visibilitychange', () => { if (!document.hidden && state) load(); });
load();
