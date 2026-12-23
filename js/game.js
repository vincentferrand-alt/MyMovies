// Jeu « Devine le film » : une image tirée d'un film ou d'une série, il faut trouver le titre.
// - Partie de 1 à 6 joueurs sur le même appareil (chacun son tour ou au buzzer).
// - Film du jour : le même pour tout le monde, cinq essais, une série à tenir.
// Les images viennent de TMDB : uniquement celles sans texte (sans titre écrit dessus).

import * as db from './db.js';
import * as cfg from './config.js';
import { img, search, details, tmdb, fromList } from './tmdb.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
const shuffle = (a, rnd = Math.random) => {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
};

// Fonctions de l'appli dont le jeu a besoin (données par app.js)
let app = { toast() {}, shareText() {}, addTitle() {} };
export const init = (fns) => { app = fns; };

const MAX_PLAYERS = 6;
const MAX_POINTS = 5;
const COLORS = ['#ffb703', '#4cc9f0', '#ff6b9a', '#7ddf8f', '#c58bff', '#ff8a4c'];
const AVATARS = ['🍿', '🎬', '🦈', '👽', '🤠', '🧙', '🦖', '🕵️', '🤖', '👻', '🥷', '🐼'];
const KINDS = [['movie', 'Films'], ['tv', 'Séries'], ['both', 'Les deux']];
const SOURCES = [['mine', 'Déjà vus'], ['known', 'Très connus'], ['french', 'Français'], ['mix', 'Un mélange']];
const NO_TALK = '10763,10764,10767'; // ni infos, ni téléréalité, ni talk-shows
const SOURCE_PARAMS = {
  movie: {
    known: [{ sort_by: 'vote_count.desc', 'vote_count.gte': '5000' }, 10],
    french: [{ sort_by: 'vote_count.desc', 'vote_count.gte': '300', with_original_language: 'fr' }, 6],
  },
  tv: {
    known: [{ sort_by: 'vote_count.desc', 'vote_count.gte': '1000', without_genres: NO_TALK }, 6],
    french: [{ sort_by: 'vote_count.desc', 'vote_count.gte': '25', with_original_language: 'fr', without_genres: NO_TALK }, 3],
  },
};

// ---------- Réglages de la partie (gardés sur l'appareil) ----------
const read = (k, def) => { try { return JSON.parse(localStorage.getItem(k)) ?? def; } catch { return def; } };
const setup = { players: [{ name: '', av: 0 }], kind: 'movie', src: 'mine', answer: 'choices', style: 'buzz', count: 10, sound: true, ...read('mm-game', {}) };
const saveSetup = () => localStorage.setItem('mm-game', JSON.stringify(setup));

let party = null; // partie en cours
let daily = null; // film du jour en cours
let host = null, cur = null; // écran affiché et partie qu'il montre
let buzzTimer = 0;

// ======================================================================
// Films, séries et images
// ======================================================================
// Un film et une série peuvent avoir le même numéro TMDB : on les distingue par « movie-12 » / « tv-12 »
const keyOf = (f) => db.keyOf(f.type, f.tmdbId);
const listMemo = {};
function remoteFilms(src, type = 'movie') {
  const [params, pages] = SOURCE_PARAMS[type][src];
  const memo = `${type}-${src}`;
  listMemo[memo] ||= Promise.all(Array.from({ length: pages }, (_, i) => tmdb(`/discover/${type}`, { ...params, page: String(i + 1) })))
    .then((all) => {
      const seen = new Set();
      return all.flatMap((d) => d.results || []).map((r) => fromList(r, type)).filter((f) => f.poster && !seen.has(f.tmdbId) && seen.add(f.tmdbId));
    })
    .catch((e) => { delete listMemo[memo]; throw e; });
  return listMemo[memo];
}
const kinds = (kind = setup.kind) => (kind === 'both' ? ['movie', 'tv'] : [kind]);
const myFilms = (types = kinds()) => db.all().filter((i) => types.includes(i.type) && i.status === 'seen' && i.title);

async function filmsFor(src, type) {
  if (src === 'mine') return myFilms([type]);
  if (src !== 'mix') return remoteFilms(src, type);
  const known = shuffle(await remoteFilms('known', type));
  const mine = shuffle(myFilms([type]));
  const ids = new Set(mine.map((f) => f.tmdbId));
  // Autant de titres connus que de titres vus, au moins une trentaine
  return [...mine, ...known.filter((f) => !ids.has(f.tmdbId)).slice(0, Math.max(30, mine.length))];
}

// Ordre de passage : les titres joués récemment en dernier. Avec films et séries,
// chaque groupe de trois contient au moins un titre de chaque sorte, même si l'une est bien plus fournie.
function drawOrder(pool, recent) {
  const [a, b] = ['movie', 'tv'].map((type) => {
    const l = shuffle(pool.filter((f) => f.type === type));
    return [...l.filter((f) => !recent.has(keyOf(f))), ...l.filter((f) => recent.has(keyOf(f)))];
  });
  const share = a.length / (pool.length || 1);
  const out = [];
  while (a.length && b.length) {
    const third = Math.random() < share ? a : b;
    const trio = [a.shift(), b.shift()];
    if (third.length) trio.push(third.shift());
    out.push(...shuffle(trio));
  }
  out.push(...a, ...b);
  return out;
}

// Trois images sans texte, de la moins mise en avant à la plus mise en avant sur TMDB
function pickImages(backdrops, rnd) {
  const list = (backdrops || []).filter((b) => !b.iso_639_1 && b.width >= 1000)
    .sort((a, b) => b.vote_average - a.vote_average || b.vote_count - a.vote_count || (a.file_path < b.file_path ? -1 : 1));
  // La toute première sert de bandeau aux fiches : on l'écarte quand il y a le choix.
  const pics = list.length >= 5 ? list.slice(1) : list;
  if (pics.length < 4) return shuffle(pics, rnd).map((b) => b.file_path);
  const third = pics.length / 3;
  return [2, 1, 0].map((k) => pics[Math.floor(k * third + rnd() * Math.floor(third))].file_path);
}

