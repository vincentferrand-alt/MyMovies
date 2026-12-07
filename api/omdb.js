// Notes IMDb / Rotten Tomatoes / Metacritic via OMDb.
// Désactivé tant que la variable OMDB_API_KEY n'existe pas sur Vercel.

export default async function handler(req, res) {
  const key = process.env.OMDB_API_KEY;
  if (!key) {
    res.status(200).json({ enabled: false });
    return;
  }
  const url = new URL(req.url, 'http://localhost');
  const imdb = url.searchParams.get('imdb') || '';
  if (!/^tt\d{5,10}$/.test(imdb)) {
    res.status(200).json({ enabled: true });
    return;
  }
  try {
    const r = await fetch(`https://www.omdbapi.com/?apikey=${encodeURIComponent(key)}&i=${imdb}`);
    const d = await r.json();
    const ratings = {};
    for (const x of d.Ratings || []) {
      if (x.Source === 'Internet Movie Database') ratings.imdb = x.Value;
      if (x.Source === 'Rotten Tomatoes') ratings.rottenTomatoes = x.Value;
      if (x.Source === 'Metacritic') ratings.metacritic = x.Value;
    }
    res.setHeader('cache-control', 'public, s-maxage=86400, stale-while-revalidate=604800');
    res.status(200).json({ enabled: true, imdbId: imdb, ratings });
  } catch (e) {
    res.status(200).json({ enabled: true, error: 'OMDb injoignable.' });
  }
}
