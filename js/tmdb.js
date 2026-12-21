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
    genreIds: r.genre_ids || [],
  }));
}

const pick = (p) => ({ id: p.id, name: p.name, profile: p.profile_path || null });

// Récupère toutes les infos utiles d'un film ou d'une série et les met
// au format stocké dans la base.
// providers : ajoute les plateformes de streaming en France (pour les propositions ;
// pas enregistré dans la base, car ça change souvent).
export async function details(type, id, { providers = false } = {}) {
  const append = 'credits,external_ids,keywords' + (providers ? ',watch/providers' : '');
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
    keywords: (d.keywords?.keywords || d.keywords?.results || []).slice(0, 30).map((k) => k.name.toLowerCase()),
    cast,
    refreshedAt: Date.now(),
  };
  out.composers = dedupe(crew.filter((c) => c.job === 'Original Music Composer' || c.job === 'Music' || c.job === 'Composer').map(pick)).slice(0, 4);
  if (type === 'movie') {
    out.runtime = d.runtime || null;
    const dirs = crew.filter((c) => c.job === 'Director');
    out.directors = dedupe(dirs.map(pick));
    out.collection = d.belongs_to_collection ? { id: d.belongs_to_collection.id, name: d.belongs_to_collection.name } : null;
    out.writers = dedupe(crew.filter((c) => c.job === 'Screenplay' || c.job === 'Writer').map(pick)).slice(0, 4);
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
  if (providers) {
    const fr = d['watch/providers']?.results?.FR || {};
    out.providers = [...(fr.flatrate || []), ...(fr.free || []), ...(fr.ads || [])].map((p) => p.provider_name);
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
    votes: r.vote_count || 0,
    popularity: r.popularity,
    genreIds: r.genre_ids || [],
  }));
}

