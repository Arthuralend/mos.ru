'use strict';

const webpush = require('web-push');

function createPush({ store, subject }) {
  if (!store.data.vapid) {
    store.data.vapid = webpush.generateVAPIDKeys();
    store.save();
  }
  webpush.setVapidDetails(subject, store.data.vapid.publicKey, store.data.vapid.privateKey);

  async function send(payload) {
    const subs = store.data.subscriptions;
    let sent = 0;
    const alive = [];
    for (const s of subs) {
      try {
        await webpush.sendNotification(s, JSON.stringify(payload), { TTL: 3600, urgency: 'high' });
        sent++;
        alive.push(s);
      } catch (e) {
        // 404/410 — подписка больше не действует (приложение удалили с экрана).
        if (e.statusCode !== 404 && e.statusCode !== 410) alive.push(s);
        console.error('push:', e.statusCode || '', e.body || e.message);
      }
    }
    if (alive.length !== subs.length) { store.data.subscriptions = alive; store.save(); }
    return sent;
  }

  return { send, publicKey: () => store.data.vapid.publicKey };
}

module.exports = { createPush };
