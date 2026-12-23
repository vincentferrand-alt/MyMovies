// Proxy serverless vers l'API TMDB.
// La clé TMDB_API_KEY reste côté serveur (variable d'environnement Vercel) :
// elle n'est jamais envoyée au navigateur.

const TMDB = 'https://api.themoviedb.org/3';

// Seuls ces chemins TMDB peuvent être appelés via ce proxy.
const ALLOWED = [
  /^\/search\/(movie|tv|multi|person)$/,
  /^\/(movie|tv)\/\d+$/,
  /^\/(movie|tv)\/\d+\/(recommendations|similar|credits|videos|images|watch\/providers)$/,
  /^\/tv\/\d+\/season\/\d+$/,
  /^\/person\/\d+$/,
  /^\/person\/\d+\/combined_credits$/,
  /^\/genre\/(movie|tv)\/list$/,
  /^\/movie\/(now_playing|upcoming|popular)$/,
  /^\/tv\/(on_the_air|airing_today|popular)$/,
  /^\/discover\/(movie|tv)$/,
  /^\/collection\/\d+$/,
  /^\/trending\/(all|movie|tv)\/(day|week)$/,
];

const ALLOWED_PARAMS = new Set([
  'query', 'page', 'year', 'first_air_date_year', 'include_adult',
  'append_to_response', 'language', 'region', 'include_video_language', 'include_image_language', 'with_original_language',
  'watch_region', 'with_watch_monetization_types', 'with_watch_providers', 'sort_by', 'vote_count.gte',
  'primary_release_date.gte', 'primary_release_date.lte', 'first_air_date.gte', 'first_air_date.lte',
  'release_date.gte', 'release_date.lte', 'with_release_type', 'with_genres', 'without_genres', 'with_companies',
]);

export default async function handler(req, res) {
  const key = process.env.TMDB_API_KEY;
  if (!key) {
    res.status(500).json({ error: 'TMDB_API_KEY manquante dans les variables Vercel.' });
    return;
  }

  const url = new URL(req.url, 'http://localhost');
  const path = url.searchParams.get('path') || '';
  if (!ALLOWED.some((re) => re.test(path))) {
    res.status(400).json({ error: 'Chemin TMDB non autorisé.' });
    return;
  }

  const target = new URL(TMDB + path);
  for (const [k, v] of url.searchParams) {
    if (ALLOWED_PARAMS.has(k)) target.searchParams.set(k, v);
  }
  if (!target.searchParams.has('language')) target.searchParams.set('language', 'fr-FR');
  if (!target.searchParams.has('include_adult')) target.searchParams.set('include_adult', 'false');

  const headers = { accept: 'application/json' };
  // Accepte une clé v3 (api_key) ou un jeton v4 (« Read Access Token », commence par eyJ).
  if (key.startsWith('eyJ')) headers.authorization = `Bearer ${key}`;
  else target.searchParams.set('api_key', key);

  try {
    const r = await fetch(target, { headers });
    const body = await r.text();
    res.status(r.status);
    res.setHeader('content-type', 'application/json; charset=utf-8');
    if (r.ok) {
      // Recherches : cache court. Fiches : cache plus long (côté CDN Vercel).
      const ttl = path.startsWith('/search') ? 300 : 3600;
      res.setHeader('cache-control', `public, s-maxage=${ttl}, stale-while-revalidate=86400`);
    }
    res.send(body);
  } catch (e) {
    res.status(502).json({ error: 'TMDB injoignable.' });
  }
}