const preload = (src) => new Promise((ok, ko) => { const i = new Image(); i.onload = ok; i.onerror = () => ko(new Error('Image indisponible')); i.src = src; });

// Prépare une manche ; null si le film n'a pas assez d'images.
async function prepare(f, { rnd = Math.random, min = 2, pics = null } = {}) {
  const tv = f.type === 'tv';
  const mine = db.get(keyOf(f));
  const [images, info] = await Promise.all([
    pics || tmdb(`/${f.type}/${f.tmdbId}/images`, { include_image_language: 'null' }).then((d) => pickImages(d.backdrops, rnd)),
    mine?.directors && (tv || mine.collection !== undefined) ? mine : details(f.type, f.tmdbId),
  ]);
  if (images.length < min) return null;
  await preload(img(images[0], 'w1280'));
  images.slice(1).forEach((p) => { new Image().src = img(p, 'w1280'); });
  const clues = images.map((path) => ({ kind: 'img', path }));
  if (info.year) clues.push({ kind: 'year', label: 'Année', text: [info.year, (info.genres || []).slice(0, 2).join(', ')].filter(Boolean).join(', ') });
  const by = info.directors?.[0]?.name, who = info.cast?.[0]?.name;
  if (by || who) clues.push({ kind: 'cast', label: 'Équipe', text: [by && `${tv ? 'Créée' : 'Réalisé'} par ${by}`, who && `avec ${who}`].filter(Boolean).join(', ') });
  return { film: info, clues, level: 0, shown: 0, dead: new Set(), out: new Set(), tries: [], buzzer: null, done: false, winner: -1, gain: 0 };
}

// Deux films de la même saga : impossible de les départager sur une image, on ne les propose pas ensemble.
const words = (t) => plain(t).split(' ').filter((w) => !/^(le|la|les|l|un|une|des|du|de|d|the|a|et|\d+|i{1,3}|iv|v|vi)$/.test(w));
function sameSaga(a, b) {
  if (a.collection?.id && a.collection.id === b.collection?.id) return true;
  const base = (f) => words(f.title.split(/\s*[:–]\s*/)[0]).join(' ');
  const [x, y] = [words(a.title), words(b.title)];
  return base(a) === base(b) || (x.length > 1 && x[0] === y[0] && x[1] === y[1]);
}
function makeChoices(film, around) {
  const genres = new Set([...(film.genres || []), ...(film.genreIds || [])]);
  const near = (f) => (f.genres || f.genreIds || []).filter((g) => genres.has(g)).length * 4 - Math.abs((Number(f.year) || 2000) - (Number(film.year) || 2000)) / 4;
  const others = [];
  // Une série est proposée parmi des séries, un film parmi des films
  for (const f of shuffle(around.filter((x) => x.type === film.type)).sort((a, b) => near(b) - near(a)).slice(0, 40)) {
    if (f.tmdbId !== film.tmdbId && !sameSaga(f, film) && !others.some((o) => sameSaga(o, f))) others.push(f);
    if (others.length === 9) break;
  }
  return shuffle([film, ...shuffle(others).slice(0, 3)]).map((f) => ({ id: keyOf(f), title: f.title }));
}

// ======================================================================
// Sons (petites notes, sans fichier)
// ======================================================================
let audio = null;
function play(notes, type = 'triangle') {
  if (!setup.sound) return;
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    audio.resume?.();
    notes.forEach(([freq, at, len]) => {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + at;
      o.type = type; o.frequency.value = freq;
      g.gain.setValueAtTime(0.16, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + len);
      o.connect(g).connect(audio.destination);
      o.start(t); o.stop(t + len);
    });
  } catch {}
}
const SOUND = {
  buzz: (i) => play([[300 + i * 70, 0, 0.22]], 'square'),
  good: () => play([[523, 0, 0.15], [659, 0.1, 0.15], [784, 0.2, 0.35]]),
  bad: () => play([[220, 0, 0.18], [165, 0.14, 0.32]], 'sawtooth'),
  end: () => play([[523, 0, 0.15], [523, 0.15, 0.15], [523, 0.3, 0.15], [698, 0.45, 0.6]]),
};

