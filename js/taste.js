// Profil de goûts : calculé sur l'appareil, à partir des notes, coups de cœur,
// genres, réalisateurs, acteurs et mots-clés des titres de la base.
// Aucun accès réseau ici : que du calcul.

// Les genres TMDB des séries n'ont pas les mêmes noms que ceux des films.
const GENRE_ALIAS = {
  'Action & Adventure': ['Action', 'Aventure'],
  'Science-Fiction & Fantastique': ['Science-Fiction', 'Fantastique'],
  'War & Politics': ['Guerre'],
  Kids: ['Familial'],
};
export const normGenres = (list) => [...new Set((list || []).flatMap((g) => GENRE_ALIAS[g] || [g]))];

// Mots-clés TMDB (en anglais) regroupés en thèmes lisibles.
const TOPICS = [
  ['Super-héros', /superhero|super hero|super power|superpower|marvel cinematic|dc extended|dc universe|supervillain|based on comic/],
  ['Voyage dans le temps', /time travel|time loop|time machine|temporal/],
  ['Espace', /outer space|space travel|spacecraft|space opera|astronaut|space mission|spaceship|space colony/],
  ['Extraterrestres', /\balien|extraterrestrial/],
  ['Fin du monde', /apocalyp|dystopia|end of the world|pandemic|virus outbreak/],
  ['Zombies', /zombie|undead/],
  ['Vampires et loups-garous', /vampire|werewolf/],
  ['Magie et sorciers', /\bmagic\b|wizard|\bwitch|sorcer/],
  ['Dragons et épopées', /\bdragon|sword and sorcery|high fantasy|epic fantasy|medieval/],
  ['Robots et intelligence artificielle', /artificial intelligence|\brobot|android|cyborg|cyberpunk/],
  ['Réalités parallèles', /parallel world|parallel universe|alternate reality|multiverse|virtual reality|simulated reality/],
  ['Espionnage', /\bspy\b|\bspies\b|espionage|secret agent|\bcia\b|\bmi6\b|undercover/],
  ['Braquages', /\bheist|bank robbery|robbery|con artist|\bthief/],
  ['Mafia et gangsters', /mafia|gangster|mobster|organized crime|drug cartel|yakuza/],
  ['Tueurs en série', /serial killer|psychopath/],
  ['Enquêtes', /detective|murder investigation|whodunit|murder mystery|police investigation|private investigator/],
  ['Vengeance', /revenge|vengeance/],
  ['Survie', /surviv|stranded|shipwreck/],
  ['Fantômes et possession', /ghost|haunt|exorcis|demonic|possession|supernatural horror/],
  ['Horreur sanglante', /\bgore\b|slasher|cannibal|torture/],
  ['Histoires vraies', /based on true story|based on real|biography|biopic/],
  ['Adaptations de romans', /based on novel|based on book|based on young adult/],
  ['Jeux vidéo', /video game/],
  ['Arts martiaux', /martial arts|kung fu|samurai|ninja/],
  ['Voitures et courses', /car race|street race|racing|car chase/],
  ['Sport', /\bsport|boxing|football|basketball|baseball/],
  ['Musique', /musician|musical|singer|rock band|concert/],
  ['Amitié', /friendship|buddy/],
  ['Famille', /family relationships|father son|mother daughter|parent child|dysfunctional family|siblings/],
  ['Animaux', /\bdog\b|\bcat\b|talking animal|anthropomorphism|\banimals?\b/],
  ['Dinosaures et monstres', /dinosaur|giant monster|kaiju|creature/],
  ['Justice et procès', /courtroom|lawyer|\btrial\b/],
  ['Prison et évasion', /prison|jailbreak/],
  ['Guerre', /world war|soldier|vietnam war|\bwar\b/],
  ['Rebondissements', /plot twist|twist ending|mind.?bending|unreliable narrator|psychological thriller/],
  ['Noël', /christmas/],
  ['Mythologie', /mytholog|norse|greek god/],
];
const topicMemo = new Map();
export function topicsOf(keywords) {
  if (!keywords?.length) return [];
  const id = keywords.join('|');
  let r = topicMemo.get(id);
  if (!r) { r = TOPICS.filter(([, re]) => keywords.some((k) => re.test(k))).map(([label]) => label); topicMemo.set(id, r); }
  return r;
}

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const decadeOf = (y) => (Number(y) ? String(Math.floor(Number(y) / 10) * 10) : '');
const ADJ = { more: 0.9, less: -0.9 };
const ROLE_W = { director: 1.3, actor: 0.8, writer: 0.45, composer: 0.35 };

