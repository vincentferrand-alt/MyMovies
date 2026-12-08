// Abonnement aux notifications (nouvel épisode d'une série suivie).
// GET  → { enabled, publicKey }
// POST { op: 'subscribe', key, subscription } | { op: 'unsubscribe', endpoint } | { op: 'test', endpoint }
import { enabled, store, readBody } from './_store.js';
import { SUBS, vapid, subId, send } from './_push.js';

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (!enabled) { res.status(200).json({ enabled: false }); return; }
  try {
    if (req.method === 'GET') { res.status(200).json({ enabled: true, publicKey: (await vapid()).publicKey }); return; }
    if (req.method !== 'POST') { res.status(405).json({ error: 'Méthode non autorisée' }); return; }
    const body = await readBody(req);
    const endpoint = body.subscription?.endpoint || body.endpoint || '';
    if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000) { res.status(400).json({ error: 'Abonnement invalide.' }); return; }
    const id = subId(endpoint);

    if (body.op === 'subscribe') {
      if (!/^[a-f0-9]{64}$/.test(body.key || '')) { res.status(400).json({ error: 'Activez d’abord la synchronisation.' }); return; }
      const sub = body.subscription;
      if (!sub?.keys?.p256dh || !sub?.keys?.auth) { res.status(400).json({ error: 'Abonnement incomplet.' }); return; }
      await store.hset(SUBS, [id, JSON.stringify({ key: body.key, sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }, at: Date.now(), sentOn: '' })]);
      res.status(200).json({ ok: true });
      return;
    }
    if (body.op === 'unsubscribe') { await store.hdel(SUBS, id); res.status(200).json({ ok: true }); return; }
    if (body.op === 'test') {
      const rec = (await store.hmget(SUBS, [id]))[0];
      if (!rec) { res.status(404).json({ error: 'Cet appareil n’est pas abonné.' }); return; }
      await send(JSON.parse(rec).sub, { title: 'MyMovies', body: 'Les notifications fonctionnent 🎬', url: '/#/sorties' });
      res.status(200).json({ ok: true });
      return;
    }
    res.status(400).json({ error: 'Opération inconnue.' });
  } catch (e) {
    res.status(502).json({ error: e.statusCode ? `Envoi refusé (${e.statusCode})` : e.message });
  }
}