// Rôles d'une personne, classés par métier (réalisation, musique, scénario, interprétation…)
const SELF = /\b(himself|herself|themselves|self|lui-même|elle-même|narrator \(voice\)|archive footage)\b/i;
const JOBS = [
  ['directing', 'Réalisation', (c) => c.job === 'Director'],
  ['creator', 'Création de séries', (c) => c.job === 'Creator' || c.job === 'Series Creator'],
  ['music', 'Musique', (c) => /^(Original Music Composer|Music|Composer|Music Director|Songs)$/.test(c.job)],
  ['writing', 'Scénario', (c) => /^(Screenplay|Writer|Story|Novel|Author|Characters)$/.test(c.job)],
  ['production', 'Production', (c) => /^(Producer|Executive Producer)$/.test(c.job)],
];
export async function person(id) {
  const [p, credits] = await Promise.all([
    tmdb(`/person/${id}`),
    tmdb(`/person/${id}/combined_credits`),
  ]);
  const ok = (c) => (c.media_type === 'movie' || c.media_type === 'tv') && c.poster_path
    && !(c.media_type === 'tv' && (c.genre_ids || []).some((g) => g === 10767 || g === 10763)); // talk-shows, infos
  const toWork = (r, role) => ({
    tmdbId: r.id, type: r.media_type, title: r.title || r.name,
    year: (r.release_date || r.first_air_date || '').slice(0, 4),
    date: r.release_date || r.first_air_date || '',
    poster: r.poster_path, rating: r.vote_average, votes: r.vote_count || 0, genreIds: r.genre_ids || [], role,
  });
  const groups = [];
  const add = (key, label, list, roleOf) => {
    const seen = new Set();
    const items = list.filter(ok).filter((c) => { const k = c.media_type + c.id; return seen.has(k) ? false : seen.add(k); })
      .map((c) => toWork(c, roleOf(c)));
    if (items.length) groups.push({ key, label, items });
  };
  const crew = credits.crew || [];
  for (const [key, label, test] of JOBS) {
    const list = crew.filter(test);
    add(key, label, list, (c) => (c.job === 'Songs' ? 'Chansons' : ''));
  }
  const cast = credits.cast || [];
  add('acting', 'Rôles', cast.filter((c) => !SELF.test(c.character || '')), (c) => c.character || '');
  add('self', 'Apparitions dans son propre rôle (documentaires, making-of…)', cast.filter((c) => SELF.test(c.character || '')), () => '');
  // Métier principal d'abord
  const main = { Directing: 'directing', Sound: 'music', Writing: 'writing', Acting: 'acting', Production: 'production', Creator: 'creator' }[p.known_for_department];
  groups.sort((a, b) => (b.key === main) - (a.key === main) || (a.key === 'self') - (b.key === 'self'));
  for (const g of groups) g.items.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return { id: p.id, name: p.name, profile: p.profile_path, bio: p.biography, knownFor: p.known_for_department, groups };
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


// ---------- Listes TMDB (sorties cinéma, streaming) ----------
export const fromList = (r, type) => ({
  tmdbId: r.id,
  type: r.media_type === 'tv' || r.media_type === 'movie' ? r.media_type : type,
  title: r.title || r.name,
  year: (r.release_date || r.first_air_date || '').slice(0, 4),
  date: r.release_date || r.first_air_date || '',
  poster: r.poster_path,
  rating: r.vote_average,
  votes: r.vote_count || 0,
  popularity: r.popularity,
  genreIds: r.genre_ids || [],
});

export async function tmdbList(path, params = {}, type = 'movie', pages = 1) {
  const out = [];
  for (let page = 1; page <= pages; page++) {
    const d = await tmdb(path, { ...params, page: String(page) });
    out.push(...(d.results || []).map((r) => fromList(r, type)));
    if (page >= (d.total_pages || 1)) break;
  }
  const seen = new Set();
  return out.filter((x) => x.poster && (seen.has(x.type + x.tmdbId) ? false : seen.add(x.type + x.tmdbId)));
}

// Noms des genres TMDB en français (pour classer par thème les titres hors de ma base)
let genresP = null;
export function genreNames() {
  if (!genresP) {
    const cached = JSON.parse(localStorage.getItem('mm-genres') || 'null');
    if (cached && Date.now() - cached.at < 30 * 86400000) genresP = Promise.resolve(cached.map);
    else genresP = Promise.all([tmdb('/genre/movie/list'), tmdb('/genre/tv/list')]).then(([a, b]) => {
      const map = {};
      for (const g of [...(a.genres || []), ...(b.genres || [])]) map[g.id] = g.name;
      localStorage.setItem('mm-genres', JSON.stringify({ at: Date.now(), map }));
      return map;
    }).catch(() => { genresP = null; return {}; });
  }
  return genresP;
}

// ---------- « Plus d'infos » : fiche technique TMDB + Wikipédia ----------
export async function moreInfo(type, id, title, year) {
  const d = await tmdb(`/${type}/${id}`, { append_to_response: 'external_ids' });
  const facts = {
    budget: d.budget || 0,
    revenue: d.revenue || 0,
    countries: (d.production_countries || d.origin_country || []).map((c) => c.name || c),
    languages: (d.spoken_languages || []).map((l) => l.name || l.english_name).filter(Boolean),
    companies: (d.production_companies || []).map((c) => c.name),
    status: d.status || '',
    originalLanguage: d.original_language || '',
    releaseDate: d.release_date || d.first_air_date || '',
    lastAirDate: d.last_air_date || '',
    homepage: d.homepage || '',
  };
  let wiki = null;
  try { wiki = await wikipedia(d.external_ids?.wikidata_id, title, year, type); } catch {}
  return { facts, wiki };
}

const WP = 'https://fr.wikipedia.org/w/api.php';
async function wikipedia(wikidataId, title, year, type) {
  let page = null;
  if (wikidataId) {
    const r = await fetch(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(wikidataId)}&props=sitelinks&sitefilter=frwiki&format=json&origin=*`);
    const j = await r.json();
    page = j.entities?.[wikidataId]?.sitelinks?.frwiki?.title || null;
  }
  if (!page) {
    const q = `${title} ${year || ''} ${type === 'tv' ? 'série télévisée' : 'film'}`;
    const r = await fetch(`${WP}?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=1&format=json&origin=*`);
    const j = await r.json();
    page = j.query?.search?.[0]?.title || null;
  }
  if (!page) return null;
  const r = await fetch(`${WP}?action=query&prop=extracts&explaintext=1&redirects=1&titles=${encodeURIComponent(page)}&format=json&origin=*`);
  const j = await r.json();
  const pg = Object.values(j.query?.pages || {})[0];
  const text = pg?.extract || '';
  if (!text) return null;
  // Découpe en sections « == Titre == »
  const parts = text.split(/\n(?==+ [^=]+ =+\n?)/);
  const intro = parts[0].trim();
  let plot = '';
  for (const part of parts.slice(1)) {
    const m = part.match(/^(=+) ([^=]+?) =+/);
    if (m && /synopsis|résumé|intrigue|histoire|scénario|trame/i.test(m[2]) && m[1].length === 2) {
      plot = part.replace(/^=+ [^=]+ =+\s*/, '').replace(/\n=+ [^=]+ =+\s*/g, '\n\n').trim();
      break;
    }
  }
  return { title: pg.title, url: `https://fr.wikipedia.org/wiki/${encodeURIComponent(pg.title.replace(/ /g, '_'))}`, intro: intro.slice(0, 2500), plot: plot.slice(0, 6000) };
}
