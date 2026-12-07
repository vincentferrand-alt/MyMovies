// Synchronisation entre appareils via une base Redis (Vercel Redis ou Upstash).
// Chaque titre est stocké dans un hash Redis « mm:sync:<empreinte du code> ».
// Le code de synchro choisi par l'utilisateur n'est jamais envoyé : seulement
// son empreinte SHA-256, calculée dans le navigateur.

// Deux types de bases acceptées, quel que soit le préfixe choisi sur Vercel :
// 1) Upstash (API REST) : paire *_REST_API_URL / *_REST_API_TOKEN ou *_REDIS_REST_URL / *_REDIS_REST_TOKEN
// 2) Redis classique (Vercel Redis, Redis Cloud…) : une variable dont la valeur commence par redis:// ou rediss://
function findRest() {
  const env = process.env;
  for (const k of Object.keys(env).sort()) {
    let m = k.match(/^(.*)REST_API_URL$/);
    if (m && env[m[1] + 'REST_API_TOKEN'] && !/read_?only/i.test(k)) return [env[k], env[m[1] + 'REST_API_TOKEN']];
    m = k.match(/^(.*)REDIS_REST_URL$/);
    if (m && env[m[1] + 'REDIS_REST_TOKEN']) return [env[k], env[m[1] + 'REDIS_REST_TOKEN']];
  }
  return null;
}
function findRedisUrl() {
  const env = process.env;
  const keys = Object.keys(env).sort((a, b) => (b === 'REDIS_URL') - (a === 'REDIS_URL'));
  for (const k of keys) if (/^rediss?:\/\//.test(env[k] || '')) return env[k];
  return null;
}

const REST = findRest();
const REDIS_URL = REST ? null : findRedisUrl();

async function rest(commands) {
  const r = await fetch(`${REST[0]}/pipeline`, {
    method: 'POST',
    headers: { authorization: `Bearer ${REST[1]}`, 'content-type': 'application/json' },
    body: JSON.stringify(commands),
  });
  if (!r.ok) throw new Error(`Redis ${r.status}`);
  const out = await r.json();
  for (const x of out) if (x.error) throw new Error(x.error);
  return out.map((x) => x.result);
}

let clientP = null;
function tcp() {
  if (!clientP) {
    clientP = import('redis').then(({ createClient }) => {
      const c = createClient({ url: REDIS_URL, socket: { connectTimeout: 8000 } });
      c.on('error', () => {});
      return c.connect().then(() => c);
    }).catch((e) => { clientP = null; throw e; });
  }
  return clientP;
}

// Petite interface commune aux deux types de bases.
const store = {
  async hmget(key, fields) {
    if (REST) return (await rest([['HMGET', key, ...fields]]))[0];
    return (await tcp()).hmGet(key, fields);
  },
  async hset(key, flat) {
    if (REST) return rest([['HSET', key, ...flat]]);
    const obj = {};
    for (let i = 0; i < flat.length; i += 2) obj[flat[i]] = flat[i + 1];
    return (await tcp()).hSet(key, obj);
  },
  async hvals(key) {
    if (REST) { const flat = (await rest([['HGETALL', key]]))[0] || []; return flat.filter((_, i) => i % 2 === 1); }
    return Object.values(await (await tcp()).hGetAll(key));
  },
};

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (!REST && !REDIS_URL) { res.status(200).json({ enabled: false }); return; }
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
      const current = await store.hmget(hkey, changes.map((c) => c.id));
      const toWrite = [];
      changes.forEach((c, i) => {
        let old = null;
        try { old = current[i] ? JSON.parse(current[i]) : null; } catch {}
        if (!old || (c.updatedAt || 0) > (old.updatedAt || 0)) toWrite.push(c.id, JSON.stringify(c));
      });
      if (toWrite.length) await store.hset(hkey, toWrite);
    }
    const items = [];
    for (const v of await store.hvals(hkey)) { try { items.push(JSON.parse(v)); } catch {} }
    res.status(200).json({ enabled: true, items, serverTime: Date.now() });
  } catch (e) {
    res.status(502).json({ error: 'Base de synchro injoignable : ' + e.message });
  }
}