// ======================================================================
// Accueil du jeu (Bonus › Devine le film)
// ======================================================================
export function renderLobby(box) {
  leave();
  const hall = Object.entries(cfg.get('game:hall') || {}).sort((a, b) => b[1].w - a[1].w || b[1].p - a[1].p);
  const st = dailyStats(), today = dailyState();
  const cover = shuffle(myFilms(['movie', 'tv']).filter((f) => f.backdrop))[0]?.backdrop;
  const dayText = !today ? 'Le même film pour tout le monde. Cinq essais, une image de plus à chaque erreur.'
    : !today.end ? 'Vous avez commencé : il reste des essais.'
      : today.end === 'won' ? `Trouvé à l’essai ${today.tries.length} sur 5. Prochain film demain.` : 'Raté cette fois. Prochain film demain.';
  box.innerHTML = `
    <section class="gl-hero">${cover ? `<img src="${img(cover, 'w300')}" alt="">` : ''}
      <h2>Devine le film</h2><p>Une image, un titre à trouver. Moins vous prenez d’indices, plus vous marquez.</p>
      ${party && !party.over ? '<a class="btn" href="#/devine">Reprendre la partie en cours</a>' : ''}
    </section>
    <a class="gl-day" href="#/devine?jour=1">
      <div><b>Film du jour</b><span>${dayText}</span></div>
      <div class="gl-streak"><b>${st.streak}</b><span>${st.streak > 1 ? 'jours de suite' : 'jour de suite'}</span></div>
      <div class="gl-squares" aria-hidden="true">${squares(today)}</div>
    </a>
    <div class="panel gl-form">
      <h3>Nouvelle partie</h3>
      <h4>Joueurs</h4>
      <div id="glPlayers"></div>
      <div class="chips" id="glNames"></div>
      <h4>Que faut-il deviner ?</h4>
      <div class="seg big" id="glKind">${KINDS.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div>
      <h4>Tirés de</h4>
      <div class="chips" id="glSrc">${SOURCES.map(([v, l]) => `<button class="chip toggle" data-v="${v}">${l}${v === 'mine' ? ' (<span id="glMine"></span>)' : ''}</button>`).join('')}</div>
      <h4>Réponse</h4>
      <div class="seg big" id="glAnswer"><button data-v="choices">4 propositions</button><button data-v="typed">Titre à écrire, points doublés</button></div>
      <div id="glStyleBox"><h4>À plusieurs</h4>
      <div class="seg big" id="glStyle"><button data-v="buzz">Au buzzer</button><button data-v="turn">Chacun son tour</button></div></div>
      <h4>Nombre d’images</h4>
      <div class="seg big" id="glCount"><button data-v="5">5</button><button data-v="10">10</button><button data-v="20">20</button></div>
      <p class="hint" id="glHint"></p>
      <label class="switch"><span>Sons</span><input type="checkbox" role="switch" id="glSound" ${setup.sound ? 'checked' : ''}></label>
      <button class="btn block mt" id="glGo">Lancer la partie</button>
    </div>
    ${hall.length ? `<div class="panel"><h3>Palmarès</h3><ol class="gl-hall">${hall.slice(0, 10).map(([name, h]) => `<li><b>${esc(name)}</b><span>${plural(h.w, 'victoire')} en ${plural(h.g, 'partie')}, ${plural(h.p, 'point')}</span></li>`).join('')}</ol>
      <button class="textbtn" id="glReset">Remettre le palmarès à zéro</button></div>` : ''}`;

  const paintPlayers = () => {
    $('#glPlayers').innerHTML = setup.players.map((p, i) => `
      <div class="gl-player" style="--pc:${COLORS[i]}">
        <button class="gl-av" data-av="${i}" aria-label="Changer l’avatar du joueur ${i + 1}">${AVATARS[p.av % AVATARS.length]}</button>
        <input type="text" data-i="${i}" value="${esc(p.name)}" maxlength="14" placeholder="Prénom du joueur ${i + 1}" aria-label="Prénom du joueur ${i + 1}" autocomplete="off" autocapitalize="words" enterkeyhint="done">
        ${setup.players.length > 1 ? `<button class="gl-del" data-del="${i}" aria-label="Retirer le joueur ${i + 1}">✕</button>` : ''}
      </div>`).join('') + (setup.players.length < MAX_PLAYERS ? '<button class="gl-add" id="glAdd">Ajouter un joueur</button>' : '');
    paintNames();
    paintOptions();
  };
  // Prénoms déjà utilisés : un toucher suffit pour les reprendre
  const paintNames = () => {
    const used = setup.players.map((p) => plain(p.name));
    const free = hall.map(([n]) => n).filter((n) => !used.includes(plain(n))).slice(0, 6);
    const room = setup.players.length < MAX_PLAYERS || setup.players.some((p) => !p.name.trim());
    $('#glNames').innerHTML = room ? free.map((n) => `<button class="chip toggle" data-n="${esc(n)}">+ ${esc(n)}</button>`).join('') : '';
  };
  const paintOptions = () => {
    for (const [id, key] of [['glKind', 'kind'], ['glSrc', 'src'], ['glAnswer', 'answer'], ['glStyle', 'style'], ['glCount', 'count']]) {
      $$(`#${id} button`).forEach((b) => { const on = b.dataset.v === String(setup[key]); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    }
    $('#glMine').textContent = myFilms().length;
    const n = setup.players.length;
    $('#glStyleBox').hidden = n < 2;
    const best = bestScores()[bestKey()];
    $('#glHint').textContent = n > 1
      ? (setup.style === 'buzz' ? 'Tout le monde regarde la même image. Le premier qui sait touche son buzzer.' : `Chacun a ses propres images : ${rounds() / n} par joueur.`)
      : best ? `Votre record avec ces réglages : ${plural(best, 'point')}.` : 'Ajoutez des joueurs pour vous affronter sur le même écran.';
    saveSetup();
  };
  paintPlayers();

  $('#glPlayers').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'glAdd') {
      const taken = setup.players.map((p) => p.av);
      setup.players.push({ name: '', av: AVATARS.findIndex((_, k) => !taken.includes(k)) });
      paintPlayers();
      $$('#glPlayers input').at(-1).focus();
      return;
    }
    if (b.dataset.av) { const p = setup.players[b.dataset.av]; p.av = (p.av + 1) % AVATARS.length; b.textContent = AVATARS[p.av]; saveSetup(); return; }
    setup.players.splice(Number(b.dataset.del), 1);
    paintPlayers();
  };
  $('#glPlayers').oninput = (e) => { setup.players[e.target.dataset.i].name = e.target.value; saveSetup(); paintNames(); };
  $('#glPlayers').onkeydown = (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur(); };
  $('#glNames').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const empty = setup.players.find((p) => !p.name.trim());
    if (empty) empty.name = b.dataset.n;
    else setup.players.push({ name: b.dataset.n, av: setup.players.length });
    paintPlayers();
  };
  for (const [id, key] of [['glKind', 'kind'], ['glSrc', 'src'], ['glAnswer', 'answer'], ['glStyle', 'style'], ['glCount', 'count']]) {
    $('#' + id).onclick = (e) => { const b = e.target.closest('button'); if (b) { setup[key] = key === 'count' ? Number(b.dataset.v) : b.dataset.v; paintOptions(); } };
  }
  $('#glSound').onchange = (e) => { setup.sound = e.target.checked; saveSetup(); if (setup.sound) SOUND.good(); };
  $('#glGo').onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    b.innerHTML = '<span class="spinner inline"></span> Installation dans la salle…';
    try { await newParty(); if (b.isConnected) location.hash = '#/devine'; }
    catch (err) { app.toast(err.message); }
    if (b.isConnected) { b.disabled = false; b.textContent = 'Lancer la partie'; }
  };
  const reset = $('#glReset');
  if (reset) reset.onclick = () => {
    if (reset.dataset.sure) { cfg.set('game:hall', {}); renderLobby(box); return; }
    reset.dataset.sure = '1';
    reset.textContent = 'Toucher encore pour tout effacer';
  };
}

