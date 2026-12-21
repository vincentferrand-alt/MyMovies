// Synchronisation entre appareils via une base Redis (Vercel Redis ou Upstash).
// Chaque titre est stocké dans un hash Redis « mm:sync:<empreinte du code> ».
// Le code de synchro choisi par l'utilisateur n'est jamais envoyé : seulement
// son empreinte SHA-256, calculée dans le navigateur.
// Les réglages (personnalisation, goûts) sont dans un second hash, « mm:cfg:… » :
// une entrée par réglage, { v: valeur, t: date du changement }.

import { enabled, store } from './_store.js';

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (!enabled) { res.status(200).json({ enabled: false }); return; }
  if (req.method === 'GET') { res.status(200).json({ enabled: true }); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Méthode non autorisée' }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  const key = body?.key;
  if (!/^[a-f0-9]{64}$/.test(key || '')) { res.status(400).json({ error: 'Code de synchro invalide.' }); return; }
  const hkey = `mm:sync:${key}`;
  const ckey = `mm:cfg:${key}`;
  const settings = (Array.isArray(body.settings) ? body.settings : [])
    .filter((x) => x && typeof x.k === 'string' && x.k.length > 0 && x.k.length < 120 && Number.isFinite(x.t) && JSON.stringify(x.v ?? null).length < 4000)
    .slice(0, 1000);
  const changes = (Array.isArray(body.changes) ? body.changes : []).filter((x) => x && typeof x.id === 'string' && x.id.length < 64);

  try {
    if (changes.length) {
      // On ne garde que les versions plus récentes que celles déjà stockées.
      const current = await store.hmget(hkey, changes.map((c) => c.id));
      const toWrite = [];
      changes.forEach((c, i) => {
        let old = null;
        try { old = current[i] ? JSON.parse(current[i]) : null; } catch {}
        if (!old || (c.updatedAt || 0) > (old.updatedAt || 0)) toWrite.push(c.id, JSON.stringify(c));
      });
      if (toWrite.length) await store.hset(hkey, toWrite);
    }
    if (settings.length) {
      const current = await store.hmget(ckey, settings.map((c) => c.k));
      const toWrite = [];
      settings.forEach((c, i) => {
        let old = null;
        try { old = current[i] ? JSON.parse(current[i]) : null; } catch {}
        if (!old || c.t > (old.t || 0)) toWrite.push(c.k, JSON.stringify({ v: c.v ?? null, t: c.t }));
      });
      if (toWrite.length) await store.hset(ckey, toWrite);
    }
    const items = [];
    for (const v of await store.hvals(hkey)) { try { items.push(JSON.parse(v)); } catch {} }
    const config = [];
    for (const [k, v] of Object.entries(await store.hgetall(ckey))) { try { config.push({ k, ...JSON.parse(v) }); } catch {} }
    res.status(200).json({ enabled: true, items, settings: config, serverTime: Date.now() });
  } catch (e) {
    res.status(502).json({ error: 'Base de synchro injoignable : ' + e.message });
  }
}
