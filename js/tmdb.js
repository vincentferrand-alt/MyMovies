// Accès aux données TMDB via nos fonctions Vercel (/api/tmdb).

const IMG = 'https://image.tmdb.org/t/p/';
export const img = (path, size = 'w342') => (path ? IMG + size + path : '');

const memo = new Map();

export async function tmdb(path, params = {}, { cache = true } = {}) {
  const q = new URLSearchParams({ path, ...params });
  const url = '/api/tmdb?' + q.toString();
  if (cache && memo.has(url)) return memo.get(url);
  const p = fetch(url).then(async (r) => {
    if (!r.ok) {
      let msg = `Erreur ${r.status}`;
      try { const j = await r.json(); msg = j.error || j.status_message || msg; } catch {}
      throw new Error(msg);
    }
    return r.json();
  });
  if (cache) {
    memo.set(url, p);
    p.catch(() => memo.delete(url));
  }
  return p;
}

export async function search(type, query) {
  const d = await tmdb(`/search/${type}`, { query });
  return (d.results || []).map((r) => ({
    tmdbId: r.id,
    type,
    title: r.title || r.name,
    originalTitle: r.original_title || r.original_name,
    year: (r.release_date || r.first_air_date || '').slice(0, 4),
    poster: r.poster_path,
    overview: r.overview,
    rating: r.vote_average,
    popularity: r.popularity,
  }));
}

const pick = (p) => ({ id: p.id, name: p.name, profile: p.profile_path || null });

// Récupère toutes les infos utiles d'un film ou d'une série et les met
// au format stocké dans la base.
export async function details(type, id) {
  const append = type === 'movie' ? 'credits,external_ids,release_dates' : 'credits,external_ids,content_ratings';
  let d = await tmdb(`/${type}/${id}`, { append_to_response: append }, { cache: false });
  let overview = d.overview;
  if (!overview) {
    try { overview = (await tmdb(`/${type}/${id}`, { language: 'en-US' })).overview; } catch {}
  }
  const cast = (d.credits?.cast || []).slice(0, 15).map((c) => ({ ...pick(c), character: c.character || '' }));
  const crew = d.credits?.crew || [];
  const out = {
    tmdbId: d.id,
    type,
    title: d.title || d.name,
    originalTitle: d.original_title || d.original_name,
    year: (d.release_date || d.first_air_date || '').slice(0, 4),
    releaseDate: d.release_date || d.first_air_date || '',
    poster: d.poster_path,
    backdrop: d.backdrop_path,
    overview: overview || '',
    tagline: d.tagline || '',
    genres: (d.genres || []).map((g) => g.name),
    tmdbRating: d.vote_average ? Math.round(d.vote_average * 10) / 10 : null,
    tmdbVotes: d.vote_count || 0,
    imdbId: d.imdb_id || d.external_ids?.imdb_id || null,
    cast,
    refreshedAt: Date.now(),
  };
  if (type === 'movie') {
    out.runtime = d.runtime || null;
    const dirs = crew.filter((c) => c.job === 'Director');
    out.directors = dedupe(dirs.map(pick));
  } else {
    out.seasons = d.number_of_seasons || null;
    out.episodes = d.number_of_episodes || null;
    out.episodeRuntime = (d.episode_run_time || [])[0] || null;
    out.tvStatus = d.status || '';
    out.inProduction = !!d.in_production;
    out.networks = (d.networks || []).map((n) => n.name);
    out.directors = dedupe((d.created_by || []).map(pick)); // créateurs
    out.nextEpisode = ep(d.next_episode_to_air);
    out.lastEpisode = ep(d.last_episode_to_air);
    out.lastAirDate = d.last_air_date || '';
  }
  return out;
}

function ep(e) {
  if (!e) return null;
  return { date: e.air_date || '', season: e.season_number, episode: e.episode_number, name: e.name || '' };
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((p) => (seen.has(p.id) ? false : seen.add(p.id)));
}

export async function recommendations(type, id) {
  const d = await tmdb(`/${type}/${id}/recommendations`);
  return (d.results || []).map((r) => ({
    tmdbId: r.id,
    type: r.media_type === 'tv' || r.media_type === 'movie' ? r.media_type : type,
    title: r.title || r.name,
    year: (r.release_date || r.first_air_date || '').slice(0, 4),
    poster: r.poster_path,
    rating: r.vote_average,
    popularity: r.popularity,
  }));
}

export async function person(id) {
  const [p, credits] = await Promise.all([
    tmdb(`/person/${id}`),
    tmdb(`/person/${id}/combined_credits`),
  ]);
  const seen = new Set();
  const works = [...(credits.cast || []), ...(credits.crew || []).filter((c) => c.job === 'Director' || c.job === 'Creator')]
    .filter((c) => (c.media_type === 'movie' || c.media_type === 'tv') && c.poster_path)
    .filter((c) => { const k = c.media_type + c.id; return seen.has(k) ? false : seen.add(k); })
    .filter((c) => !(c.media_type === 'tv' && (c.genre_ids || []).some((g) => g === 10767 || g === 10763))) // talk-shows, news
    .sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0))
    .slice(0, 30)
    .map((r) => ({
      tmdbId: r.id,
      type: r.media_type,
      title: r.title || r.name,
      year: (r.release_date || r.first_air_date || '').slice(0, 4),
      poster: r.poster_path,
      rating: r.vote_average,
    }));
  return { id: p.id, name: p.name, profile: p.profile_path, bio: p.biography, knownFor: p.known_for_department, works };
}

let omdbEnabled = null;
export async function omdb(imdbId) {
  if (omdbEnabled === false || !imdbId) return null;
  try {
    const r = await fetch('/api/omdb?imdb=' + encodeURIComponent(imdbId));
    const d = await r.json();
    omdbEnabled = !!d.enabled;
    return d.enabled ? d.ratings || null : null;
  } catch { return null; }
}
