'use strict';

const $ = (s) => document.querySelector(s);
const origin = location.origin;

// Закладка читает вход из хранилища emias.info и открывает эту страницу,
// передав его после # (эта часть адреса на сервер не уходит, её читает только эта страница).
const READ = "var a=JSON.parse(localStorage.getItem('persist:sessionAuth')),p={};try{p=JSON.parse(localStorage.getItem('persist:persist'))||{}}catch(e){}"
  + "var d={access:JSON.parse(a.accessToken),refresh:JSON.parse(a.refreshToken),id:a.idToken?JSON.parse(a.idToken):null,oms:p.persistOmsNumber?JSON.parse(p.persistOmsNumber):null};if(!d.access||!d.refresh)throw 0;";
const bookmarklet = "javascript:(function(){if(location.hostname!=='emias.info'){alert('Нажмите эту закладку на сайте emias.info после входа');return}try{" + READ
  + "location.href='" + origin + "/connect#'+encodeURIComponent(JSON.stringify(d))}catch(e){alert('Сначала войдите на emias.info')}})()";
const consoleCode = "(function(){" + READ + "copy(JSON.stringify(d));console.log('Скопировано')})()";

$('#bookmarklet').value = bookmarklet;
$('#console-code').value = consoleCode;

$('#copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(bookmarklet); $('#copy').textContent = 'Скопировано ✓'; } catch (e) {
    $('#bookmarklet').select(); document.execCommand('copy'); $('#copy').textContent = 'Скопировано ✓';
  }
});

let pending = null;

function show(html, ok) {
  const el = $('#result');
  el.hidden = false;
  el.className = 'card ' + (ok ? 'success' : 'note');
  el.textContent = html;
}

async function send(data) {
  const r = await fetch('/api/emias', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { pending = data; $('#login').hidden = false; return; }
  $('#login').hidden = true;
  if (!r.ok) { show(j.error || 'Ошибка ' + r.status, false); return; }
  const n = j.state && j.state.options ? j.state.options.length : 0;
  show(`Готово! Вход в ЕМИАС подключён. Найдено направлений и записей: ${n}.`
    + (j.warning ? ' Предупреждение: ' + j.warning : '') + ' Вернитесь в приложение «Окна ЕМИАС» и выберите, за чем следить.', true);
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('#password').value }) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); $('#login-error').textContent = j.error || 'Ошибка'; return; }
  $('#password').value = '';
  if (pending) await send(pending);
  else $('#login').hidden = true;
});

$('#manual-send').addEventListener('click', async () => {
  try { await send(JSON.parse($('#manual').value)); } catch (e) { show('Не получилось разобрать текст: ' + e.message, false); }
});

if (location.hash.length > 1) {
  let data = null;
  try { data = JSON.parse(decodeURIComponent(location.hash.slice(1))); } catch (e) { show('Закладка передала непонятные данные', false); }
  // Убираем ключ из адресной строки и истории.
  history.replaceState(null, '', '/connect');
  if (data) send(data);
}
