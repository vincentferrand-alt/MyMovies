// Tâche planifiée (cron Vercel, chaque matin) : prévient chaque appareil abonné
// quand une série de sa base a un nouvel épisode aujourd'hui.
// Une seule notification par appareil et par jour (champ sentOn) : appeler
// cette route plusieurs fois ne renvoie rien de plus.
import { enabled, store } from './_store.js';
import { SUBS, send, tmdbGet } from './_push.js';

const parisDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date()); // AAAA-MM-JJ

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.authorization !== `Bearer ${secret}`) { res.status(401).json({ error: 'Non autorisé' }); return; }
  if (!enabled) { res.status(200).json({ enabled: false }); return; }

  const day = parisDay();
  const subs = await store.hgetall(SUBS);
  const tvCache = new Map();
  const tv = (id) => {
    if (!tvCache.has(id)) tvCache.set(id, tmdbGet(`/tv/${id}`).catch(() => null));
    return tvCache.get(id);
  };
  const report = { day, subs: 0, sent: 0, removed: 0 };

  for (const [id, raw] of Object.entries(subs)) {
    report.subs++;
    let rec;
    try { rec = JSON.parse(raw); } catch { continue; }
    if (rec.sentOn === day) continue;
    const items = [];
    for (const v of await store.hvals(`mm:sync:${rec.key}`)) { try { items.push(JSON.parse(v)); } catch {} }
    const shows = items.filter((i) => i && !i.deleted && i.type === 'tv' && i.tmdbId);

    const today = [];
    const data = await Promise.all(shows.map((s) => tv(s.tmdbId)));
    shows.forEach((s, k) => {
      const d = data[k];
      if (!d) return;
      const e = [d.next_episode_to_air, d.last_episode_to_air].find((x) => x?.air_date === day);
      if (e) today.push({ s, e, name: d.name || s.title });
    });
    if (!today.length) continue;

    const lines = today.map(({ e, name }) => `${name} · S${e.season_number}E${e.episode_number}${e.episode_number === 1 ? ' (nouvelle saison)' : ''}`);
    const payload = today.length === 1
      ? { title: `📺 Nouvel épisode aujourd'hui`, body: lines[0], url: `/#/fiche/tv/${today[0].s.tmdbId}` }
      : { title: `📺 ${today.length} nouveaux épisodes aujourd'hui`, body: lines.join('\n'), url: '/#/sorties' };
    try {
      await send(rec.sub, payload);
      report.sent++;
      rec.sentOn = day;
      await store.hset(SUBS, [id, JSON.stringify(rec)]);
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { await store.hdel(SUBS, id); report.removed++; }
    }
  }
  res.status(200).json(report);
}