// Chacun son tour : même nombre d'images pour tous
function rounds() {
  const n = setup.players.length;
  return n > 1 && setup.style === 'turn' ? Math.ceil(setup.count / n) * n : setup.count;
}
const bestKey = () => [...(setup.kind === 'movie' ? [] : [setup.kind]), setup.src, setup.answer, setup.count].join('-');
const bestScores = () => cfg.get('game:best') || {};

// ======================================================================
// Déroulement d'une partie
// ======================================================================
async function newParty() {
  const types = kinds();
  const pool = (await Promise.all(types.map((t) => filmsFor(setup.src, t)))).flat();
  if (pool.length < 5) throw new Error(`Il faut au moins 5 ${setup.kind === 'tv' ? 'séries vues' : setup.kind === 'both' ? 'titres vus' : 'films vus'}. Choisissez « Très connus » en attendant.`);
  // Les mauvaises réponses viennent des mêmes films, complétés si la liste est courte
  let around = pool;
  for (const t of types) {
    if (pool.filter((f) => f.type === t).length < 30) { try { around = [...around, ...await remoteFilms('known', t)]; } catch {} }
  }
  const names = new Set();
  const players = setup.players.map((p, i) => {
    const base = p.name.trim() || `Joueur ${i + 1}`;
    let name = base;
    for (let k = 2; names.has(plain(name)); k++) name = `${base} ${k}`;
    names.add(plain(name));
    return { name, named: !!p.name.trim(), av: AVATARS[p.av % AVATARS.length], color: COLORS[i], score: 0, found: 0 };
  });
  const recent = new Set(recentKeys());
  const g = {
    players, around, answer: setup.answer, style: players.length > 1 ? setup.style : 'turn', total: rounds(), bestKey: bestKey(),
    queue: drawOrder(pool, recent),
    k: 0, history: [], round: null, next: null, over: false,
  };
  g.round = await loadRound(g);
  if (!g.round) throw new Error('Images indisponibles pour le moment. Vérifiez la connexion et réessayez.');
  g.next = loadRound(g);
  party = g;
}

// Avant la v2.5, seuls des films étaient notés, par leur numéro
const recentKeys = () => read('mm-game-recent', []).map((k) => (typeof k === 'number' ? `movie-${k}` : k));

async function loadRound(g) {
  for (let tries = 0; tries < 12 && g.queue.length; tries++) {
    const f = g.queue.shift();
    try {
      const r = await prepare(f);
      if (!r) continue;
      if (g.answer === 'choices') r.choices = makeChoices(r.film, g.around);
      return r;
    } catch {}
  }
  return null;
}

const isBuzz = (g) => g.style === 'buzz';
const active = (g) => (isBuzz(g) ? g.round.buzzer : g.k % g.players.length);
const worth = (g) => Math.max(1, MAX_POINTS - g.round.level) * (g.answer === 'typed' ? 2 : 1);

function reveal(g, winner) {
  const r = g.round;
  clearTimeout(buzzTimer);
  if (winner >= 0) {
    r.gain = g.daily ? 0 : worth(g);
    r.winner = winner;
    const p = g.players[winner];
    p.score += r.gain;
    p.found++;
    SOUND.good();
  } else SOUND.bad();
  navigator.vibrate?.(winner >= 0 ? 20 : [30, 40, 30]);
  r.done = true;
  r.buzzer = null;
  if (g.daily) finishDaily(g, winner >= 0);
  else {
    g.history.push({ film: r.film, winner, gain: r.gain });
    const recent = recentKeys().filter((k) => k !== keyOf(r.film));
    localStorage.setItem('mm-game-recent', JSON.stringify([...recent, keyOf(r.film)].slice(-250)));
  }
  paintAll();
}

function unlock(g, n = 1) {
  const r = g.round;
  r.level = Math.min(r.clues.length - 1, r.level + n);
  if (r.clues[r.level].kind === 'img') showImage(g, r.level);
}

// Réponse donnée : clé du titre choisi, « movie-12 » (null = temps écoulé), near = même saga
function answer(g, id, { near = false, title = '' } = {}) {
  const r = g.round;
  const who = active(g);
  if (r.done || who === null) return;
  clearTimeout(buzzTimer);
  if (id === keyOf(r.film)) { r.tries.push('ok'); reveal(g, who); return; }
  r.tries.push(near ? 'near' : 'no');
  r.last = near ? `Bonne saga, mais pas « ${title} ».` : id === null ? 'Temps écoulé.' : `Ce n’est pas « ${title} ».`;
  if (id !== null) r.dead.add(id);
  let lost;
  if (isBuzz(g)) {
    r.out.add(who);
    r.last = `${g.players[who].name} : ${id === null ? 'temps écoulé' : 'raté'}. Les autres peuvent encore jouer.`;
    r.buzzer = null;
    lost = r.out.size === g.players.length || (g.answer === 'choices' && r.dead.size >= 3);
  } else {
    lost = g.daily ? r.tries.length >= 5 : g.answer === 'choices' ? r.dead.size >= 2 : r.level >= r.clues.length - 1;
    if (!lost) unlock(g);
  }
  if (g.daily) saveDaily(g);
  if (lost) { reveal(g, -1); return; }
  SOUND.bad();
  navigator.vibrate?.([30, 40, 30]);
  paintAll();
}

function hint(g) {
  const r = g.round;
  if (g.daily) {
    // Film du jour : un indice compte comme un essai
    r.tries.push('skip');
    r.last = '';
    if (r.tries.length >= 5) { saveDaily(g); reveal(g, -1); return; }
    unlock(g);
    saveDaily(g);
  } else {
    r.last = '';
    unlock(g);
  }
  paintAll();
}

function buzz(g, i) {
  const r = g.round;
  if (!isBuzz(g) || r.done || r.buzzer !== null || r.out.has(i) || !g.players[i]) return;
  r.buzzer = i;
  r.last = '';
  SOUND.buzz(i);
  navigator.vibrate?.(30);
  const secs = g.answer === 'typed' ? 40 : 12;
  r.secs = secs;
  clearTimeout(buzzTimer);
  buzzTimer = setTimeout(() => answer(g, null), secs * 1000);
  paintAll();
}