// Personnes d'un titre : réalisateurs (ou créateurs), premiers rôles, scénaristes, compositeurs.
function peopleOf(i) {
  const out = [];
  const seen = new Set();
  const add = (list, role, w) => (list || []).forEach((p, k) => {
    if (!p?.id || seen.has(p.id)) return;
    seen.add(p.id);
    out.push({ p, role, w: w(k) });
  });
  add((i.directors || []).slice(0, 4), 'director', () => 1);
  add((i.cast || []).slice(0, 8), 'actor', (k) => 1 / (1 + 0.18 * k));
  add((i.writers || []).slice(0, 3), 'writer', () => 1);
  add((i.composers || []).slice(0, 2), 'composer', () => 1);
  return out;
}

// À quel point un titre a plu, de -2 à +2, par rapport à la note moyenne de la personne.
function likingOf(i, mean) {
  if (i.status === 'towatch') return 0.2; // simple intérêt
  let w;
  if (i.myRating) {
    w = (i.myRating - mean) / 1.1;
    if (i.myRating >= 4) w = Math.max(w, 0.3);
    if (i.myRating <= 2) w = Math.min(w, -0.4);
    if (i.fav) w += 0.7;
    if (i.reco) w += 0.35;
  } else {
    w = i.fav ? 1.4 : i.reco ? 0.9 : 0.2;
  }
  return clamp(w, -2, 2);
}

// adjust : { genre: { Horreur: 'never' }, person: { 525: 'more' }, topic: {…} }
export function buildProfile(items, adjust = {}) {
  const rated = items.filter((i) => i.status === 'seen' && i.myRating);
  const mean = (rated.reduce((s, i) => s + i.myRating, 0) + 4 * 3.25) / (rated.length + 4);
  const kinds = { genre: new Map(), person: new Map(), topic: new Map(), decade: new Map() };
  const touch = (kind, key, name, i, like, w, extra) => {
    const m = kinds[kind];
    let f = m.get(String(key));
    if (!f) m.set(String(key), f = { key: String(key), name, sum: 0, weight: 0, seen: 0, rates: [], titles: [], ...extra });
    f.sum += like * w;
    f.weight += w;
    if (i.status === 'seen') {
      f.seen++;
      if (i.myRating) f.rates.push(i.myRating);
      f.titles.push({ title: i.title, r: i.myRating || 0, like });
    }
    return f;
  };
  for (const i of items) {
    if (i.status !== 'seen' && i.status !== 'towatch') continue;
    const like = likingOf(i, mean);
    const src = i.status === 'towatch' ? 0.35 : 1; // une envie compte moins qu'un titre vu
    normGenres(i.genres).forEach((g) => touch('genre', g, g, i, like, src));
    topicsOf(i.keywords).forEach((t) => touch('topic', t, t, i, like, src));
    if (decadeOf(i.year)) touch('decade', decadeOf(i.year), decadeOf(i.year), i, like, src);
    for (const { p, role, w } of peopleOf(i)) {
      const f = touch('person', p.id, p.name, i, like, w * src, { profile: p.profile || null, roles: {} });
      f.roles[role] = (f.roles[role] || 0) + (i.status === 'seen' ? 1 : 0.35);
      f.profile ||= p.profile || null;
    }
  }
  // Moyenne prudente : un seul titre ne suffit pas à faire une certitude.
  const prudence = { genre: 4, topic: 3, person: 1.6, decade: 6 };
  const seenN = items.filter((i) => i.status === 'seen').length;
  for (const [kind, m] of Object.entries(kinds)) {
    for (const f of m.values()) {
      f.score = f.sum / (f.weight + prudence[kind]);
      // Un genre ou un thème très présent parmi les titres vus est aussi un goût.
      if ((kind === 'genre' || kind === 'topic') && seenN) f.score += 0.35 * (f.seen / seenN);
      f.avg = f.rates.length ? f.rates.reduce((a, b) => a + b, 0) / f.rates.length : 0;
      f.titles.sort((a, b) => b.like - a.like || b.r - a.r);
      if (f.roles) f.role = Object.entries(f.roles).sort((a, b) => b[1] * ROLE_W[b[0]] - a[1] * ROLE_W[a[0]])[0][0];
    }
    // Réglages manuels « plus », « moins », « jamais »
    for (const [key, a] of Object.entries(adjust[kind] || {})) {
      const f = m.get(key);
      if (!f) { if (kind !== 'person') m.set(key, { key, name: key, score: ADJ[a] || 0, seen: 0, avg: 0, rates: [], titles: [], adj: a }); else m.set(key, { key, name: '', score: ADJ[a] || 0, seen: 0, avg: 0, rates: [], titles: [], roles: {}, role: 'actor', adj: a }); continue; }
      f.adj = a;
      f.score += ADJ[a] || 0;
    }
  }
  return { ...kinds, mean, rated: rated.length, seen: seenN, total: items.length };
}

