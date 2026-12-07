// Synchronisation entre appareils via Upstash Redis (intégration Vercel).
// Chaque titre est stocké dans un hash Redis « mm:sync:<empreinte du code> ».
// Le code de synchro choisi par l'utilisateur n'est jamais envoyé : seulement
// son empreinte SHA-256, calculée dans le navigateur.

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(commands) {
  const r = await fetch(`${URL_}/pipeline`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(commands),
  });
  if (!r.ok) throw new Error(`Redis ${r.status}`);
  const out = await r.json();
  for (const x of out) if (x.error) throw new Error(x.error);
  return out.map((x) => x.result);
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (!URL_ || !TOKEN) { res.status(200).json({ enabled: false }); return; }
  if (req.method === 'GET') { res.status(200).json({ enabled: true }); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Méthode non autorisée' }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  const key = body?.key;
  if (!/^[a-f0-9]{64}$/.test(key || '')) { res.status(400).json({ error: 'Code de synchro invalide.' }); return; }
  const hkey = `mm:sync:${key}`;
  const changes = (Array.isArray(body.changes) ? body.changes : []).filter((x) => x && typeof x.id === 'string' && x.id.length < 64);

  try {
    if (changes.length) {
      // On ne garde que les versions plus récentes que celles déjà stockées.
      const [current] = await redis([['HMGET', hkey, ...changes.map((c) => c.id)]]);
      const toWrite = [];
      changes.forEach((c, i) => {
        let old = null;
        try { old = current[i] ? JSON.parse(current[i]) : null; } catch {}
        if (!old || (c.updatedAt || 0) > (old.updatedAt || 0)) toWrite.push(c.id, JSON.stringify(c));
      });
      if (toWrite.length) await redis([['HSET', hkey, ...toWrite]]);
    }
    const [flat] = await redis([['HGETALL', hkey]]);
    const items = [];
    for (let i = 1; i < (flat || []).length; i += 2) { try { items.push(JSON.parse(flat[i])); } catch {} }
    res.status(200).json({ enabled: true, items, serverTime: Date.now() });
  } catch (e) {
    res.status(502).json({ error: 'Base de synchro injoignable : ' + e.message });
  }
}