async function nextRound(g) {
  g.k++;
  const btn = $('#gmNext');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner inline"></span> Bobine suivante…'; }
  const r = g.k < g.total ? await g.next : null;
  if (!r) { endParty(g); if (cur === g) renderResults(); return; }
  g.round = r;
  g.next = g.k + 1 < g.total ? loadRound(g) : null;
  if (cur === g) drawRound();
}

function endParty(g) {
  if (g.over) return;
  g.over = true;
  SOUND.end();
  if (g.players.length > 1) {
    const top = Math.max(...g.players.map((p) => p.score));
    const hall = { ...(cfg.get('game:hall') || {}) };
    for (const p of g.players.filter((x) => x.named)) {
      const h = hall[p.name] || { g: 0, w: 0, p: 0 };
      hall[p.name] = { g: h.g + 1, w: h.w + (top > 0 && p.score === top ? 1 : 0), p: h.p + p.score };
    }
    cfg.set('game:hall', Object.fromEntries(Object.entries(hall).sort((a, b) => b[1].g - a[1].g).slice(0, 30)));
  } else {
    const best = bestScores();
    g.record = g.players[0].score > (best[g.bestKey] || 0);
    if (g.record) cfg.set('game:best', { ...best, [g.bestKey]: g.players[0].score });
  }
}

// ======================================================================
// Écran de jeu (#/devine)
// ======================================================================
export function renderPlay(view, params) {
  leave();
  host = view;
  if (params.get('jour')) { renderDaily(); return; }
  if (!party) { location.replace('#/bonus?s=devine'); return; }
  cur = party;
  if (party.over) renderResults(); else drawRound();
}

// Appelé à chaque changement de page
export function leave() {
  clearTimeout(buzzTimer);
  if (cur?.round && cur.round.buzzer !== null) cur.round.buzzer = null;
  cur = null;
}

function drawRound() {
  const g = cur;
  window.scrollTo(0, 0);
  host.innerHTML = `
    <div class="gm">
      <div class="gm-stage">
        <div class="gm-hud" id="gmHud"></div>
        <div class="gm-screen"><img class="gm-glow" id="gmGlow" alt=""><div class="gm-frame"><img id="gmImg" alt="Image à deviner"></div></div>
        <div class="gm-strip" id="gmStrip"></div>
      </div>
      <div class="gm-side"><p class="gm-msg" id="gmMsg" role="status"></p><div id="gmPanel"></div></div>
    </div>`;
  $('#gmStrip').onclick = (e) => {
    const b = e.target.closest('button');
    if (b?.dataset.next) hint(g);
    else if (b) { showImage(g, Number(b.dataset.k)); paintStrip(); }
  };
  showImage(g, g.round.shown);
  paintAll();
}

// Change l'image à l'écran, avec une ouverture à l'iris comme au temps du muet
function showImage(g, k) {
  g.round.shown = k;
  const el = $('#gmImg');
  if (!el || cur !== g) return;
  const path = g.round.clues[k].path;
  const src = img(path, 'w1280');
  if (el.src === src) return;
  el.classList.remove('iris');
  el.onload = () => { void el.offsetWidth; el.classList.add('iris'); };
  el.src = src;
  $('#gmGlow').src = img(path, 'w300');
}

function paintAll() {
  if (!cur || !$('#gmPanel', host)) return;
  paintHud();
  paintStrip();
  paintPanel();
}

function paintHud() {
  const g = cur, r = g.round;
  if (g.daily) {
    $('#gmHud').innerHTML = `<div class="gm-count">Film du jour</div><div class="gl-squares">${squares({ tries: r.tries })}</div>`;
    return;
  }
  const on = r.done ? r.winner : active(g);
  $('#gmHud').innerHTML = `<div class="gm-count">Image ${g.k + 1} sur ${g.total}</div>
    <div class="gm-scores"${g.players.length > 3 ? ' data-many="1"' : ''}>${g.players.map((p, i) => `<div class="gm-p${i === on && g.players.length > 1 ? ' on' : ''}${r.out.has(i) && !r.done ? ' out' : ''}" style="--pc:${p.color}"><i>${p.av}</i>${p.named || g.players.length > 1 ? `<span>${esc(p.name)}</span>` : ''}<b>${p.score}</b></div>`).join('')}</div>`;
  const chip = $('.gm-p.on', host);
  if (chip) chip.parentNode.scrollLeft = chip.offsetLeft - chip.parentNode.offsetLeft;
}

// La pellicule : une vue par indice, les suivantes restent noires
function paintStrip() {
  const g = cur, r = g.round;
  $('#gmStrip').innerHTML = r.clues.map((c, k) => {
    const open = r.done || k <= r.level;
    const name = c.kind === 'img' ? `Image ${k + 1}` : c.label;
    if (!open) {
      const canTake = k === r.level + 1 && r.buzzer === null;
      return `<button class="gm-f shut" ${canTake ? 'data-next="1"' : 'disabled'} aria-label="${name}, indice non révélé">${name}</button>`;
    }
    if (c.kind === 'img') return `<button class="gm-f${k === r.shown ? ' on' : ''}" data-k="${k}" aria-label="Revoir l’image ${k + 1}"><img src="${img(c.path, 'w300')}" alt=""></button>`;
    return `<div class="gm-f txt">${esc(c.kind === 'year' ? r.film.year : name)}</div>`;
  }).join('');
}