export function top(profile, kind, n, { role, min = 1, positive = true } = {}) {
  return [...profile[kind].values()]
    .filter((f) => (f.adj ? f.adj === 'more' || !positive : f.seen >= min && (!positive || f.score > 0)) && (!role || f.role === role) && f.name)
    .sort((a, b) => b.score - a.score || b.seen - a.seen)
    .slice(0, n);
}

const num = (v) => (Math.round(v * 10) / 10).toFixed(1).replace('.', ',').replace(',0', '');
const stars = (v) => `${num(v)} ★`;
const titleBit = (t) => `« ${t.title} »${t.r ? ` (${stars(t.r)})` : ''}`;

// Affinité d'un titre avec le profil.
// it : fiche complète (genres, cast, keywords…) ; ctx.seeds : titres aimés dont TMDB le rapproche.
// Rend { pct, score, reasons, blocked }
export function match(profile, it, { seeds = [], mode = 'balanced' } = {}) {
  const reasons = [];
  let blocked = false;

  // Genres
  const gs = normGenres(it.genres).map((g) => profile.genre.get(g)).filter(Boolean);
  if (gs.some((f) => f.adj === 'never')) blocked = true;
  const G = gs.length ? gs.reduce((s, f) => s + f.score, 0) / gs.length : 0;
  const bestG = gs.filter((f) => f.score > 0.15 && (f.seen >= 3 || f.adj === 'more')).sort((a, b) => b.score - a.score)[0];
  if (bestG) {
    reasons.push({ kind: 'genre', key: 'g' + bestG.key, w: bestG.score * 0.55,
      text: bestG.adj === 'more' ? `${bestG.name} : un genre que vous voulez voir plus souvent`
        : bestG.rates.length >= 3 ? `${bestG.name} : ${stars(bestG.avg)} de moyenne chez vous`
          : `${bestG.name} : un genre que vous regardez souvent (${bestG.seen} titres vus)` });
  }

  // Personnes
  let P = 0;
  for (const { p, role, w } of peopleOf(it)) {
    const f = profile.person.get(String(p.id));
    if (!f) continue;
    if (f.adj === 'never') { blocked = true; continue; }
    const c = f.score * ROLE_W[role] * w;
    P += c;
    // Il faut un vrai lien : une personne aimée dans un titre bien noté, ou vue plusieurs fois.
    const liked = f.titles.filter((t) => t.like > 0.25);
    if (c > 0.08 && (f.adj === 'more' || liked.length)) {
      const names = liked.slice(0, 2).map(titleBit).join(' et ');
      const lead = { director: it.type === 'tv' ? `Créée par ${p.name}` : `De ${p.name}`, actor: `Avec ${p.name}`, writer: `Écrit par ${p.name}`, composer: `Musique de ${p.name}` }[role];
      const why = f.adj === 'more' && !names ? ', que vous voulez voir plus souvent' : `, que vous avez aimé dans ${names}`;
      reasons.push({ kind: 'person', key: 'p' + p.id, w: c * 1.35, text: lead + (role === 'composer' || role === 'writer' ? ` : ${names || 'un nom que vous suivez'}` : why) });
    }
  }
  P = 1.2 * Math.tanh(P / 1.2);

  // Thèmes
  const ts = topicsOf(it.keywords).map((t) => profile.topic.get(t)).filter(Boolean);
  if (ts.some((f) => f.adj === 'never')) blocked = true;
  const K = Math.tanh(ts.reduce((s, f) => s + f.score, 0) / 1.5);
  const bestT = ts.filter((f) => f.score > 0.15 && (f.seen >= 2 || f.adj === 'more')).sort((a, b) => b.score - a.score)[0];
  if (bestT) {
    const ex = bestT.titles.filter((t) => t.like > 0.25).slice(0, 2).map((t) => `« ${t.title} »`).join(' et ');
    reasons.push({ kind: 'topic', key: 't' + bestT.key, w: bestT.score * 0.75, text: `${bestT.name} : un thème que vous aimez${ex ? `, comme dans ${ex}` : ''}` });
  }

  // Titres aimés dont celui-ci est proche
  let R = 0;
  for (const s of seeds) R += s.w;
  R = Math.tanh(R / 1.1);
  if (seeds.length) {
    const s = seeds.slice().sort((a, b) => b.w - a.w)[0];
    reasons.push({ kind: 'seed', key: 's' + s.title, w: 0.35 + s.w * 0.6,
      text: s.r >= 3.5 ? `Parce que vous avez mis ${stars(s.r)} à « ${s.title} »` : s.fav ? `Parce que « ${s.title} » est un coup de cœur` : `Dans l’esprit de « ${s.title} »` });
  }

  // Qualité : note TMDB, prudente quand il y a peu de votes
  const votes = it.tmdbVotes || it.votes || 0;
  const rate = it.tmdbRating || it.rating || 0;
  const bayes = (votes * rate + 250 * 6.4) / (votes + 250);
  const Q = clamp((bayes - 6.6) / 1.4, -1.2, 1.2);
  if (rate >= 7.8 && votes >= 500) reasons.push({ kind: 'quality', key: 'q', w: 0.12, text: `Très bien noté sur TMDB (${num(rate)}/10)` });

  const d = profile.decade.get(decadeOf(it.year));
  const D = d ? clamp(d.score, -0.6, 0.6) : 0;

  const W = { safe: { q: 0.85, r: 0.9, p: 1.25 }, balanced: { q: 0.55, r: 0.9, p: 1.15 }, discover: { q: 0.6, r: 0.7, p: 0.8 } }[mode] || { q: 0.55, r: 0.9, p: 1.15 };
  let score = 1.15 * G + W.p * P + 0.6 * K + W.r * R + W.q * Q + 0.25 * D;
  if (mode === 'discover') score += votes < 1500 ? 0.25 : votes > 12000 ? -0.35 : 0;
  if (mode === 'safe') score += votes >= 2000 ? 0.15 : votes < 400 ? -0.4 : 0;

  // Score ramené à un pourcentage lisible
  const pct = Math.round(100 / (1 + Math.exp(-1.25 * (score - 0.55))));
  reasons.sort((a, b) => b.w - a.w);
  return { score, pct: clamp(pct, 3, 98), reasons, blocked };
}

// Ordre final : le meilleur d'abord, mais sans aligner dix fois la même raison ou le même genre.
export function diversify(list, n) {
  const left = list.slice().sort((a, b) => b.m.score - a.m.score);
  const out = [], count = new Map();
  const c = (k) => count.get(k) || 0;
  while (left.length && out.length < n) {
    let bi = 0, bs = -Infinity;
    for (let k = 0; k < Math.min(left.length, 40); k++) {
      const x = left[k];
      const s = x.m.score - 0.22 * c(x.m.reasons[0]?.key) - 0.05 * c('g:' + (x.genres?.[0] || ''));
      if (s > bs) { bs = s; bi = k; }
    }
    const [x] = left.splice(bi, 1);
    for (const k of [x.m.reasons[0]?.key, 'g:' + (x.genres?.[0] || '')]) count.set(k, c(k) + 1);
    out.push(x);
  }
  return out;
}
