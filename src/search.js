'use strict';

// Поиск свободных окон по одной цели. Запросы — как в emias-slot-hunter
// core/targets.js: список кабинетов/врачей, затем расписание каждого.

const { mskDate, mskTime, toMs, mskWeekday, addDays, sleep } = require('./util');

const isShift = (o) => o.kind.startsWith('shift');
const isReferral = (o) => o.kind === 'bookDoctor' || o.kind === 'bookLdp';

// Ресурсы (врачи/кабинеты) из дерева ответа; ветки notAvailable* пропускаем.
function collectResources(payload) {
  const out = [];
  const seen = new Set();
  (function walk(node, notAvail) {
    if (Array.isArray(node)) { node.forEach((n) => walk(n, notAvail)); return; }
    if (!node || typeof node !== 'object') return;
    const selfNot = node.notAvailable === true || node.available === false;
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object') walk(v, notAvail || selfNot || /notAvailable/i.test(k));
    }
    if (!notAvail && !selfNot && node.id && Array.isArray(node.complexResource) && 'arType' in node && !seen.has(node.id)) {
      seen.add(node.id);
      out.push(node);
    }
  })(payload, false);
  return out;
}

function scheduleAddress(payload, crId) {
  const crs = (payload && payload.availableResource && payload.availableResource.complexResource) || [];
  const cr = crs.find((c) => String(c.id) === String(crId));
  return (cr && cr.room && cr.room.defaultAddress) || '';
}

function scheduleSlots(payload, crId) {
  const out = [];
  for (const day of (payload && payload.scheduleOfDay) || [])
    for (const sb of day.scheduleBySlot || [])
      if (!sb.complexResourceId || String(sb.complexResourceId) === String(crId))
        for (const sl of sb.slot || []) out.push(sl);
  return out;
}

// «иванов, петров» → совпадает, если есть любое из слов.
function textMatches(text, filter) {
  const keys = String(filter || '').toLowerCase().split(/[,;]+/).map((s) => s.trim()).filter(Boolean);
  if (!keys.length) return true;
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е');
  return keys.some((k) => t.includes(k.replace(/ё/g, 'е')));
}

function period(o, t, now) {
  const today = mskDate(new Date(now));
  const dateFrom = t.dateFrom && t.dateFrom > today ? t.dateFrom : today;
  let dateTo = t.dateTo
    || (isShift(o) && t.earlierOnly !== false && o.current ? String(o.current).slice(0, 10) : null)
    || (o.deadline ? String(o.deadline).slice(0, 10) : null)
    || addDays(today, 30);
  if (dateTo < dateFrom) dateTo = dateFrom;
  return { dateFrom, dateTo };
}

function slotOk(o, t, slot, now) {
  const start = toMs(slot.startTime);
  if (!(start > now + 30 * 60000)) return false; // слишком скоро — не успеть
  const day = mskDate(new Date(start));
  if (t.dateFrom && day < t.dateFrom) return false;
  if (t.dateTo && day > t.dateTo) return false;
  const hm = mskTime(new Date(start));
  if (t.timeFrom && hm < t.timeFrom) return false;
  if (t.timeTo && hm > t.timeTo) return false;
  if (Array.isArray(t.weekdays) && t.weekdays.length && t.weekdays.length < 7 && !t.weekdays.includes(mskWeekday(start))) return false;
  if (isShift(o) && t.earlierOnly !== false && o.current && start >= toMs(o.current)) return false;
  return true;
}

async function search(emias, o, t, { now = Date.now(), pauseMs = 400 } = {}) {
  if (o.kind === 'bookDoctor' && o.needPurpose && !t.purpose) {
    return { slots: [], note: 'Для этого направления выберите цель визита' };
  }
  const p = period(o, t, now);
  let list;
  if (o.kind === 'bookLab' || o.kind === 'shiftLab') {
    const assignment = { moId: o.source.moId, samplingTypeId: o.source.samplingTypeId, period: p };
    list = await emias.post('v4/saOrchestrator/getDoctorsInfoForLI',
      o.kind === 'bookLab' ? { assignment } : { appointmentId: o.source.appointmentId, assignment });
  } else if (isReferral(o)) {
    list = await emias.post('v5/saOrchestrator/getDoctorsInfo', { referralId: o.source.referralId });
  } else {
    list = await emias.post('v5/saOrchestrator/getDoctorsInfo', { appointmentId: o.source.appointmentId, purposeReceptionForm: 'personal' });
  }
  let resources = collectResources(list && list.payload);
  if (o.kind === 'bookDoctor' && o.source.availableResourceId) {
    resources = resources.filter((r) => String(r.id) === String(o.source.availableResourceId));
  }
  if (t.doctor) resources = resources.filter((r) => textMatches(r.name, t.doctor));
  if (!resources.length) return { slots: [], note: 'Свободных врачей/кабинетов сейчас нет' };

  const slots = [];
  let first = true;
  for (const r of resources) {
    for (const cr of r.complexResource) {
      if (!first) await sleep(pauseMs);
      first = false;
      const body = { availableResourceId: r.id, complexResourceId: cr.id, period: p };
      if (isShift(o)) {
        body.appointmentId = o.source.appointmentId;
        if (o.source.referralId) body.referralId = o.source.referralId;
      }
      if (isReferral(o)) {
        body.referralId = o.source.referralId;
        if (t.purpose) body.inquiryPurposeId = Number(t.purpose);
      }
      const s = await emias.post('v4/saOrchestrator/getAvailableResourceScheduleInfo', body);
      const payload = s && s.payload;
      const address = scheduleAddress(payload, cr.id);
      if (t.address && !textMatches(address, t.address)) continue;
      for (const sl of scheduleSlots(payload, cr.id)) {
        if (!slotOk(o, t, sl, now)) continue;
        slots.push({ start: sl.startTime, end: sl.endTime, doctor: r.name || '', address, resourceId: r.id });
      }
    }
  }
  slots.sort((a, b) => toMs(a.start) - toMs(b.start));
  return { slots, note: slots.length ? null : 'Подходящих окон пока нет' };
}

module.exports = { search, collectResources, scheduleSlots, textMatches, period, slotOk };