function paintPanel() {
  const g = cur, r = g.round, box = $('#gmPanel');
  const texts = r.clues.filter((c, k) => c.text && k <= r.level).map((c) => c.text);
  $('#gmMsg').innerHTML = r.done ? '' : [r.last && `<b>${esc(r.last)}</b>`, ...texts.map(esc)].filter(Boolean).join('<br>');
  if (r.done) { paintReveal(box); return; }

  const tv = r.film.type === 'tv';
  const pts = plural(worth(g), 'point');
  const more = r.level < r.clues.length - 1;
  const tools = `<div class="gm-tools">
      ${g.daily ? `<button class="btn ghost" id="gmHint">${r.tries.length >= 4 ? 'Je donne ma langue au chat' : 'Passer et voir un indice'}</button>`
    : `${more ? '<button class="btn ghost" id="gmHint">Un indice (−' + (g.answer === 'typed' ? '2 points' : '1 point') + ')</button>' : ''}<button class="btn ghost" id="gmGiveUp">${isBuzz(g) ? 'Personne ne trouve' : 'Voir la réponse'}</button>`}
    </div>`;

  if (isBuzz(g) && r.buzzer === null) {
    box.innerHTML = `<h3 class="gm-ask">Qui a trouvé ? <span>${pts}</span></h3>
      <div class="gm-buzzers" data-n="${g.players.length}">${g.players.map((p, i) => `<button class="gm-buzz" data-i="${i}" style="--pc:${p.color}" ${r.out.has(i) ? 'disabled' : ''}><i>${p.av}</i><span>${esc(p.name)}</span></button>`).join('')}</div>${tools}`;
    // Au premier contact du doigt, pas au relâchement : c'est une course
    $('.gm-buzzers').onpointerdown = (e) => { const b = e.target.closest('button'); if (b && !b.disabled) { e.preventDefault(); buzz(g, Number(b.dataset.i)); } };
    $('.gm-buzzers').onclick = (e) => { const b = e.target.closest('button'); if (b) buzz(g, Number(b.dataset.i)); };
  } else {
    const p = g.players[active(g)];
    const ask = isBuzz(g) ? `${esc(p.name)}, votre réponse ?` : g.players.length > 1 ? `À vous, ${esc(p.name)}` : tv ? 'Quelle est cette série ?' : 'Quel est ce film ?';
    box.innerHTML = `<h3 class="gm-ask" ${g.players.length > 1 ? `style="--pc:${p.color}"` : ''}>${ask}${g.daily ? '' : ` <span>${pts}</span>`}</h3>
      ${isBuzz(g) ? `<div class="gm-timer" style="--pc:${p.color}"><i style="animation-duration:${r.secs}s"></i></div>` : ''}
      ${g.answer === 'choices'
    ? `<div class="gm-choices">${r.choices.map((c) => `<button class="gm-c" data-id="${c.id}" ${r.dead.has(c.id) ? 'disabled' : ''}>${esc(c.title)}</button>`).join('')}</div>`
    : `<form class="gm-type" id="gmType"><input type="text" id="gmQ" placeholder="${tv ? 'Titre de la série' : 'Titre du film'}" aria-label="${tv ? 'Titre de la série' : 'Titre du film'}" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search"></form><div class="gm-sugg" id="gmSugg"></div>`}
      ${isBuzz(g) ? '' : tools}`;
    if (g.answer === 'choices') {
      // Court délai après un buzzer : le doigt est encore posé là où une réponse apparaît
      const from = Date.now();
      $('.gm-choices').onclick = (e) => {
        const b = e.target.closest('button');
        if (b && !(isBuzz(g) && Date.now() - from < 350)) answer(g, b.dataset.id, { title: b.textContent });
      };
    } else bindTyped(g);
  }
  if ($('#gmHint')) $('#gmHint').onclick = () => hint(g);
  if ($('#gmGiveUp')) $('#gmGiveUp').onclick = () => reveal(g, -1);
}

// ---------- Réponse écrite : titres proposés par TMDB, une faute de frappe est tolérée ----------
function closeTo(a, b) {
  a = plain(a); b = plain(b);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.replace(/\D/g, '') !== b.replace(/\D/g, '') || Math.min(a.length, b.length) < 6) return false;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur2 = [i];
    for (let j = 1; j <= b.length; j++) cur2[j] = Math.min(row[j] + 1, cur2[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = cur2;
  }
  return row[b.length] <= Math.max(1, Math.floor(b.length / 8));
}

function bindTyped(g) {
  const r = g.round, input = $('#gmQ'), list = $('#gmSugg');
  let found = [], t = 0, seq = 0;
  if (window.matchMedia('(pointer: fine)').matches || isBuzz(g)) input.focus({ preventScroll: true });
  const isIt = (title) => closeTo(title, r.film.title) || closeTo(title, r.film.originalTitle);
  const send = async (f) => {
    if (f.tmdbId === r.film.tmdbId || (plain(f.title) === plain(r.film.title) && f.year === r.film.year)) { answer(g, keyOf(r.film)); return; }
    list.innerHTML = '';
    input.disabled = true;
    clearTimeout(buzzTimer);
    let near = false;
    if (r.film.collection?.id) { try { near = (await tmdb(`/movie/${f.tmdbId}`)).belongs_to_collection?.id === r.film.collection.id; } catch {} }
    if (cur === g && g.round === r) answer(g, keyOf(f), { near, title: f.title });
  };
  const look = async () => {
    const q = input.value.trim(), my = ++seq;
    if (q.length < 2) { found = []; list.innerHTML = ''; return; }
    try {
      const res = await search(r.film.type, q);
      if (my !== seq || !list.isConnected || input.disabled) return;
      found = res.filter((f) => !r.dead.has(keyOf(f))).slice(0, 6);
      list.innerHTML = found.map((f, k) => `<button data-k="${k}"><b>${esc(f.title)}</b><span>${esc(f.year)}</span></button>`).join('') || '<p class="hint">Aucun titre à ce nom.</p>';
    } catch (err) { if (my === seq && list.isConnected) list.innerHTML = `<p class="hint">${esc(err.message)}</p>`; }
  };
  input.oninput = () => { clearTimeout(t); t = setTimeout(look, 220); };
  list.onclick = (e) => { const b = e.target.closest('button'); if (b) send(found[b.dataset.k]); };
  $('#gmType').onsubmit = async (e) => {
    e.preventDefault();
    if (!input.value.trim() || input.disabled) return;
    if (isIt(input.value)) { answer(g, keyOf(r.film)); return; }
    clearTimeout(t);
    await look();
    if (!list.isConnected || input.disabled) return;
    const same = found.filter((f) => plain(f.title) === plain(input.value));
    if (same.length === 1) send(same[0]);
    else if (found.length) list.insertAdjacentHTML('afterbegin', '<p class="hint">Touchez votre réponse dans la liste.</p>');
  };
}

// ---------- La réponse ----------
function paintReveal(box) {
  const g = cur, r = g.round, f = r.film;
  const p = g.players[r.winner];
  const inBase = db.get(keyOf(f));
  const head = g.daily ? (p ? `Trouvé à l’essai ${r.tries.length} sur 5` : 'Raté, c’était :')
    : p ? `${g.players.length > 1 ? esc(p.name) : 'Bien vu'} : +${plural(r.gain, 'point')}` : 'Personne n’a trouvé, c’était :';
  const last = g.k + 1 >= g.total;
  box.innerHTML = `
    <div class="gm-reveal ${p ? 'win' : ''}" ${p && g.players.length > 1 ? `style="--pc:${p.color}"` : ''}>
      ${f.poster ? `<img src="${img(f.poster, 'w342')}" alt="">` : ''}
      <div><p class="gm-head">${head}</p><h2>${esc(f.title)}</h2>
        <p>${esc([f.year, f.directors?.[0]?.name].filter(Boolean).join(', '))}</p>
        <div class="gm-links"><a class="chip" href="#/fiche/${f.type}/${f.tmdbId}">Voir la fiche</a>${inBase ? `<span class="chip">${inBase.status === 'seen' ? '✓ Vu' : '✓ À voir'}</span>` : '<button class="chip toggle" id="gmAdd">+ À voir</button>'}</div>
      </div>
    </div>
    ${g.daily ? dailyEndHTML() : `<button class="btn block" id="gmNext">${last ? 'Voir le résultat' : 'Image suivante'}</button>`}`;
  bindAdd($('#gmAdd'), f);
  if (g.daily) {
    $('#gmShare').onclick = shareDaily;
    return;
  }
  $('#gmNext').onclick = () => nextRound(g);
}

function bindAdd(b, f) {
  if (!b) return;
  b.onclick = async () => {
    b.disabled = true;
    try { await app.addTitle(f.type, f.tmdbId, { status: 'towatch' }); b.textContent = '✓ À voir'; app.toast(`« ${f.title} » ajouté à voir`); }
    catch (err) { b.disabled = false; app.toast(err.message); }
  };
}

// ======================================================================
// Résultat : podium et générique de fin
// ======================================================================
function renderResults() {
  const g = cur;
  window.scrollTo(0, 0);
  const rank = g.players.slice().sort((a, b) => b.score - a.score || b.found - a.found);
  const placeOf = (p) => rank.findIndex((x) => x.score === p.score) + 1;
  const top = rank.filter((p) => p.score === rank[0].score);
  const solo = rank.length === 1;
  const and = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} et ${l.at(-1)}` : l[0]);
  const title = rank[0].score === 0 ? 'Personne n’a marqué cette fois'
    : solo ? plural(rank[0].score, 'point') : top.length > 1 ? `Égalité entre ${and(top.map((p) => p.name))}` : `${rank[0].name} remporte la partie`;
  // Podium : 2e, 1er, 3e
  const podium = solo ? [] : [rank[1], rank[0], rank[2]].filter(Boolean);
  host.innerHTML = `
    <div class="gm-end">
      ${rank[0].score ? `<div class="gm-pop" aria-hidden="true">${Array.from({ length: 22 }, (_, i) => `<i style="left:${(i * 61 + 7) % 97}%;animation-delay:${((i * 5) % 11) * 0.12}s;font-size:${18 + (i * 7) % 16}px">🍿</i>`).join('')}</div>` : ''}
      <h2>${esc(title)}</h2>
      ${solo ? `<p class="gm-sub">${g.players[0].found} ${g.players[0].found > 1 ? 'titres trouvés' : 'titre trouvé'} sur ${g.history.length}${g.record ? '. Nouveau record !' : ''}</p>` : `
      <div class="gm-podium">${podium.map((p) => `<div class="gm-step s${placeOf(p)}" style="--pc:${p.color}"><i>${p.av}</i><b>${esc(p.name)}</b><div><strong>${placeOf(p)}</strong><span>${plural(p.score, 'point')}</span></div></div>`).join('')}</div>
      ${rank.length > 3 ? `<ol class="gm-rest">${rank.slice(3).map((p) => `<li>${placeOf(p)}. <b>${p.av} ${esc(p.name)}</b><span>${plural(p.score, 'point')}</span></li>`).join('')}</ol>` : ''}`}
      <div class="gm-tools"><button class="btn" id="gmAgain">Rejouer</button><a class="btn ghost" href="#/bonus?s=devine">Changer les réglages</a><button class="btn ghost" id="gmShareParty">Partager</button></div>
      <h3 class="gm-credits-h">Les titres de la partie</h3>
      <div class="grid">${g.history.map((h) => {
    const w = g.players[h.winner];
    return `<a class="card" href="#/fiche/${h.film.type}/${h.film.tmdbId}"><div class="poster">${h.film.poster ? `<img src="${img(h.film.poster)}" alt="" loading="lazy">` : `<div class="ph">${esc(h.film.title)}</div>`}</div>
        <div class="t">${esc(h.film.title)}</div><div class="s">${w ? (solo ? `+${h.gain}` : `${w.av} ${esc(w.name)}, +${h.gain}`) : 'Pas trouvé'}</div></a>`;
  }).join('')}</div>
    </div>`;
  $('#gmAgain').onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    b.innerHTML = '<span class="spinner inline"></span> Nouvelle bobine…';
    try { await newParty(); if (cur === g) { cur = party; drawRound(); } }
    catch (err) { app.toast(err.message); b.disabled = false; b.textContent = 'Rejouer'; }
  };
  $('#gmShareParty').onclick = () => app.shareText('Devine le film', [
    '🎬 Devine le film',
    ...(solo ? [`${plural(rank[0].score, 'point')}, ${rank[0].found} sur ${g.history.length} trouvés`] : rank.map((p) => `${placeOf(p)}. ${p.av} ${p.name} : ${plural(p.score, 'point')}`)),
    `${location.origin}/#/bonus?s=devine`,
  ].join('\n'));
}

