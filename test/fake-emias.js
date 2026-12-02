'use strict';

// Поддельный ЕМИАС для тестов: отвечает на те же адреса, что и настоящий.
function fakeEmias({ slotsByResource = {}, tokenOk = (t) => t === 'good', refreshTo = 'good' } = {}) {
  const calls = [];
  const json = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body), json: async () => body });

  async function fetch(url, opts = {}) {
    const path = url.replace('https://emias.info', '');
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ path, body, headers: opts.headers });
    if (path === '/web-api/refreshTokens/') {
      return refreshTo ? json(200, { access_token: refreshTo, refresh_token: 'r2', expires_in: 3600 }) : json(401, {});
    }
    if (!tokenOk(opts.headers['EI-Token'])) return json(401, { error: { code: 'unauthorized' } });
    switch (path) {
      case '/api-eip/v4/saOrchestrator/getAssignmentsReferralsInfo':
        return json(200, { payload: { arInfo: {
          assignments: { items: [] },
          referrals: { items: [
            { id: 101, lpuName: 'ГП № 1', endTime: '2099-12-31T00:00:00', countActiveAppointment: 0,
              toDoctor: { specialityName: 'Кардиолог', specialityId: 5 } },
          ] },
        } } });
      case '/api-eip/v10/saOrchestrator/getAppointmentReceptionsByPatient':
        return json(200, { payload: { appointment: [
          { id: 900, startTime: '2099-06-10T10:00:00', lpuAddress: 'ул. Ленина, 1', enableShift: true,
            toDoctor: { specialityName: 'Терапевт', doctorFio: 'Иванов И.И.' } },
        ] } });
      case '/api-eip/v5/saOrchestrator/getDoctorsInfo':
        return json(200, { payload: { doctorsInfo: [
          { id: 1, name: 'Петров П.П.', arType: 1, complexResource: [{ id: 11 }] },
          { id: 2, name: 'Сидоров С.С.', arType: 1, complexResource: [{ id: 21 }] },
        ], notAvailableDoctors: [{ id: 3, name: 'Нет Н.Н.', arType: 1, complexResource: [{ id: 31 }] }] } });
      case '/api-eip/v4/saOrchestrator/getAvailableResourceScheduleInfo': {
        const slots = (slotsByResource[body.availableResourceId] || []).map((s) => ({ startTime: s, endTime: s }));
        return json(200, { payload: {
          availableResource: { complexResource: [{ id: body.complexResourceId, room: { defaultAddress: 'ул. Ленина, 1, к. 2' } }] },
          scheduleOfDay: [{ scheduleBySlot: [{ slot: slots }] }],
        } });
      }
      default:
        return json(404, { error: { code: 'not_found' } });
    }
  }
  return { fetch, calls };
}

module.exports = { fakeEmias };
