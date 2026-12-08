// Accès commun à la base Redis (Vercel Redis ou Upstash), partagé par
// api/sync.js, api/push.js et api/notify.js. Le préfixe « _ » empêche Vercel
// d'en faire une route.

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
export const enabled = !!(REST || REDIS_URL);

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

const toObj = (flat) => { const o = {}; for (let i = 0; i < flat.length; i += 2) o[flat[i]] = flat[i + 1]; return o; };

export const store = {
  async hmget(key, fields) {
    if (REST) return (await rest([['HMGET', key, ...fields]]))[0];
    return (await tcp()).hmGet(key, fields);
  },
  async hset(key, flat) {
    if (REST) return rest([['HSET', key, ...flat]]);
    return (await tcp()).hSet(key, toObj(flat));
  },
  async hgetall(key) {
    if (REST) return toObj((await rest([['HGETALL', key]]))[0] || []);
    return (await tcp()).hGetAll(key);
  },
  async hvals(key) {
    return Object.values(await this.hgetall(key));
  },
  async hdel(key, field) {
    if (REST) return rest([['HDEL', key, field]]);
    return (await tcp()).hDel(key, field);
  },
  async get(key) {
    if (REST) return (await rest([['GET', key]]))[0];
    return (await tcp()).get(key);
  },
  async set(key, value) {
    if (REST) return rest([['SET', key, value]]);
    return (await tcp()).set(key, value);
  },
};

export async function readBody(req) {
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  return body || {};
}