// ======================================================================
// Film du jour
// ======================================================================
// Numéro du jour, à l'heure de l'appareil
const dayNumber = () => { const d = new Date(); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); };
const dayLabel = (n) => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(n * 86400000));
const hash = (s) => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13; return h >>> 0; };
const seeded = (n) => () => { n = (n + 0x6d2b79f5) | 0; let t = Math.imul(n ^ (n >>> 15), 1 | n); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// État du jour et série, partagés entre les appareils par la synchro
function dailyState() { const s = cfg.get('game:day'); return s?.d === dayNumber() && Array.isArray(s.tries) ? s : null; }
function dailyStats() {
  const s = { streak: 0, max: 0, played: 0, won: 0, last: 0, ...(cfg.get('game:stats') || {}) };
  if (s.last < dayNumber() - 1) s.streak = 0; // un jour sauté
  return s;
}
const SQUARE = { ok: '🟩', near: '🟨', no: '🟥', skip: '⬜' };
const squares = (s) => Array.from({ length: 5 }, (_, i) => `<i class="${s?.tries?.[i] || ''}"></i>`).join('');

// Même film pour tous sans serveur : chaque film reçoit un rang calculé avec la date, le premier est retenu.
// Pas de répétition pendant un cycle de 120 jours. Les suivants servent si le premier manque d'images.
function dailyOrder(films, day) {
  const used = new Set();
  const rank = (d) => films.filter((f) => !used.has(f.tmdbId)).map((f) => [hash(`${d}:${f.tmdbId}`), f]).sort((a, b) => a[0] - b[0]);
  for (let d = Math.floor(day / 120) * 120; d < day; d++) { if (used.size > films.length - 10) used.clear(); const f = rank(d)[0]?.[1]; if (f) used.add(f.tmdbId); }
  return rank(day).map(([, f]) => f);
}

async function renderDaily() {
  const box = host, day = dayNumber();
  if (daily?.day === day && daily.round.tries.length >= (dailyState()?.tries.length || 0)) { cur = daily; drawRound(); return; }
  box.innerHTML = '<div class="gm-wait"><div class="spinner"></div><p>La salle s’éteint…</p></div>';
  const wait = $('.gm-wait', box);
  try {
    const saved = dailyState();
    let r = null;
    if (saved) r = await prepare({ type: 'movie', tmdbId: saved.id }, { pics: saved.pics });
    else {
      for (const f of dailyOrder(await remoteFilms('known'), day).slice(0, 8)) {
        r = await prepare(f, { rnd: seeded(hash(String(day))), min: 3 });
        if (r) break;
      }
    }
    if (!r) throw new Error('Pas d’image disponible pour le film du jour.');
    if (saved) {
      r.tries = saved.tries.slice();
      r.level = Math.min(r.clues.length - 1, r.tries.filter((x) => x !== 'ok').length);
      r.shown = Math.min(r.level, r.clues.filter((c) => c.kind === 'img').length - 1);
      if (saved.end) { r.done = true; r.winner = saved.end === 'won' ? 0 : -1; }
    }
    daily = { daily: true, day, players: [{ name: 'Vous', color: COLORS[0], score: 0, found: 0 }], answer: 'typed', style: 'turn', total: 1, k: 0, round: r };
    if (!wait.isConnected) return;
    cur = daily;
    drawRound();
  } catch (err) {
    if (!wait.isConnected) return;
    wait.innerHTML = `<p>${esc(err.message)}</p><button class="btn" id="gmRetry">Réessayer</button>`;
    $('#gmRetry').onclick = renderDaily;
  }
}

function saveDaily(g, end = '') {
  cfg.set('game:day', { d: g.day, id: g.round.film.tmdbId, pics: g.round.clues.filter((c) => c.path).map((c) => c.path), tries: g.round.tries.slice(), end });
}
function finishDaily(g, won) {
  if (dailyState()?.end || g.day !== dayNumber()) return; // déjà compté, ou minuit est passé
  const s = dailyStats();
  saveDaily(g, won ? 'won' : 'lost');
  const streak = won ? s.streak + 1 : 0;
  cfg.set('game:stats', { streak, max: Math.max(s.max, streak), played: s.played + 1, won: s.won + (won ? 1 : 0), last: g.day });
}
function dailyEndHTML() {
  const s = dailyStats();
  return `<dl class="gm-stats"><div><dt>Série en cours</dt><dd>${s.streak}</dd></div><div><dt>Meilleure série</dt><dd>${s.max}</dd></div><div><dt>Films trouvés</dt><dd>${s.won} / ${s.played}</dd></div></dl>
    <button class="btn block" id="gmShare">Partager sans dévoiler le film</button>
    <a class="btn ghost block mt" href="#/bonus?s=devine">Lancer une partie</a>`;
}
function shareDaily() {
  const r = daily.round, s = dailyStats();
  app.shareText('Film du jour', [
    `🎬 Film du jour, ${dayLabel(daily.day)}`,
    `${r.tries.map((t) => SQUARE[t]).join('')} ${r.winner >= 0 ? `trouvé à l’essai ${r.tries.length} sur 5` : 'pas trouvé'}`,
    ...(s.streak > 1 ? [`🔥 ${s.streak} jours de suite`] : []),
    `${location.origin}/#/devine?jour=1`,
  ].join('\n'));
}

// ---------- Clavier (PC) : 1 à 6 pour buzzer, 1 à 4 pour répondre, Entrée pour continuer ----------
document.addEventListener('keydown', (e) => {
  const g = cur;
  if (!g || !g.round || g.over || e.repeat || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  if (!$('#gmPanel') || !$('#sheet').hidden) return;
  if (e.key === 'Enter' && g.round.done && !e.target.closest('a, button')) { $('#gmNext')?.click(); return; }
  const n = Number(e.key);
  if (!n || g.round.done) return;
  if (isBuzz(g) && g.round.buzzer === null) buzz(g, n - 1);
  else $$('.gm-c')[n - 1]?.click();
});
