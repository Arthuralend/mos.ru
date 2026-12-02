'use strict';

// Что можно отслеживать: направления без записи и уже существующие записи
// (для них ищем окна раньше текущего времени). Разбор ответа — как в
// emias-slot-hunter core/discover.js.

const { mskDate } = require('./util');

async function discover(emias, now = Date.now()) {
  const [refJ, apptJ] = await Promise.all([
    emias.post('v4/saOrchestrator/getAssignmentsReferralsInfo', {}),
    emias.post('v10/saOrchestrator/getAppointmentReceptionsByPatient', {}),
  ]);
  const today = mskDate(new Date(now));
  const expired = (d) => !!(d && String(d).slice(0, 10) < today);
  const ar = (refJ && refJ.payload && refJ.payload.arInfo) || {};
  const appts = (apptJ && apptJ.payload && apptJ.payload.appointment) || [];
  const out = [];

  for (const a of appts) {
    const base = { current: a.startTime || null, address: a.lpuAddress || null, place: a.lpuName || null, deadline: null };
    if (a.toBM) {
      out.push({ id: 'appt:' + a.id, kind: 'shiftLab', title: a.toBM.name || 'Анализ', ...base,
        source: { appointmentId: a.id, moId: a.lpuId, samplingTypeId: a.toBM.id } });
    } else if (a.toLdp) {
      out.push({ id: 'appt:' + a.id, kind: 'shiftLdp', title: a.toLdp.ldpTypeName || 'Исследование', ...base,
        source: { appointmentId: a.id, referralId: a.referral && a.referral.referralId } });
    } else if (a.toDoctor) {
      out.push({ id: 'appt:' + a.id, kind: 'shiftDoctor',
        title: a.toDoctor.specialityName + (a.toDoctor.doctorFio ? ', ' + a.toDoctor.doctorFio : ''), ...base,
        source: { appointmentId: a.id, referralId: a.referral && a.referral.referralId } });
    }
  }

  const bookedLab = new Set(out.filter((o) => o.kind === 'shiftLab').map((o) => `${o.source.moId}:${o.source.samplingTypeId}`));
  const assignments = Array.isArray(ar.assignments) ? ar.assignments : (ar.assignments && ar.assignments.items) || [];
  for (const as of assignments) {
    if (!as.active || !as.appointmentAvailable) continue;
    if (expired(as.period && as.period.dateTo)) continue;
    const key = `${as.moId}:${as.toBM && as.toBM.id}`;
    if (bookedLab.has(key)) continue;
    out.push({ id: 'lab:' + key, kind: 'bookLab', title: (as.toBM && as.toBM.name) || 'Анализ', current: null,
      address: null, place: as.moName || null, deadline: as.period && as.period.dateTo,
      source: { moId: as.moId, samplingTypeId: as.toBM && as.toBM.id } });
  }

  for (const ref of (ar.referrals && ar.referrals.items) || []) {
    if (ref.countActiveAppointment > 0 || expired(ref.endTime)) continue;
    const base = { current: null, address: null, place: ref.lpuName || null, deadline: ref.endTime || null };
    if (ref.toDoctor) {
      out.push({ id: 'ref:' + ref.id, kind: 'bookDoctor',
        title: ref.toDoctor.specialityName + (ref.toDoctor.doctorFio ? ', ' + ref.toDoctor.doctorFio : ''), ...base,
        needPurpose: !!ref.needPurpose,
        source: { referralId: ref.id, availableResourceId: ref.availableResourceId || null } });
    } else if (ref.toLdp) {
      out.push({ id: 'ref:' + ref.id, kind: 'bookLdp', title: ref.toLdp.ldpTypeName || 'Исследование', ...base,
        source: { referralId: ref.id } });
    }
  }
  return out;
}

module.exports = { discover };
