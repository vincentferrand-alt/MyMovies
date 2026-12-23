import * as db from './db.js';
import * as cfg from './config.js';
import { buildProfile, match, diversify, top, normGenres } from './taste.js';
import { img, search, details, recommendations, person, omdb, tmdb, tmdbList, genreNames, moreInfo, fromList } from './tmdb.js';
import * as game from './game.js';

// ======================================================================
// Outils
// ======================================================================
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const view = $('#view');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const today = () => new Date().toISOString().slice(0, 10);
const initials = (name) => (name || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

const fmtDate = (iso, opts = { day: 'numeric', month: 'long', year: 'numeric' }) => {
  if (!iso) return '';
  const d = new Date(iso + (iso.length === 10 ? 'T12:00:00' : ''));
  return isNaN(d) ? '' : new Intl.DateTimeFormat('fr-FR', opts).format(d);
};
const daysUntil = (iso) => Math.round((new Date(iso + 'T12:00:00') - new Date(today() + 'T12:00:00')) / 86400000);
const inDays = (n) => (n === 0 ? "aujourd'hui" : n === 1 ? 'demain' : n < 0 ? 'sorti' : `dans ${n} j`);
const runtime = (min) => (min ? (min >= 60 ? `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}` : `${min} min`) : '');
const typeLabel = (t) => (t === 'tv' ? 'Série' : 'Film');
const TV_STATUS = {
  'Returning Series': 'En cours', Ended: 'Terminée', Canceled: 'Annulée',
  'In Production': 'En production', Planned: 'Prévue', Pilot: 'Pilote',
};

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2600);
}

const ICON = {
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
};

function posterHTML(path, title, size = 'w342') {
  return `<div class="poster">${path
    ? `<img src="${img(path, size)}" alt="" loading="lazy" decoding="async">`
    : `<div class="ph">${esc(title)}</div>`}</div>`;
}

const fmtRating = (v) => String(Math.round(v * 2) / 2).replace('.', ',');

// Étoiles avec demi-points : une rangée grise et, par-dessus, une rangée dorée
// coupée à la bonne largeur (3,5 → 70 %).
function starsHTML(value = 0, { readonly = false, name = 'rating' } = {}) {
  const row = ICON.star.repeat(5);
  const pct = Math.max(0, Math.min(5, value || 0)) * 20;
  return `<div class="stars${readonly ? ' ro' : ''}" data-name="${name}" data-value="${value || 0}" ${readonly ? `aria-label="${fmtRating(value || 0)} sur 5"` : 'role="slider" aria-valuemin="0" aria-valuemax="5" tabindex="0"'}>
    <div class="st-base">${row}</div><div class="st-fill" style="width:${pct}%"><div>${row}</div></div>
    ${readonly ? '' : `<span class="st-bubble">${value ? fmtRating(value) : ''}</span>`}</div>`;
}

// Noter au doigt : on touche ou on fait glisser, par pas d'une demi-étoile.
// Toucher à nouveau la même note l'efface.
function bindStars(root, onChange) {
  $$('.stars:not(.ro)', root).forEach((el) => {
    const fill = $('.st-fill', el), bubble = $('.st-bubble', el);
    const paint = (v) => {
      fill.style.width = `${v * 20}%`;
      bubble.textContent = v ? fmtRating(v) : '';
      el.setAttribute('aria-valuenow', String(v));
    };
    const valueAt = (x) => {
      const r = $('.st-base', el).getBoundingClientRect();
      const f = (x - r.left) / r.width;
      return Math.max(0.5, Math.min(5, Math.ceil(f * 10) / 2));
    };
    let start = null, dragging = false, last = 0;
    el.addEventListener('pointerdown', (e) => {
      start = { x: e.clientX, before: Number(el.dataset.value) || 0 };
      dragging = false;
      last = valueAt(e.clientX);
      el.setPointerCapture?.(e.pointerId);
      el.classList.add('active');
      paint(last);
    });
    el.addEventListener('pointermove', (e) => {
      if (!start) return;
      if (Math.abs(e.clientX - start.x) > 6) dragging = true;
      const v = valueAt(e.clientX);
      if (v !== last) { last = v; paint(v); navigator.vibrate?.(8); }
    });
    const end = (e, cancel) => {
      if (!start) return;
      el.classList.remove('active');
      let v = cancel ? start.before : last;
      if (!cancel && !dragging && v === start.before) v = 0; // retoucher la même note l'efface
      start = null;
      el.dataset.value = v;
      paint(v);
      if (!cancel) onChange?.(v);
    };
    el.addEventListener('pointerup', (e) => end(e, false));
    el.addEventListener('pointercancel', (e) => end(e, true));
    el.addEventListener('keydown', (e) => {
      let v = Number(el.dataset.value) || 0;
      if (e.key === 'ArrowRight') v = Math.min(5, v + 0.5); else if (e.key === 'ArrowLeft') v = Math.max(0, v - 0.5); else return;
      e.preventDefault(); el.dataset.value = v; paint(v); onChange?.(v);
    });
  });
}

// Petite file d'attente pour ne pas lancer 50 requêtes TMDB d'un coup.
async function pool(list, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) {
      const k = i++;
      try { out[k] = await fn(list[k], k); } catch (e) { out[k] = null; }
    }
  }));
  return out;
}

const APP_VERSION = '2.5.0';

// Android / Chrome : on garde la proposition d'installation pour un bouton maison.
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  const p = document.getElementById('androidInstall');
  if (p) p.hidden = false;
});
window.addEventListener('appinstalled', () => { installPrompt = null; toast('MyMovies est installée ✓'); });

// Reconnaissance vocale du navigateur (Safari iOS 14.5+, Chrome Android).
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

function bindDictation(btn, textarea) {
  let rec = null, active = false;
  const label = btn.textContent;
  const addText = (txt) => {
    const lines = txt.split(/\s*(?:,|;|\.|\bvirgule\b|\bpoint\b|\bpuis\b)\s*/i).map((x) => x.trim()).filter(Boolean)
      .map((x) => x.charAt(0).toUpperCase() + x.slice(1));
    if (!lines.length) return;
    const cur = textarea.value.replace(/\s+$/, '');
    textarea.value = (cur ? cur + '\n' : '') + lines.join('\n');
    textarea.scrollTop = textarea.scrollHeight;
  };
  const stop = () => { active = false; btn.textContent = label; btn.classList.remove('rec'); try { rec?.stop(); } catch {} };
  const start = () => {
    rec = new SpeechRec();
    rec.lang = 'fr-FR';
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) addText(e.results[i][0].transcript);
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { toast('Autorisez le micro pour ce site dans les réglages'); stop(); }
    };
    rec.onend = () => { if (active) { try { rec.start(); } catch { stop(); } } };
    try { rec.start(); active = true; btn.textContent = '⏹ Arrêter la dictée'; btn.classList.add('rec'); }
    catch { toast('Dictée indisponible sur ce navigateur'); }
  };
  btn.addEventListener('click', () => (active ? stop() : start()));
}

// ======================================================================
// Préférences d'affichage (gardées sur l'appareil)
// ======================================================================
const prefs = JSON.parse(localStorage.getItem('mm-prefs') || '{}');
const savePrefs = () => localStorage.setItem('mm-prefs', JSON.stringify(prefs));
const listPrefs = (key) => (prefs[key] ||= { type: 'all', sort: 'added', dir: 'desc', genre: '' });

// ======================================================================
// Ajout / mise à jour d'un titre
// ======================================================================
async function addTitle(type, tmdbId, { status, myRating = 0, myReview = '' }) {
  const id = db.keyOf(type, tmdbId);
  const existing = db.get(id);
  const d = await details(type, tmdbId);
  const item = {
    ...(existing || {}),
    ...d,
    id,
    status,
    myRating: myRating || existing?.myRating || 0,
    myReview: myReview || existing?.myReview || '',
    addedAt: existing?.addedAt || Date.now(),
    watchedAt: status === 'seen' ? existing?.watchedAt || today() : existing?.watchedAt || '',
    seenAt: status === 'seen' && existing?.status !== 'seen' ? Date.now() : existing?.seenAt || 0,
  };
  // Titres aimés dont celui-ci est proche (s'il vient de « Pour moi »), pour garder la même estimation.
  const near = existing?.near || nearOf(id);
  if (near?.length) item.near = near;
  await db.put(item);
  return item;
}

async function refreshItem(item) {
  const d = await details(item.type, item.tmdbId);
  const cur = db.get(item.id);
  if (!cur) return null;
  return db.put({ ...cur, ...d });
}

const STALE = { movie: 14 * 86400000, tv: 12 * 3600000 };
const isStale = (it) => !it.refreshedAt || Date.now() - it.refreshedAt > STALE[it.type];

// ======================================================================
// Routeur
// ======================================================================
const TABS = { vu: 'Vu', 'a-voir': 'À voir', sorties: 'Sorties', 'pour-moi': 'Suggestions pour moi', bonus: 'Bonus' };
const TAB_NAMES = { vu: 'Vu', 'a-voir': 'À voir', sorties: 'Sorties', 'pour-moi': 'Pour moi', bonus: 'Bonus' };
let currentRoute = '';
let navDepth = 0;
game.init({ toast, shareText, addTitle });
const homeHash = () => '#/' + cfg.homeTab();

// Onglets du bas : ordre et onglets masqués choisis dans « Personnaliser »
function applyTabs() {
  const bar = $('.tabbar');
  const visible = cfg.visibleTabs();
  cfg.tabOrder().forEach((id) => {
    const a = $(`a[data-tab="${id}"]`, bar);
    a.hidden = !visible.includes(id);
    bar.appendChild(a);
  });
  bar.style.setProperty('--tabs-n', visible.length);
}

function route() {
  const full = location.hash.replace(/^#\/?/, '') || cfg.homeTab();
  const qi = full.indexOf('?');
  const hash = qi < 0 ? full : full.slice(0, qi);
  const params = new URLSearchParams(qi < 0 ? '' : full.slice(qi + 1));
  const [name, ...args] = hash.split('/');
  currentRoute = name;
  const isTab = name in TABS;
  $$('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === name));
  $('#backBtn').hidden = isTab;
  $('#settingsBtn').hidden = !isTab;
  $('#addBtn').hidden = ['reglages', 'import', 'lot', 'perso', 'gouts', 'devine'].includes(name);
  document.body.classList.toggle('playing', name === 'devine');
  game.leave();
  $('#pageTitle').textContent = TABS[name] || '';
  enterPage();
  window.scrollTo(0, 0);
  view.innerHTML = '';
  swipe = null;
  requestAnimationFrame(slideIn);

  switch (name) {
    case 'vu': return renderList('seen');
    case 'a-voir': return renderList('towatch');
    case 'sorties': return renderUpcoming();
    case 'pour-moi': return renderSuggestions();
    case 'fiche': return renderDetail(args[0], Number(args[1]));
    case 'personne': return renderPerson(Number(args[0]));
    case 'reglages': return renderSettings();
    case 'import': return renderImport(params);
    case 'ce-soir': return renderTonight();
    case 'lot': return renderLot(params);
    case 'bonus': return renderBonus(params);
    case 'devine': $('#pageTitle').textContent = 'Devine le film'; return game.renderPlay(view, params);
    case 'perso': return renderCustomize();
    case 'gouts': return renderTaste();
    default: location.hash = homeHash();
  }
}

// Mémoire du défilement : au retour arrière, on retrouve la page (et chaque rangée de jaquettes) là où on l'avait laissée.
const scrollMem = new Map();
let pageId = 0, pageSeq = 0, restoring = null;
const rowKey = (el) => {
  const holder = el.closest('[data-theme]');
  const all = $$(el.className.split(' ').map((c) => '.' + c).join(''), view);
  return (holder ? holder.dataset.theme : '') + '|' + el.className + '|' + (holder ? 0 : all.indexOf(el));
};
function snapshot() {
  if (restoring || !pageId) return;
  const rows = {};
  $$('.hscroll, .top-chips, .cast', view).forEach((el) => { if (el.scrollLeft) rows[rowKey(el)] = el.scrollLeft; });
  scrollMem.set(pageId, { y: window.scrollY, rows });
}
document.addEventListener('scroll', debounce(snapshot, 80), { capture: true, passive: true });
document.addEventListener('click', snapshot, true);
function enterPage() {
  snapshot();
  const known = history.state?.mmId;
  if (known) pageId = known;
  else { pageId = Date.now() * 100 + (++pageSeq % 100); history.replaceState({ ...(history.state || {}), mmId: pageId }, ''); }
  const mem = known && scrollMem.get(known);
  restoring = null;
  if (!mem || (!mem.y && !Object.keys(mem.rows).length)) return;
  // Le contenu arrive souvent en différé (TMDB) : on réessaie pendant quelques secondes, sauf si l'utilisateur touche l'écran.
  const job = { mem, until: Date.now() + 4000 };
  restoring = job;
  const stop = () => { if (restoring === job) restoring = null; ['touchstart', 'wheel', 'keydown', 'mousedown'].forEach((t) => window.removeEventListener(t, stop, true)); };
  ['touchstart', 'wheel', 'keydown', 'mousedown'].forEach((t) => window.addEventListener(t, stop, true));
  const tick = () => {
    if (restoring !== job) return;
    let ok = true;
    if (Math.abs(window.scrollY - mem.y) > 2) {
      if (document.documentElement.scrollHeight >= mem.y + window.innerHeight - 4) window.scrollTo(0, mem.y);
      ok = false;
    }
    const rows = $$('.hscroll, .top-chips, .cast', view);
    Object.entries(mem.rows).forEach(([k, x]) => {
      const el = rows.find((r) => rowKey(r) === k);
      if (!el) { ok = false; return; }
      if (Math.abs(el.scrollLeft - x) > 2) { el.scrollLeft = x; ok = ok && Math.abs(el.scrollLeft - x) <= 2; }
    });
    // On continue un peu même une fois en place : les sagas se ré-affichent parfois après un complément d'infos.
    if (Date.now() < job.until && !(ok && Date.now() > job.until - 2500)) requestAnimationFrame(tick);
    else stop();
  };
  requestAnimationFrame(tick);
}

window.addEventListener('hashchange', () => { navDepth++; route(); });
$('#backBtn').addEventListener('click', () => {
  if (navDepth > 0 && history.length > 1) history.back();
  else location.hash = homeHash();
});

// Ré-affiche la vue courante quand la base change (sauf fiches, gérées localement).
db.onChange(debounce(() => {
  if (currentRoute === 'vu' || currentRoute === 'a-voir') updateGrid?.();
}, 50));

// ======================================================================
// Listes « Vu » et « À voir »
// ======================================================================
let updateGrid = null;

// Moment où le titre est passé dans « Vu » (seenAt), sinon date « Vu le », sinon date d'ajout
function seenTime(i) {
  return i.seenAt || (i.watchedAt && Date.parse(i.watchedAt + 'T23:59:59')) || i.addedAt || 0;
}

const SORTS = {
  added: { label: "Date d'ajout", key: (i) => i.addedAt || 0, dir: 'desc' },
  recent: { label: 'Vus récemment', key: seenTime, dir: 'desc', only: 'seen' },
  watched: { label: 'Date de visionnage', key: (i) => i.watchedAt || '', dir: 'desc', only: 'seen' },
  title: { label: 'Titre', key: (i) => norm(i.title), dir: 'asc' },
  year: { label: 'Année', key: (i) => i.releaseDate || i.year || '', dir: 'desc' },
  mine: { label: 'Ma note', key: (i) => i.myRating || 0, dir: 'desc' },
  tmdb: { label: 'Note TMDB', key: (i) => i.tmdbRating || 0, dir: 'desc' },
  duration: { label: 'Durée', key: (i) => (i.type === 'movie' && i.runtime) || 0, dir: 'asc', missingLast: true },
  match: { label: 'Selon mes goûts', key: (i) => matchOf(i).score, dir: 'desc', only: 'towatch' },
  next: { label: 'Prochain épisode', key: (i) => i.nextEpisode?.date || '9999', dir: 'asc' },
};

const VIEW_ICONS = {
  grid: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="9" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/><rect x="14" y="15" width="7" height="6" rx="1.5"/></svg>',
  list: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="4" height="5" rx="1"/><rect x="3" y="15" width="4" height="5" rx="1"/><path d="M10 6h11M10 9h7M10 17h11M10 20h7"/></svg>',
  flow: '<svg viewBox="0 0 24 24"><rect x="8" y="4" width="8" height="16" rx="1.5"/><path d="M5 6.5v11M2 8v8M19 6.5v11M22 8v8"/></svg>',
  themes: '<svg viewBox="0 0 24 24"><path d="M3 6h18M3 12h18M3 18h18"/><rect x="3" y="4" width="4" height="4" rx="1"/><rect x="3" y="10" width="4" height="4" rx="1"/><rect x="3" y="16" width="4" height="4" rx="1"/></svg>',
  filter: '<svg viewBox="0 0 24 24"><path d="M3 5h18M6 12h12M10 19h4"/></svg>',
};
const DURATION_FILTERS = [['', 'Toutes'], ['100', 'Moins de 1 h 40'], ['120', 'Moins de 2 h'], ['long', 'Plus de 2 h']];
const RATING_FILTERS = [['', 'Toutes'], ['5', '★★★★★'], ['4', '★★★★ et +'], ['3', '★★★ et +'], ['none', 'Pas encore notés']];

function renderList(status) {
  const key = status === 'seen' ? 'seen' : 'towatch';
  const p = listPrefs(key);
  p.view ||= 'grid';
  const sortOpts = Object.entries(SORTS).filter(([, s]) => !s.only || s.only === status);
  if (!SORTS[p.sort] || (SORTS[p.sort].only && SORTS[p.sort].only !== status)) p.sort = 'added';

  view.innerHTML = `
    <div class="controls">
      <div class="row" style="flex-wrap:nowrap">
        <div class="searchbox" style="flex:1">
          ${ICON.search}
          <input type="search" id="q" placeholder="Titre, acteur, réalisateur…" autocomplete="off" enterkeyhint="search" value="${esc(p.q || '')}">
          <button class="clear" id="qClear" aria-label="Effacer" ${p.q ? '' : 'hidden'}>✕</button>
        </div>
        <button class="dir-btn filt-btn" id="filtBtn" aria-label="Filtres et tri">${VIEW_ICONS.filter}<i id="filtDot"></i></button>
      </div>
      <div class="row" style="justify-content:space-between;flex-wrap:nowrap">
        <div class="seg" id="typeSeg"><button data-v="all">Tous</button><button data-v="movie">Films</button><button data-v="tv">Séries</button></div>
        <div class="seg views" id="viewSeg">
          <button data-v="grid" aria-label="Affiches">${VIEW_ICONS.grid}</button>
          <button data-v="list" aria-label="Liste">${VIEW_ICONS.list}</button>
          <button data-v="flow" aria-label="Jaquettes">${VIEW_ICONS.flow}</button>
          <button data-v="themes" aria-label="Par thème">${VIEW_ICONS.themes}</button>
        </div>
      </div>
    </div>
    ${status === 'towatch' && cfg.get('quick') ? '<div class="quick-row"><a class="tonight-btn" href="#/ce-soir">🌙 Que regarder ce soir ?</a><a class="tonight-btn alt" href="#/lot">➕ Ajout rapide</a></div>' : ''}
    <div class="lib" id="lib">
      <div class="aside-backdrop" id="asideBd"></div>
      <aside class="aside" id="aside">
        <div class="aside-head"><b>Trier et filtrer</b><button class="textbtn" id="asideClose">OK</button></div>
        <h4>Trier par</h4>
        <div class="opts" id="sortOpts">${sortOpts.map(([k, s]) => `<button data-v="${k}">${s.label}</button>`).join('')}</div>
        <button class="btn ghost small mt" id="dirBtn" style="width:100%"></button>
        <h4>Durée (films)</h4>
        <div class="opts" id="durOpts">${DURATION_FILTERS.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div>
        <h4>Mes listes</h4>
        <div class="opts" id="flagOpts"><button data-v="">Tous</button><button data-v="fav">❤️ Coups de cœur</button><button data-v="reco">👍 À conseiller</button></div>
        <h4>Ma note</h4>
        <div class="opts" id="rateOpts">${RATING_FILTERS.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div>
        <h4>Genre</h4>
        <div class="opts" id="genreOpts"></div>
        <h4>Époque</h4>
        <div class="opts" id="decadeOpts"></div>
        <button class="btn ghost small mt" id="resetFilt" style="width:100%">Effacer les filtres</button>
      </aside>
      <div class="lib-main">
        <div class="count-row"><div class="count" id="count"></div><button class="chip" id="shareList" hidden>↗ Partager la liste</button></div>
        <div id="gridWrap"></div>
      </div>
    </div>`;

  const q = $('#q'), qClear = $('#qClear');
  const lib = $('#lib');
  const openAside = (on) => lib.classList.toggle('aside-open', on);
  $('#filtBtn').onclick = () => openAside(!lib.classList.contains('aside-open'));
  $('#asideClose').onclick = $('#asideBd').onclick = () => openAside(false);

  const decadeOf = (i) => { const y = Number(i.year); return y ? `${Math.floor(y / 10) * 10}` : ''; };

  const paint = () => {
    $$('#typeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.v === p.type));
    $$('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.v === p.view));
    $$('#sortOpts button').forEach((b) => b.classList.toggle('on', b.dataset.v === p.sort));
    $$('#rateOpts button').forEach((b) => b.classList.toggle('on', b.dataset.v === (p.rating || '')));
    $$('#flagOpts button').forEach((b) => b.classList.toggle('on', b.dataset.v === (p.flag || '')));
    $$('#durOpts button').forEach((b) => b.classList.toggle('on', b.dataset.v === (p.dur || '')));
    $('#dirBtn').innerHTML = `${p.dir === 'asc' ? ICON.up : ICON.down} ${p.dir === 'asc' ? 'Ordre croissant' : 'Ordre décroissant'}`;
    lib.classList.toggle('mode-list', p.view === 'list');
    savePrefs();

    const base = db.all().filter((i) => i.status === status);
    const ofType = base.filter((i) => p.type === 'all' || i.type === p.type);
    const genres = [...new Set(ofType.flatMap((i) => i.genres || []))].sort((a, b) => a.localeCompare(b, 'fr'));
    if (p.genre && !genres.includes(p.genre)) p.genre = '';
    $('#genreOpts').innerHTML = [['', 'Tous'], ...genres.map((g) => [g, g])].map(([v, l]) => `<button data-v="${esc(v)}" class="${v === (p.genre || '') ? 'on' : ''}">${esc(l)}</button>`).join('');
    const decades = [...new Set(ofType.map(decadeOf).filter(Boolean))].sort().reverse();
    if (p.decade && !decades.includes(p.decade)) p.decade = '';
    $('#decadeOpts').innerHTML = [['', 'Toutes'], ...decades.map((d) => [d, `Années ${d}`])]
      .map(([v, l]) => `<button data-v="${v}" class="${v === (p.decade || '') ? 'on' : ''}">${l}</button>`).join('');

    let list = ofType.filter((i) => !p.genre || (i.genres || []).includes(p.genre));
    if (p.decade) list = list.filter((i) => decadeOf(i) === p.decade);
    if (p.flag) list = list.filter((i) => i[p.flag]);
    if (p.dur === 'long') list = list.filter((i) => i.type === 'movie' && i.runtime > 120);
    else if (p.dur) list = list.filter((i) => i.type === 'movie' && i.runtime && i.runtime < Number(p.dur));
    if (p.rating === 'none') list = list.filter((i) => !i.myRating);
    else if (p.rating) list = list.filter((i) => (i.myRating || 0) >= Number(p.rating));

    const query = norm(p.q || '').trim();
    const matchedPeople = new Set();
    if (query) {
      list = list.filter((i) => {
        if (norm(i.title).includes(query) || norm(i.originalTitle).includes(query)) return true;
        const people = [...(i.cast || []), ...(i.directors || [])].filter((x) => norm(x.name).includes(query));
        people.forEach((x) => matchedPeople.add(x.name));
        return people.length > 0;
      });
    }

    const s = SORTS[p.sort];
    list.sort((a, b) => {
      const ka = s.key(a), kb = s.key(b);
      if (s.missingLast && (!ka || !kb)) return (!ka) - (!kb);
      const r = ka < kb ? -1 : ka > kb ? 1 : 0;
      return p.dir === 'asc' ? r : -r;
    });

    setNav(list);
    const activeFilters = [p.genre, p.decade, p.rating, p.flag, p.dur].filter(Boolean).length;
    $('#filtDot').hidden = !activeFilters;

    const total = base.length;
    const peopleHint = matchedPeople.size ? ` · avec ${[...matchedPeople].slice(0, 3).join(', ')}` : '';
    $('#count').textContent = total ? `${list.length} titre${list.length > 1 ? 's' : ''}${list.length !== total ? ` sur ${total}` : ''} · tri : ${s.label.toLowerCase()}${peopleHint}` : '';

    const wrap = $('#gridWrap');
    const card = (i) => cardHTML(i, { match: p.sort === 'match' });
    const shareBtn = $('#shareList');
    shareBtn.hidden = !list.length;
    shareBtn.onclick = () => shareList(list, p.flag === 'fav' ? 'Mes coups de cœur' : p.flag === 'reco' ? 'Les titres que je conseille'
      : status === 'seen' ? 'Les films et séries que j’ai vus' : 'Ma liste à voir');
    if (!total) {
      wrap.innerHTML = status === 'seen'
        ? emptyHTML('🎬', 'Aucun titre vu pour l’instant', 'Touchez le bouton + pour ajouter un film ou une série que vous avez déjà vu.')
        : emptyHTML('🍿', 'Votre liste à voir est vide', 'Touchez + pour noter un film ou une série à voir, ou piochez dans l’onglet « Pour moi ».');
      return;
    }
    if (!list.length) {
      wrap.innerHTML = p.flag ? emptyHTML(p.flag === 'fav' ? '❤️' : '👍', 'Liste vide', 'Ouvrez une fiche et touchez « Coup de cœur » ou « À conseiller » pour l’ajouter ici.')
        : emptyHTML('🔎', 'Aucun résultat', 'Essayez un autre mot, ou retirez un filtre.');
      return;
    }
    if (p.view === 'themes') {
      wrap.innerHTML = themeRowsHTML(list, card) + '<p class="source">Un titre peut apparaître dans plusieurs thèmes.</p>';
      ensureKeywords(list);
      return;
    }
    if (p.view === 'list') wrap.innerHTML = `<div class="rows">${list.map((i) => rowItemHTML(i, { match: p.sort === 'match' })).join('')}</div>`;
    else if (p.view === 'flow') renderFlow(wrap, list);
    else wrap.innerHTML = `<div class="grid">${list.map(card).join('')}</div>`;
  };
  // Ré-affichage après une synchro ou une actualisation : on garde la jaquette sélectionnée au clavier.
  updateGrid = () => {
    const fh = document.activeElement?.closest?.('#gridWrap a')?.getAttribute('href');
    paint();
    if (fh) $$('#gridWrap a').find((a) => a.getAttribute('href') === fh)?.focus({ preventScroll: true });
  };
  swipeTabs(['all', 'movie', 'tv'], () => p.type || 'all', (v) => { p.type = v; paint(); });

  q.addEventListener('input', debounce(() => { p.q = q.value; qClear.hidden = !q.value; paint(); }, 120));
  qClear.addEventListener('click', () => { q.value = ''; p.q = ''; qClear.hidden = true; paint(); q.focus(); });
  $('#typeSeg').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.type = b.dataset.v; paint(); } };
  $('#viewSeg').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.view = b.dataset.v; paint(); } };
  $('#sortOpts').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.sort = b.dataset.v; p.dir = SORTS[p.sort].dir; paint(); } };
  $('#flagOpts').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.flag = b.dataset.v; paint(); } };
  $('#durOpts').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.dur = b.dataset.v; if (b.dataset.v && p.type === 'tv') p.type = 'movie'; paint(); } };
  $('#rateOpts').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.rating = b.dataset.v; paint(); } };
  $('#genreOpts').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.genre = b.dataset.v; paint(); } };
  $('#decadeOpts').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.decade = b.dataset.v; paint(); } };
  $('#dirBtn').onclick = () => { p.dir = p.dir === 'asc' ? 'desc' : 'asc'; paint(); };
  $('#resetFilt').onclick = () => { p.genre = ''; p.decade = ''; p.rating = ''; p.flag = ''; p.dur = ''; paint(); };
  paint();

  backgroundRefresh(db.all().filter((i) => i.status === status && i.type === 'tv'));
}

function rowItemHTML(i, opts) {
  const meta = [i.year, typeLabel(i.type), i.type === 'tv' ? (i.seasons ? `${i.seasons} saison${i.seasons > 1 ? 's' : ''}` : '') : runtime(i.runtime)].filter(Boolean).join(' · ');
  const next = i.type === 'tv' && i.nextEpisode?.date && daysUntil(i.nextEpisode.date) >= 0
    ? `<span class="pill">S${i.nextEpisode.season}E${i.nextEpisode.episode} · ${fmtDate(i.nextEpisode.date, { day: 'numeric', month: 'short' })}</span>` : '';
  return `<a class="rowitem" href="#/fiche/${i.type}/${i.tmdbId}">
    <div class="poster">${i.poster ? `<img src="${img(i.poster, 'w154')}" alt="" loading="lazy" decoding="async">` : `<div class="ph">${esc(i.title)}</div>`}</div>
    <div class="ri">
      <b>${esc(i.title)}${i.fav ? ' ❤️' : ''}${i.reco ? ' 👍' : ''}</b>
      <span>${esc(meta)}</span>
      <span class="g">${esc((i.genres || []).slice(0, 3).join(', '))}</span>
      <div class="rr">${i.myRating ? starsHTML(i.myRating, { readonly: true }) : '<span class="muted">Pas noté</span>'}
        ${i.tmdbRating ? `<span class="tm">TMDB ${i.tmdbRating.toFixed(1)}</span>` : ''}${opts?.match ? `<span class="pill">${matchOf(i).pct} % pour vous</span>` : ''}${next}</div>
    </div></a>`;
}

// Carrousel de jaquettes avec effet 3D (« coverflow »)
function renderFlow(wrap, list) {
  wrap.innerHTML = `<div class="flow" id="flow">${list.map((i) => `
      <a class="fl" href="#/fiche/${i.type}/${i.tmdbId}" data-id="${i.id}">
        <div class="poster">${i.poster ? `<img src="${img(i.poster, 'w500')}" alt="" loading="lazy" decoding="async">` : `<div class="ph">${esc(i.title)}</div>`}</div>
      </a>`).join('')}</div>
    <div class="flow-info" id="flowInfo"></div>`;
  const flow = $('#flow');
  const items = $$('.fl', flow);
  const info = $('#flowInfo');
  let current = -1, lastSize = '';
  // Taille des jaquettes selon l'écran : la plus grande qui tient en hauteur avec les infos dessous,
  // sans dépasser une part raisonnable de la largeur (portrait ou paysage, téléphone, Fold ou iPad).
  const fit = () => {
    const size = `${window.innerWidth}x${window.innerHeight}`;
    if (size === lastSize) return;
    lastSize = size;
    const tabbar = $('.tabbar');
    const tb = tabbar?.getBoundingClientRect();
    const bottom = tb && tb.width > window.innerWidth / 2 && tb.top > window.innerHeight / 2 ? tb.top : window.innerHeight;
    const top = flow.getBoundingClientRect().top + window.scrollY;
    const infoH = Math.max(info.offsetHeight, 150) + 18;
    const avail = bottom - top - 36 - infoH - 8; // 36 = marges haut/bas du carrousel
    const w = flow.clientWidth;
    const portrait = window.innerHeight >= window.innerWidth;
    const maxW = w * (portrait ? (w < 500 ? 0.7 : 0.58) : (w < 900 ? 0.38 : 0.36));
    const fw = Math.round(Math.max(140, Math.min(maxW, (avail * 2) / 3)));
    flow.style.setProperty('--fw', fw + 'px');
    const c = items[current];
    if (c) flow.scrollLeft = c.offsetLeft + c.offsetWidth / 2 - flow.clientWidth / 2;
  };
  const update = () => {
    if (!flow.isConnected) { window.removeEventListener('resize', update); return; }
    fit();
    const mid = flow.scrollLeft + flow.clientWidth / 2;
    let best = 0, bestD = Infinity;
    items.forEach((el, k) => {
      const c = el.offsetLeft + el.offsetWidth / 2;
      const d = (c - mid) / el.offsetWidth; // distance en « cartes »
      const a = Math.max(-1, Math.min(1, d));
      el.style.transform = `perspective(900px) translateZ(${-Math.abs(a) * 140}px) rotateY(${-a * 42}deg) scale(${1 - Math.min(Math.abs(d), 2) * 0.06})`;
      el.style.zIndex = String(100 - Math.round(Math.abs(d) * 10));
      el.style.opacity = String(Math.max(0.35, 1 - Math.abs(d) * 0.22));
      if (Math.abs(d) < bestD) { bestD = Math.abs(d); best = k; }
    });
    if (best !== current) {
      current = best;
      const it = list[best];
      info.innerHTML = `<b>${esc(it.title)}</b><span>${esc([it.year, typeLabel(it.type), it.type === 'movie' ? runtime(it.runtime) : '', (it.genres || []).slice(0, 2).join(', ')].filter(Boolean).join(' · '))}</span>
        <div class="flow-rates">
          <div class="rate mine"><b>${it.myRating ? `★ ${fmtRating(it.myRating)}` : '—'}</b><span>Ma note</span></div>
          ${it.tmdbRating ? `<div class="rate"><b>${it.tmdbRating.toFixed(1).replace('.', ',')}</b><span>TMDB</span></div>` : ''}
        </div>
        <small>${best + 1} / ${list.length}</small>`;
    }
  };
  let raf = 0;
  flow.addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(update); }, { passive: true });
  window.addEventListener('resize', update, { passive: true });
  // Un toucher sur une jaquette qui n'est pas au centre la centre d'abord.
  flow.addEventListener('click', (e) => {
    const a = e.target.closest('.fl');
    if (!a) return;
    const k = items.indexOf(a);
    if (k !== current) { e.preventDefault(); a.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' }); }
  });
  requestAnimationFrame(update);
}


// ======================================================================
// Classement par thème
// ======================================================================
const THEMES = [
  { id: 'kids', label: '👨‍👩‍👧 Avec les enfants', test: (g) => (g.has('Familial') || g.has('Animation') || g.has('Kids')) && !g.has('Horreur') },
  { id: 'hero', label: '🦸 Super-héros', test: (g, k) => k.some((x) => /superhero|super-héros|super hero|marvel cinematic universe|dc extended universe|based on comic|superpower/.test(x)) },
  { id: 'anim', label: '🎨 Animation', test: (g) => g.has('Animation') },
  { id: 'horror', label: '🔪 Horreur', test: (g) => g.has('Horreur') },
  { id: 'scifi', label: '🚀 Science-fiction & fantastique', test: (g) => g.has('Science-Fiction') || g.has('Fantastique') || g.has('Science-Fiction & Fantastique') },
  { id: 'action', label: '💥 Action & aventure', test: (g) => g.has('Action') || g.has('Aventure') || g.has('Action & Adventure') },
  { id: 'comedy', label: '😂 Comédie', test: (g) => g.has('Comédie') },
  { id: 'thriller', label: '🕵️ Thriller & policier', test: (g) => g.has('Thriller') || g.has('Crime') || g.has('Mystère') },
  { id: 'drama', label: '🎭 Drame', test: (g) => g.has('Drame') },
  { id: 'romance', label: '💕 Romance', test: (g) => g.has('Romance') },
  { id: 'history', label: '⚔️ Guerre & histoire', test: (g) => g.has('Guerre') || g.has('Histoire') || g.has('War & Politics') },
  { id: 'docu', label: '📚 Documentaire', test: (g) => g.has('Documentaire') },
];

function genresOf(it, gmap) {
  const names = it.genres?.length ? it.genres : (it.genreIds || []).map((id) => gmap?.[id]).filter(Boolean);
  return new Set(names);
}

// items : titres de la base ou de TMDB ; cardFn : fonction qui fabrique une carte
function themeRowsHTML(items, cardFn, gmap = {}, { tools = true } = {}) {
  const groups = THEMES.map((t) => ({ ...t, items: [] }));
  const other = [];
  for (const it of items) {
    const g = genresOf(it, gmap), k = it.keywords || [];
    let found = false;
    for (const grp of groups) if (grp.test(g, k)) { grp.items.push(it); found = true; }
    if (!found) other.push(it);
  }
  const rows = groups.filter((g) => g.items.length);
  if (other.length) rows.push({ id: 'other', label: '🎬 Autres', items: other });
  if (!rows.length) return '';
  return (tools ? themeToolsHTML() : '') + rows.map((g) => `<details class="theme" data-theme="${g.id}" ${themeClosed.has(g.id) ? '' : 'open'}>
      <summary class="sect theme-h">${g.label} <span>${g.items.length}</span></summary>
      <div class="hscroll">${g.items.map(cardFn).join('')}</div></details>`).join('');
}

// Les mots-clés (utiles pour « Super-héros ») ne sont connus que pour les titres
// ajoutés ou actualisés depuis la version 1.6 : on complète en arrière-plan.
let kwBusy = false;
async function ensureKeywords(list, done) {
  if (kwBusy || !navigator.onLine) return;
  const missing = list.filter((i) => db.has(i.id) && !Array.isArray(i.keywords));
  if (!missing.length) return;
  kwBusy = true;
  try { await pool(missing, 3, refreshItem); } finally { kwBusy = false; }
  done?.();
}

// ======================================================================
// Partage (mail, SMS, WhatsApp… via le menu de partage du téléphone)
// ======================================================================
async function shareText(title, text) {
  if (navigator.share) {
    try { await navigator.share({ title, text }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  // Pas de menu de partage (ordinateur) : petite feuille avec les canaux courants.
  const enc = encodeURIComponent;
  sheet.hidden = false; backdrop.hidden = false; document.body.classList.add('sheet-open');
  sheet.innerHTML = `<div class="grab"></div>
    <header><h2>Partager</h2><button class="textbtn" id="sheetClose">Fermer</button></header>
    <div class="body"><div class="actions">
      <a class="btn ghost" href="https://wa.me/?text=${enc(text)}" target="_blank" rel="noopener">WhatsApp</a>
      <a class="btn ghost" href="sms:?&body=${enc(text)}">SMS</a>
      <a class="btn ghost" href="mailto:?subject=${enc(title)}&body=${enc(text)}">E-mail</a>
      <button class="btn" id="copyShare">Copier le texte</button>
    </div><pre class="share-preview">${esc(text)}</pre></div>`;
  $('#sheetClose').onclick = closeSheet;
  $('#copyShare').onclick = async () => { try { await navigator.clipboard.writeText(text); toast('Texte copié'); } catch { toast('Copie impossible'); } };
}

const tmdbUrl = (it) => `https://www.themoviedb.org/${it.type}/${it.tmdbId}`;
let currentTrailer = null;

function shareItem(it) {
  const who = (it.directors || []).slice(0, 2).map((p) => p.name).join(', ');
  const lines = [
    `🎬 ${it.title}${it.year ? ` (${it.year})` : ''} · ${typeLabel(it.type)}${who ? ` de ${who}` : ''}`,
    (it.genres || []).length ? it.genres.slice(0, 3).join(', ') : '',
    it.myRating ? `Ma note : ★ ${fmtRating(it.myRating)}/5${it.fav ? ' · ❤️ coup de cœur' : ''}` : (it.fav ? '❤️ Mon coup de cœur' : ''),
    it.myReview ? `« ${it.myReview.trim().slice(0, 280)} »` : '',
    it.tmdbRating ? `Note TMDB : ${it.tmdbRating.toFixed(1).replace('.', ',')}/10` : '',
    it.overview ? `\n${it.overview.slice(0, 350)}${it.overview.length > 350 ? '…' : ''}` : '',
    currentTrailer ? `\nBande-annonce : ${currentTrailer}` : '',
    `Fiche : ${tmdbUrl(it)}`,
  ].filter(Boolean);
  shareText(it.title, lines.join('\n'));
}

function shareList(list, title) {
  const lines = list.map((i) => `• ${i.title}${i.year ? ` (${i.year})` : ''}${i.type === 'tv' ? ' – série' : ''}${i.myRating ? ` ★ ${fmtRating(i.myRating)}` : ''}${i.myReview ? ` — ${i.myReview.trim().slice(0, 90)}${i.myReview.length > 90 ? '…' : ''}` : ''}`);
  shareText(title, `${title} (${list.length})\n\n${lines.join('\n')}\n\nEnvoyé depuis MyMovies 🎬`);
}

// ======================================================================
// « Plus d'infos » (dépliable, sans spoiler tant qu'on n'ouvre pas)
// ======================================================================
const money = (n) => n ? new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD', maximumFractionDigits: 0, notation: n >= 1e6 ? 'compact' : 'standard' }).format(n) : '';
const LANGS = { en: 'anglais', fr: 'français', es: 'espagnol', ja: 'japonais', ko: 'coréen', it: 'italien', de: 'allemand', zh: 'chinois', hi: 'hindi', pt: 'portugais', da: 'danois', sv: 'suédois', no: 'norvégien' };

async function loadMoreInfo(it, box) {
  box.innerHTML = '<div class="spinner"></div>';
  let r;
  try { r = await moreInfo(it.type, it.tmdbId, it.originalTitle || it.title, it.year); }
  catch (e) { box.innerHTML = `<div class="error">Infos indisponibles : ${esc(e.message)}</div>`; return; }
  const f = r.facts;
  const rows = [
    ['Sortie', fmtDate(f.releaseDate)],
    it.type === 'tv' && f.lastAirDate ? ['Dernière diffusion', fmtDate(f.lastAirDate)] : null,
    ['Langue originale', LANGS[f.originalLanguage] || f.originalLanguage],
    ['Pays', f.countries.join(', ')],
    ['Production', f.companies.slice(0, 4).join(', ')],
    f.budget ? ['Budget', money(f.budget)] : null,
    f.revenue ? ['Recettes', money(f.revenue)] : null,
  ].filter((x) => x && x[1]);
  const w = r.wiki;
  box.innerHTML = `
    <dl class="facts">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    ${w?.intro ? `<h4>Sur Wikipédia</h4><p class="wiki">${esc(w.intro).replace(/\n+/g, '<br><br>')}</p>` : ''}
    ${w?.plot ? `<details class="spoiler"><summary>⚠️ Voir l’histoire en détail (spoilers)</summary><p class="wiki">${esc(w.plot).replace(/\n+/g, '<br><br>')}</p></details>` : ''}
    ${w ? `<a class="btn ghost small mt" href="${esc(w.url)}" target="_blank" rel="noopener">Lire l’article Wikipédia</a>` : '<p class="hint">Pas d’article Wikipédia trouvé.</p>'}
    ${f.homepage ? `<a class="btn ghost small mt" href="${esc(f.homepage)}" target="_blank" rel="noopener">Site officiel</a>` : ''}`;
}


// ======================================================================
// Thèmes repliables (état mémorisé)
// ======================================================================
const themeClosed = new Set(JSON.parse(localStorage.getItem('mm-theme-closed') || '[]'));
const saveThemeClosed = () => localStorage.setItem('mm-theme-closed', JSON.stringify([...themeClosed]));
document.addEventListener('toggle', (e) => {
  const d = e.target;
  if (!d.matches?.('details.theme')) return;
  if (d.open) themeClosed.delete(d.dataset.theme); else themeClosed.add(d.dataset.theme);
  saveThemeClosed();
}, true);
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-themes]');
  if (!b) return;
  const open = b.dataset.themes === 'open';
  $$('details.theme').forEach((d) => { d.open = open; open ? themeClosed.delete(d.dataset.theme) : themeClosed.add(d.dataset.theme); });
  saveThemeClosed();
});
const themeToolsHTML = () => `<div class="theme-tools"><button class="chip" data-themes="close">⊖ Tout replier</button><button class="chip" data-themes="open">⊕ Tout déplier</button></div>`;

// ======================================================================
// Glisser le doigt (gauche / droite) hors des listes de films
// ======================================================================
let swipe = null; // { left, right } pour l'écran courant
const NO_SWIPE = '.card,.tonight,.hscroll,.flow,.rowitem,.ag,.stars,input,textarea,select,.cast,.eps,.provs,.trailer,.aside,.chips,.sheet,.person,.prov,.dismiss';
(() => {
  let sx = 0, sy = 0, st = 0, ok = false;
  view.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    ok = !!swipe && e.touches.length === 1 && !e.target.closest(NO_SWIPE) && t.clientX > 20 && t.clientX < innerWidth - 20;
    sx = t.clientX; sy = t.clientY; st = Date.now();
  }, { passive: true });
  view.addEventListener('touchend', (e) => {
    if (!ok) return;
    ok = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - sx, dy = t.clientY - sy;
    if (Math.abs(dx) > 70 && Math.abs(dy) < Math.abs(dx) * 0.55 && Date.now() - st < 800) {
      const fn = dx < 0 ? swipe.left : swipe.right;
      if (fn) { slideDir = dx < 0 ? 1 : -1; fn(); }
    }
  }, { passive: true });
})();
let slideDir = 0;
function slideIn() {
  if (!slideDir || !view.animate) return;
  view.animate([{ transform: `translateX(${slideDir * 40}px)`, opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: 'ease-out' });
  slideDir = 0;
}
// Fait défiler un groupe d'onglets : values = ['all','movie','tv'], get/set = valeur courante
function swipeTabs(values, get, set) {
  swipe = {
    left: () => { const k = values.indexOf(get()); if (k < values.length - 1) { set(values[k + 1]); slideIn(); } else slideDir = 0; },
    right: () => { const k = values.indexOf(get()); if (k > 0) { set(values[k - 1]); slideIn(); } else slideDir = 0; },
  };
}

// Liste dans laquelle on navigue d'une fiche à l'autre
let navList = JSON.parse(sessionStorage.getItem('mm-nav') || '[]');
function setNav(list) {
  navList = list.map((i) => `${i.type}/${i.tmdbId}`);
  sessionStorage.setItem('mm-nav', JSON.stringify(navList));
}
function detailSwipe(it) {
  const k = navList.indexOf(`${it.type}/${it.tmdbId}`);
  if (k < 0 || navList.length < 2) { swipe = null; return; }
  const go = (j) => { if (j >= 0 && j < navList.length) location.replace(`#/fiche/${navList[j]}`); else slideDir = 0; };
  swipe = { left: () => go(k + 1), right: () => go(k - 1) };
  const meta = $('.detail .hero .meta');
  if (meta) meta.insertAdjacentHTML('afterend', `<div class="navpos">${k > 0 ? '‹ ' : ''}${k + 1} / ${navList.length}${k < navList.length - 1 ? ' ›' : ''} · glissez pour changer</div>`);
}

// ======================================================================
// Mes plateformes + « Ce soir »
// ======================================================================
const PLATFORMS = [
  ['netflix', 'Netflix', /netflix/i], ['canal', 'Canal+', /canal\s?(\+|plus)/i], ['disney', 'Disney+', /disney/i],
  ['prime', 'Prime Video', /prime video/i], ['apple', 'Apple TV+', /apple tv\s?(\+|plus)/i], ['max', 'HBO Max', /^(hbo )?max\b/i],
  ['paramount', 'Paramount+', /paramount/i], ['francetv', 'france.tv', /france\s?tv/i], ['arte', 'Arte', /^arte/i],
  ['tf1', 'TF1+', /tf1/i], ['m6', 'M6+', /m6\s?\+|6play/i], ['crunchyroll', 'Crunchyroll', /crunchyroll/i],
];
const myPlatforms = () => new Set(cfg.ids('plat:'));

async function providersOf(it) {
  try {
    const d = await tmdb(`/${it.type}/${it.tmdbId}/watch/providers`);
    const fr = d.results?.FR || {};
    return [...(fr.flatrate || []), ...(fr.free || []), ...(fr.ads || [])].map((p) => p.provider_name);
  } catch { return []; }
}
const platformMatches = (names, mine) => PLATFORMS.filter(([id, , re]) => mine.has(id) && names.some((n) => re.test(n))).map(([, label]) => label);

const DURATIONS = [['', 'Peu importe'], ['105', 'Moins de 1 h 45'], ['135', 'Moins de 2 h 15'], ['ep', 'Un épisode']];
let tonightSeed = Math.random();

async function renderTonight(host = view) {
  if (host === view) $('#pageTitle').textContent = 'Ce soir';
  const p = listPrefs('tonight');
  const mine = myPlatforms();
  host.innerHTML = `
    <p class="hint" style="margin-top:0">Trois idées piochées dans votre liste « À voir », selon vos goûts.</p>
    <h4 class="opt-h">Temps disponible</h4>
    <div class="opts" id="tnDur">${DURATIONS.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div>
    <div class="row mt" style="gap:8px;flex-wrap:wrap">
      <button class="chip toggle ${p.kids ? 'on' : ''}" id="tnKids">👨‍👩‍👧 Avec les enfants</button>
      <button class="chip toggle ${p.mine && mine.size ? 'on' : ''}" id="tnMine" ${mine.size ? '' : 'disabled'}>📺 Sur mes plateformes</button>
    </div>
    ${mine.size ? '' : '<p class="hint">Choisissez vos plateformes dans <a href="#/reglages">Réglages</a> pour filtrer.</p>'}
    <div id="tnList" class="mt"><div class="spinner"></div></div>
    <button class="btn block mt" id="tnMore">🎲 Trois autres idées</button>`;
  $$('#tnDur button').forEach((b) => b.classList.toggle('on', b.dataset.v === (p.dur || '')));
  $('#tnDur').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.dur = b.dataset.v; savePrefs(); renderTonight(host); } };
  $('#tnKids').onclick = () => { p.kids = !p.kids; savePrefs(); renderTonight(host); };
  $('#tnMine').onclick = () => { p.mine = !p.mine; savePrefs(); renderTonight(host); };
  $('#tnMore').onclick = () => { tonightSeed = Math.random(); renderTonight(host); };

  const kidsTheme = THEMES.find((t) => t.id === 'kids');
  let list = db.all().filter((i) => i.status === 'towatch');
  if (p.dur === 'ep') list = list.filter((i) => i.type === 'tv');
  else if (p.dur) list = list.filter((i) => i.type === 'movie' && (!i.runtime || i.runtime <= Number(p.dur)));
  if (p.kids) list = list.filter((i) => kidsTheme.test(new Set(i.genres || []), i.keywords || []));
  // Affinité avec mes goûts + un peu de hasard (stable tant qu'on ne relance pas)
  const rnd = (i) => { const x = Math.sin((i.tmdbId + 1) * 9301 * tonightSeed) * 10000; return x - Math.floor(x); };
  list.sort((a, b) => (matchOf(b).pct + rnd(b) * 45) - (matchOf(a).pct + rnd(a) * 45));

  const picks = [];
  for (const it of list.slice(0, 30)) {
    if (picks.length >= 3) break;
    const names = await providersOf(it);
    const on = platformMatches(names, mine);
    if (p.mine && mine.size && !on.length) continue;
    picks.push({ it, on, names });
  }
  if (!host.isConnected) return;
  setNav(picks.map((x) => x.it));
  const box = $('#tnList');
  if (!picks.length) {
    box.innerHTML = emptyHTML('🌙', 'Rien ne correspond', 'Essayez une autre durée, retirez un filtre, ou ajoutez des titres à votre liste « À voir ».');
    return;
  }
  box.innerHTML = picks.map(({ it, on, names }) => `
    <a class="tonight" href="#/fiche/${it.type}/${it.tmdbId}">
      ${posterHTML(it.poster, it.title, 'w342')}
      <div>
        <b>${esc(it.title)}</b>
        <span>${esc([it.year, it.type === 'tv' ? (it.episodeRuntime ? `épisodes de ${it.episodeRuntime} min` : 'Série') : runtime(it.runtime), (it.genres || []).slice(0, 2).join(', ')].filter(Boolean).join(' · '))}</span>
        ${it.tmdbRating ? `<span class="tm">TMDB ${String(it.tmdbRating).replace('.', ',')}</span>` : ''}
        <span class="tm">${matchOf(it).pct} % pour vous</span>
        <div class="where">${on.length ? `✅ Sur ${esc(on.join(', '))}` : names.length ? `Sur ${esc(names.slice(0, 2).join(', '))}` : 'Pas en streaming inclus'}</div>
      </div>
    </a>`).join('');
}

function platformsPanelHTML() {
  const mine = myPlatforms();
  return `<div class="panel">
      <h3>Mes plateformes</h3>
      <p>Cochez vos abonnements : « Ce soir » et « Pour moi » pourront ne proposer que ce que vous pouvez regarder.</p>
      <div class="opts pills" id="platOpts">${PLATFORMS.map(([id, label]) => `<button data-v="${id}" class="${mine.has(id) ? 'on' : ''}">${label}</button>`).join('')}</div>
    </div>`;
}
function bindPlatformsPanel() {
  $('#platOpts').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const on = !myPlatforms().has(b.dataset.v);
    cfg.set('plat:' + b.dataset.v, on ? 1 : 0);
    b.classList.toggle('on', on);
  };
}


// ======================================================================
// Ajout rapide : tous les films d'un réalisateur, d'une saga ou de Marvel
// ======================================================================
const LOT_PRESETS = {
  nolan: { person: 525, label: 'Films de Christopher Nolan' },
  marvel: { company: 420, label: 'Univers Marvel (films Marvel Studios)' },
};

async function loadLot(params) {
  const preset = LOT_PRESETS[params.get('preset')] || {};
  const personId = Number(params.get('person') || preset.person || 0);
  const collection = Number(params.get('collection') || 0);
  const company = Number(params.get('company') || preset.company || 0);
  if (personId) {
    const p = await person(personId);
    const g = p.groups.find((x) => x.key === 'directing') || p.groups.find((x) => x.key === p.groups[0]?.key);
    return { title: preset.label || `Films de ${p.name}`, items: (g?.items || []).filter((w) => w.type === 'movie') };
  }
  if (collection) {
    const c = await tmdb(`/collection/${collection}`);
    return { title: `Saga : ${c.name}`, items: (c.parts || []).map((r) => fromList(r, 'movie')) };
  }
  if (company) {
    const list = await tmdbList('/discover/movie', { with_companies: String(company), sort_by: 'primary_release_date.asc' }, 'movie', 3);
    return { title: preset.label || params.get('name') || 'Films', items: list };
  }
  return null;
}

async function renderLot(params, host = view) {
  if (host === view) $('#pageTitle').textContent = 'Ajout rapide';
  if (![...params.keys()].length) {
    host.innerHTML = `
      <p class="hint" style="margin-top:0">Ajoutez d’un coup tous les films d’un réalisateur ou d’une saga, dans « À voir » ou « Vu ». Vous cochez ce que vous voulez avant l’ajout.</p>
      <div class="lot-presets">
        <a class="tonight-btn" href="#/lot?preset=nolan">🎬 Tous les films de Christopher Nolan</a>
        <a class="tonight-btn" href="#/lot?preset=marvel">🦸 Tous les films Marvel (MCU)</a>
      </div>
      <p class="hint">Autres idées : sur la fiche d’un film, le bouton « Toute la saga » ; sur la page d’un réalisateur, « Ajouter ses films ».</p>`;
    return;
  }
  host.innerHTML = '<div class="spinner"></div>';
  let lot;
  try { lot = await loadLot(params); }
  catch (e) { host.innerHTML = `<div class="error">Liste indisponible : ${esc(e.message)}</div>`; return; }
  if (!host.isConnected) return;
  if (!lot?.items.length) { host.innerHTML = emptyHTML('🎞️', 'Aucun film trouvé', ''); return; }
  const items = lot.items.slice().sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
  setNav(items);
  const t = today();
  const lp = listPrefs('lot');
  lp.status = lp.status === 'seen' ? 'seen' : 'towatch';
  host.innerHTML = `
    <h2 class="lot-title">${esc(lot.title)}</h2>
    <div class="row lot-dest"><span class="muted">Ajouter dans</span>
      <div class="seg" id="lotDest"><button data-v="towatch">À voir</button><button data-v="seen">✓ Déjà vu</button></div></div>
    <div class="row" style="justify-content:space-between;margin:4px 0 10px">
      <span class="muted" id="lotCount"></span>
      <span><button class="textbtn" id="lotAll">Tout cocher</button> · <button class="textbtn" id="lotNone">Aucun</button></span>
    </div>
    <div class="lot-rows">${items.map((w, k) => {
      const inBase = db.get(db.keyOf(w.type, w.tmdbId));
      const tw = inBase?.status === 'towatch';
      return `<label class="lot-row ${inBase ? 'done' : ''}${tw ? ' tw' : ''}">
        <input type="checkbox" data-k="${k}" ${tw ? 'data-tw="1"' : ''} ${inBase ? 'disabled' : 'checked'}>
        ${posterHTML(w.poster, w.title, 'w92')}
        <div><b>${esc(w.title)}</b><span>${esc(w.year || 'Date inconnue')}${w.date > t ? ' · à venir' : ''}${w.role ? ` · ${esc(w.role)}` : ''}</span></div>
        ${inBase ? `<em>${inBase.status === 'seen' ? '✓ Vu' : 'À voir'}</em>` : `<a class="lot-open" href="#/fiche/${w.type}/${w.tmdbId}" aria-label="Voir la fiche">›</a>`}
      </label>`;
    }).join('')}</div>
    <div class="lot-bar"><button class="btn block" id="lotAdd"></button></div>`;
  // Les films déjà « À voir » peuvent être cochés pour passer en « Vu » (décochés par défaut).
  const boxes = $$('.lot-rows input').filter((b) => !b.disabled || b.dataset.tw);
  const usable = () => boxes.filter((b) => !b.disabled);
  const count = () => {
    boxes.filter((b) => b.dataset.tw).forEach((b) => {
      const on = lp.status === 'seen';
      if (!on) b.checked = false;
      b.disabled = !on;
      b.closest('.lot-row').classList.toggle('done', !on);
    });
    const n = usable().filter((b) => b.checked).length;
    $$('#lotDest button').forEach((b) => b.classList.toggle('on', b.dataset.v === lp.status));
    $('#lotAdd').textContent = n ? `Ajouter ${n} film${n > 1 ? 's' : ''} à « ${lp.status === 'seen' ? 'Vu' : 'À voir'} »` : 'Cochez des films';
    $('#lotAdd').disabled = !n;
    const have = items.length - usable().length;
    $('#lotCount').textContent = `${items.length} films${have ? ` · ${have} déjà dans ma base` : ''}${lp.status === 'seen' && boxes.some((b) => b.dataset.tw) ? ' · cochez un film « À voir » pour le passer en « Vu »' : ''}`;
  };
  boxes.forEach((b) => b.addEventListener('change', count));
  $('#lotDest').onclick = (e) => { const b = e.target.closest('button'); if (b) { lp.status = b.dataset.v; savePrefs(); count(); } };
  $('#lotAll').onclick = () => { usable().forEach((b) => (b.checked = true)); count(); };
  $('#lotNone').onclick = () => { usable().forEach((b) => (b.checked = false)); count(); };
  count();
  $('#lotAdd').onclick = async (e) => {
    const btn = e.currentTarget;
    const chosen = usable().filter((b) => b.checked).map((b) => items[Number(b.dataset.k)]);
    btn.disabled = true;
    const dest = lp.status;
    let done = 0, failed = 0;
    await pool(chosen, 3, async (w) => {
      try { await addTitle(w.type, w.tmdbId, { status: dest }); } catch { failed++; }
      done++; btn.textContent = `Ajout… ${done} / ${chosen.length}`;
    });
    toast(`${chosen.length - failed} film${chosen.length - failed > 1 ? 's' : ''} ${dest === 'seen' ? 'mis' : 'ajouté'}${chosen.length - failed > 1 ? 's' : ''} dans « ${dest === 'seen' ? 'Vu' : 'À voir'} »${dest === 'seen' ? ' · notez-les depuis leur fiche' : ''}${failed ? ` (${failed} échec${failed > 1 ? 's' : ''})` : ''}`);
    if (host.isConnected) renderLot(params, host);
  };
}

// ======================================================================
// Notifications : nouvel épisode d'une série suivie
// ======================================================================
const b64ToBytes = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };

async function pushState() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return { supported: false };
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  return { supported: true, reg, sub, permission: Notification.permission };
}

async function paintNotifPanel() {
  const box = $('#notifBox');
  if (!box) return;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  let st;
  try { st = await pushState(); } catch { st = { supported: false }; }
  if (!st.supported) {
    box.innerHTML = `<p style="margin:0">${isIOS && !standalone ? 'Sur iPhone et iPad, les notifications ne marchent que dans l’appli installée sur l’écran d’accueil : ouvrez MyMovies depuis son icône, puis revenez ici.' : 'Cet appareil ou ce navigateur ne gère pas les notifications.'}</p>`;
    return;
  }
  if (!sync.key) { box.innerHTML = '<p style="margin:0">Activez d’abord la synchronisation ci-dessus : c’est elle qui permet de savoir quelles séries vous suivez.</p>'; return; }
  if (st.permission === 'denied') { box.innerHTML = '<p style="margin:0">Les notifications sont bloquées pour MyMovies. Autorisez-les dans les réglages du téléphone (Notifications › MyMovies), puis revenez ici.</p>'; return; }
  box.innerHTML = st.sub
    ? `<p style="margin:0 0 10px">✅ Activées sur cet appareil. Chaque matin vers 7 h, vous êtes prévenu si une de vos séries a un nouvel épisode le jour même.</p>
       <div class="actions"><button class="btn ghost" id="notifTest">Envoyer un test</button><button class="btn ghost" id="notifOff">Désactiver</button></div>`
    : `<p style="margin:0 0 10px">Recevez une notification le matin quand une série de votre base a un nouvel épisode ce jour-là.</p>
       <button class="btn block" id="notifOn">Activer les notifications</button>`;
  const api = (body) => fetch('/api/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Erreur ${r.status}`); return j; });
  $('#notifOn') && ($('#notifOn').onclick = async (e) => {
    e.currentTarget.disabled = true;
    try {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('Autorisation refusée');
      const info = await fetch('/api/push').then((r) => r.json());
      if (!info.enabled) throw new Error('Base de synchro absente');
      const sub = await st.reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(info.publicKey) });
      await api({ op: 'subscribe', key: sync.key, subscription: sub.toJSON() });
      toast('Notifications activées');
    } catch (err) { toast('Échec : ' + err.message); }
    paintNotifPanel();
  });
  $('#notifTest') && ($('#notifTest').onclick = async () => {
    try { await api({ op: 'test', endpoint: st.sub.endpoint }); toast('Notification de test envoyée'); }
    catch (err) { toast('Échec : ' + err.message); }
  });
  $('#notifOff') && ($('#notifOff').onclick = async () => {
    try { await api({ op: 'unsubscribe', endpoint: st.sub.endpoint }); } catch {}
    await st.sub.unsubscribe().catch(() => {});
    toast('Notifications désactivées');
    paintNotifPanel();
  });
}


// ======================================================================
// Onglet « Bonus » : Sagas, Ajout rapide, Ce soir
// ======================================================================
const BONUS_TABS = [['sagas', '🎞️ Sagas'], ['devine', '🍿 Devine'], ['top', '🏆 Top'], ['quiz', '❓ Quiz'], ['lot', '➕ Ajout'], ['soir', '🌙 Soir']];

function renderBonus(params) {
  const p = listPrefs('bonus');
  const s = params.get('s');
  const tabs = shownOf(BONUS_TABS, 'bonusOff');
  if (s && tabs.some(([v]) => v === s)) p.tab = s;
  if (!tabs.some(([v]) => v === p.tab)) p.tab = tabs[0][0];
  view.innerHTML = `
    <div class="seg big" id="bonusTabs" style="margin-bottom:14px">${tabs.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div>
    <div id="bonusBody"></div>`;
  $$('#bonusTabs button').forEach((b) => b.classList.toggle('on', b.dataset.v === p.tab));
  const go = (v) => { p.tab = v; savePrefs(); renderBonus(new URLSearchParams()); };
  $('#bonusTabs').onclick = (e) => { const b = e.target.closest('button'); if (b) go(b.dataset.v); };
  swipeTabs(tabs.map(([v]) => v), () => p.tab, go);
  const body = $('#bonusBody');
  if (p.tab === 'lot') return renderLot(new URLSearchParams(), body);
  if (p.tab === 'soir') return renderTonight(body);
  if (p.tab === 'top') return renderTop(body);
  if (p.tab === 'devine') return game.renderLobby(body);
  if (p.tab === 'quiz') return renderQuiz(body);
  return renderSagas(body);
}

// Ordre chronologique de l'histoire (univers Marvel au cinéma), identifiants TMDB.
// Un film absent de cette liste (nouvelle sortie) se range à la fin, par date.
const MCU_CHRONO = [1771, 299537, 1726, 10138, 1724, 10195, 24428, 76338, 68721, 100402, 118340, 283995, 99861, 102899,
  271110, 497698, 284054, 315635, 284052, 284053, 363088, 299536, 299534, 429617, 566525, 524434, 634649, 453395,
  616037, 505642, 640146, 447365, 609681, 533535, 822119, 986056, 617126];

let sagaBusy = false;
const sagaTried = new Set();
async function ensureCollections(done) {
  if (sagaBusy || !navigator.onLine) return;
  const missing = db.all().filter((i) => i.type === 'movie' && i.collection === undefined && !sagaTried.has(i.id));
  missing.forEach((i) => sagaTried.add(i.id));
  if (!missing.length) return;
  sagaBusy = true;
  try { await pool(missing, 3, refreshItem); } finally { sagaBusy = false; }
  done?.();
}

// « The Punisher - Saga » → « The Punisher » (pour retrouver les séries du même univers)
const sagaBase = (name) => name.replace(/\s*[-–:]\s*(la\s+)?(saga|collection|trilogie)\s*$/i, '').replace(/^(la\s+)?(saga|collection|trilogie)\s+/i, '').replace(/\s*(collection|saga)$/i, '').trim();

async function loadSagas() {
  const sagas = [];
  // Marvel : films Marvel Studios (sans les courts-métrages), même si aucun n'est encore dans la base
  try {
    const [list, shows] = await Promise.all([
      tmdbList('/discover/movie', { with_companies: '420', sort_by: 'primary_release_date.asc' }, 'movie', 3),
      tmdbList('/discover/tv', { with_companies: '420', sort_by: 'first_air_date.asc' }, 'tv', 2).catch(() => []),
    ]);
    const items = list.filter((w) => MCU_CHRONO.includes(w.tmdbId) || (w.date || '') > '2025-06-01')
      .concat(shows.filter((w) => !/marvel studios|lego/i.test(w.title) && !(w.genreIds || []).includes(16)));
    if (items.length) sagas.push({ id: 'mcu', name: 'Univers Marvel', items, chrono: true, lot: '#/lot?preset=marvel' });
  } catch {}
  // Sagas (collections TMDB) des films de ma base
  const ids = new Map();
  for (const i of db.all()) if (i.collection?.id) ids.set(i.collection.id, i.collection.name);
  const cols = await pool([...ids.keys()], 3, (id) => tmdb(`/collection/${id}`));
  const bases = cols.map((c) => sagaBase(c?.name || ''));
  const series = await pool(bases, 3, (b) => (b.length >= 4 ? tmdb('/search/tv', { query: b }) : null));
  cols.forEach((c, k) => {
    if (!c?.parts?.length) return;
    const items = c.parts.map((r) => fromList(r, 'movie')).filter((w) => w.title);
    const b = norm(bases[k]);
    const tvs = (series[k]?.results || [])
      .filter((r) => (r.vote_count || 0) >= 30 && b && norm(r.name || '').includes(b) && !(r.genre_ids || []).some((g) => g === 10767 || g === 10763 || g === 16))
      .sort((x, y) => (y.vote_count || 0) - (x.vote_count || 0)).slice(0, 6).map((r) => fromList(r, 'tv'));
    if (items.length + tvs.length > 1) sagas.push({ id: String([...ids.keys()][k]), name: c.name || [...ids.values()][k], items: items.concat(tvs), lot: `#/lot?collection=${[...ids.keys()][k]}` });
  });
  return sagas;
}

async function renderSagas(host) {
  const p = listPrefs('sagas');
  // Ré-affichage (infos complétées, ordre changé) : on garde l'ancien contenu et la position de chaque rangée.
  const keep = {};
  $$('.saga[data-theme] .hscroll', host).forEach((el) => { keep[el.closest('[data-theme]').dataset.theme] = el.scrollLeft; });
  if (!$('.saga', host)) host.innerHTML = '<p class="hint" style="margin-top:0">Les sagas de votre base, avec votre progression et le prochain film à voir.</p><div id="sagaList"><div class="spinner"></div></div>';
  let sagas;
  try { sagas = await loadSagas(); }
  catch (e) { host.innerHTML = `<div class="error">Sagas indisponibles : ${esc(e.message)}</div>`; return; }
  if (!host.isConnected) return;
  const box = $('#sagaList', host);
  if (!sagas.length) { box.innerHTML = emptyHTML('🎞️', 'Pas encore de saga', 'Ajoutez un film qui fait partie d’une saga (Star Wars, Harry Potter, Batman…) : elle apparaîtra ici.'); }
  else {
    const t = today();
    const stat = (s) => {
      const st = s.items.map((w) => db.get(db.keyOf(w.type, w.tmdbId))?.status || '');
      return { seen: st.filter((x) => x === 'seen').length, towatch: st.filter((x) => x === 'towatch').length };
    };
    // Sagas commencées d'abord, puis Marvel, puis les autres
    sagas.sort((a, b) => (stat(b).seen > 0) - (stat(a).seen > 0) || (b.id === 'mcu') - (a.id === 'mcu'));
    box.innerHTML = themeToolsHTML() + sagas.map((s) => {
      const chrono = s.chrono && p.order === 'chrono';
      const byDate = (a, b) => (a.date || '9999').localeCompare(b.date || '9999');
      let items = s.items.slice().sort(byDate);
      if (chrono) {
        const films = items.filter((w) => w.type === 'movie');
        const rank = new Map();
        films.forEach((w) => rank.set(w, MCU_CHRONO.includes(w.tmdbId) ? MCU_CHRONO.indexOf(w.tmdbId) : 1000 + films.indexOf(w)));
        items.filter((w) => w.type === 'tv').forEach((w) => {
          const before = films.filter((f) => (f.date || '') <= (w.date || ''));
          rank.set(w, before.length ? Math.max(...before.map((f) => rank.get(f))) + 0.5 : -1);
        });
        items = items.sort((a, b) => rank.get(a) - rank.get(b) || byDate(a, b));
      }
      const { seen, towatch } = stat(s);
      const released = items.filter((w) => w.date && w.date <= t).length;
      const next = items.find((w) => w.date && w.date <= t && db.get(db.keyOf(w.type, w.tmdbId))?.status !== 'seen');
      const missing = items.filter((w) => w.type === 'movie' && !db.has(db.keyOf(w.type, w.tmdbId))).length;
      const pct = released ? Math.round((seen / released) * 100) : 0;
      const card = (w, k) => remoteCardHTML(w, `<div class="why">${k + 1}. ${w.date > t ? `Sortie ${fmtDate(w.date, { day: 'numeric', month: 'short', year: 'numeric' })}` : esc(w.year || '')}</div>`)
        .replace('class="card"', `class="card${next && w.tmdbId === next.tmdbId ? ' next-up' : ''}"`);
      return `<details class="theme saga" data-theme="saga-${s.id}" ${themeClosed.has('saga-' + s.id) ? '' : 'open'}>
        <summary class="sect theme-h">${esc(s.name)} <span>${seen} / ${released} vus</span></summary>
        <div class="saga-bar"><i style="width:${pct}%"></i></div>
        <div class="saga-info">
          ${next ? `<a class="chip" href="#/fiche/${next.type}/${next.tmdbId}">▶ Prochain : ${esc(next.title)}</a>` : seen ? '<span class="chip">🏆 Saga terminée</span>' : ''}
          ${s.chrono ? `<span class="seg small saga-order"><button data-order="release" class="${chrono ? '' : 'on'}">Sortie</button><button data-order="chrono" class="${chrono ? 'on' : ''}">Chronologique</button></span>` : ''}
          ${towatch ? `<span class="muted">${towatch} à voir</span>` : ''}
          ${missing ? `<a class="textbtn" href="${s.lot}">+ ${missing} film${missing > 1 ? 's' : ''} à ajouter</a>` : ''}
        </div>
        <div class="hscroll">${items.map(card).join('')}</div>
      </details>`;
    }).join('') + '<p class="source">Sagas : collections TMDB, plus les séries du même nom. En ordre chronologique, chaque série Marvel se place après le dernier film sorti avant elle.</p>';
    $$('.saga[data-theme] .hscroll', box).forEach((el) => { const x = keep[el.closest('[data-theme]').dataset.theme]; if (x) el.scrollLeft = x; });
    setNav(sagas.flatMap((s) => s.items));
    box.onclick = (e) => {
      const b = e.target.closest('[data-order]');
      if (!b) return;
      e.preventDefault();
      p.order = b.dataset.order; savePrefs(); renderSagas(host);
    };
  }
  // Les titres ajoutés avant la v1.8 ne savent pas encore à quelle saga ils appartiennent.
  ensureCollections(() => { if (host.isConnected) renderSagas(host); });
}


// ======================================================================
// Clavier (ordinateur) : flèches pour se déplacer, Échap pour revenir
// ======================================================================
function flowCenter(flow) {
  const items = $$('.fl', flow);
  const mid = flow.scrollLeft + flow.clientWidth / 2;
  let best = 0, bestD = Infinity;
  items.forEach((el, k) => { const d = Math.abs(el.offsetLeft + el.offsetWidth / 2 - mid); if (d < bestD) { bestD = d; best = k; } });
  return { items, k: best };
}
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  const t = e.target;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable;
  if (e.key === 'Escape') {
    if (!sheet.hidden) return; // la feuille « + » se ferme déjà
    if (typing) { t.blur(); return; }
    const lib = $('#lib.aside-open');
    if (lib) { lib.classList.remove('aside-open'); return; }
    if (!(currentRoute in TABS)) $('#backBtn').click();
    return;
  }
  if (typing || !sheet.hidden || t.closest?.('.stars')) return;
  const flow = $('#flow');
  if (flow && (e.key === 'Enter' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !t.closest?.('a.card, a.rowitem')) {
    const { items, k } = flowCenter(flow);
    e.preventDefault();
    if (e.key === 'Enter') { location.hash = items[k].getAttribute('href'); return; }
    items[Math.max(0, Math.min(items.length - 1, k + (e.key === 'ArrowRight' ? 1 : -1)))]?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    return;
  }
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  if (currentRoute === 'fiche') {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const fn = e.key === 'ArrowRight' ? swipe?.left : swipe?.right;
      if (fn) { e.preventDefault(); slideDir = e.key === 'ArrowRight' ? 1 : -1; fn(); }
    }
    return;
  }
  const cards = $$('a.card, a.rowitem, a.ag, a.tonight', view).filter((c) => c.offsetParent !== null);
  if (!cards.length) return;
  const k = cards.indexOf(document.activeElement);
  let target;
  if (k < 0) target = cards[0];
  else if (e.key === 'ArrowRight') target = cards[k + 1];
  else if (e.key === 'ArrowLeft') target = cards[k - 1];
  else {
    // Haut / bas : la carte la plus proche dans la rangée suivante
    const r = cards[k].getBoundingClientRect();
    const down = e.key === 'ArrowDown';
    const rows = cards.map((c) => ({ c, q: c.getBoundingClientRect() }))
      .filter(({ q }) => (down ? q.top > r.top + r.height / 2 : q.top < r.top - r.height / 2));
    if (rows.length) {
      const dy = Math.min(...rows.map(({ q }) => Math.abs(q.top - r.top)));
      target = rows.filter(({ q }) => Math.abs(q.top - r.top) - dy < 12)
        .sort((a, b) => Math.abs(a.q.left - r.left) - Math.abs(b.q.left - r.left))[0]?.c;
    }
  }
  if (target) {
    e.preventDefault();
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }
});

// ======================================================================
// Bonus › Les meilleurs (par genre ou par année)
// ======================================================================
const TOP_GENRES = [
  ['', 'Tous genres', ''], ['28', 'Action', '10759'], ['12', 'Aventure', '10759'], ['16', 'Animation', '16'], ['35', 'Comédie', '35'],
  ['80', 'Policier', '80'], ['99', 'Documentaire', '99'], ['18', 'Drame', '18'], ['10751', 'Familial', '10751'],
  ['14', 'Fantastique', '10765'], ['27', 'Horreur', ''], ['10749', 'Romance', ''], ['878', 'Science-fiction', '10765'],
  ['53', 'Thriller', '9648'], ['10752', 'Guerre', '10768'], ['37', 'Western', '37'],
];

async function renderTop(host) {
  const p = listPrefs('top');
  p.mode ||= 'genre'; p.kind ||= 'movie'; p.genre ??= ''; p.year ||= String(new Date().getFullYear() - 1);
  const thisYear = new Date().getFullYear();
  const years = [];
  for (let y = thisYear; y >= 1950; y--) years.push([String(y), String(y)]);
  const decades = [];
  for (let d = Math.floor(thisYear / 10) * 10; d >= 1930; d -= 10) decades.push([`d${d}`, `Années ${d}`]);
  const genres = TOP_GENRES.filter(([m, , tv]) => p.kind === 'movie' || !m || tv);
  if (!genres.some(([m]) => m === p.genre)) p.genre = '';
  host.innerHTML = `
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:10px">
      <div class="seg" id="topKind"><button data-v="movie">Films</button><button data-v="tv">Séries</button></div>
      <div class="seg" id="topMode"><button data-v="genre">Par genre</button><button data-v="year">Par année</button></div>
    </div>
    ${p.mode === 'genre'
      ? `<div class="chips top-chips" id="topGenres">${genres.map(([m, l]) => `<button class="chip toggle ${m === p.genre ? 'on' : ''}" data-v="${m}">${l}</button>`).join('')}</div>`
      : `<select id="topYear" class="top-year">${[...decades, ...years].map(([v, l]) => `<option value="${v}" ${v === p.year ? 'selected' : ''}>${l}</option>`).join('')}</select>`}
    <p class="hint" id="topHint"></p>
    <div id="topGrid"><div class="spinner"></div></div>`;
  $$('#topKind button').forEach((b) => b.classList.toggle('on', b.dataset.v === p.kind));
  $$('#topMode button').forEach((b) => b.classList.toggle('on', b.dataset.v === p.mode));
  const again = () => { savePrefs(); renderTop(host); };
  $('#topKind').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.kind = b.dataset.v; again(); } };
  $('#topMode').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.mode = b.dataset.v; again(); } };
  if ($('#topGenres')) $('#topGenres').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.genre = b.dataset.v; again(); } };
  if ($('#topYear')) $('#topYear').onchange = (e) => { p.year = e.target.value; again(); };

  const tv = p.kind === 'tv';
  const dateKey = tv ? 'first_air_date' : 'primary_release_date';
  const params = { sort_by: 'vote_average.desc' };
  if (p.mode === 'genre') {
    params['vote_count.gte'] = tv ? '1000' : '3000';
    const g = TOP_GENRES.find(([m]) => m === p.genre);
    if (g && g[0]) params.with_genres = tv ? g[2] : g[0];
  } else {
    const dec = p.year.startsWith('d') ? Number(p.year.slice(1)) : 0;
    const from = dec ? `${dec}-01-01` : `${p.year}-01-01`, to = dec ? `${dec + 9}-12-31` : `${p.year}-12-31`;
    params[`${dateKey}.gte`] = from; params[`${dateKey}.lte`] = to;
    params['vote_count.gte'] = dec ? (tv ? '400' : '1500') : (tv ? '150' : '400');
  }
  if (tv) params.without_genres = '10767,10763'; // talk-shows, infos
  let list;
  try { list = (await tmdbList(`/discover/${p.kind}`, params, p.kind, 2)).slice(0, 30); }
  catch (e) { $('#topGrid').innerHTML = `<div class="error">Classement indisponible : ${esc(e.message)}</div>`; return; }
  if (!host.isConnected) return;
  const seen = list.filter((w) => db.get(db.keyOf(w.type, w.tmdbId))?.status === 'seen').length;
  $('#topHint').textContent = list.length ? `Classement selon les notes TMDB. Vous en avez vu ${seen} sur ${list.length}.` : '';
  setNav(list);
  $('#topGrid').innerHTML = list.length
    ? `<div class="grid">${list.map((w, k) => remoteCardHTML(w, `<div class="why">n° ${k + 1}</div>`)).join('')}</div>`
    : emptyHTML('🏆', 'Pas assez de titres notés', 'Essayez une autre année ou un autre genre.');
}


// ======================================================================
// Souris : faire défiler les rangées en glissant (bouton enfoncé)
// ======================================================================
(() => {
  let drag = null;
  const SCROLLERS = '.hscroll, .flow, .top-chips, .cast';
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = e.target.closest?.(SCROLLERS);
    if (!el || el.scrollWidth <= el.clientWidth) return;
    drag = { el, x: e.clientX, left: el.scrollLeft, moved: false, snap: el.style.scrollSnapType };
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 6) return;
    if (!drag.moved) { drag.moved = true; drag.el.style.scrollSnapType = 'none'; drag.el.classList.add('dragging'); hidePeek(); }
    drag.el.scrollLeft = drag.left - dx;
  });
  const end = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.moved) return;
    d.el.classList.remove('dragging');
    // Le carrousel se recale sur la jaquette la plus proche
    requestAnimationFrame(() => { d.el.style.scrollSnapType = d.snap; });
    // Le clic qui suit un glisser n'ouvre pas la fiche
    const stop = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
    document.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', stop, { capture: true }), 50);
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  document.addEventListener('dragstart', (e) => { if (e.target.closest?.(SCROLLERS + ', .grid')) e.preventDefault(); });
})();

// ======================================================================
// Ordinateur : aperçu au survol d'une jaquette
// ======================================================================
const canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
let peekTimer = 0, peekFor = null;
const peekEl = document.createElement('div');
peekEl.className = 'peek';
peekEl.hidden = true;
document.body.appendChild(peekEl);
function hidePeek() { clearTimeout(peekTimer); peekFor = null; peekEl.hidden = true; }

async function peekData(type, id) {
  const local = db.get(db.keyOf(type, id));
  const base = local || await details(type, id);
  let provs = [];
  try {
    const d = await tmdb(`/${type}/${id}/watch/providers`);
    const fr = d.results?.FR || {};
    provs = [...(fr.flatrate || []), ...(fr.free || [])].slice(0, 5);
  } catch {}
  return { it: base, local, provs };
}

if (canHover) {
  document.addEventListener('mouseover', (e) => {
    const a = e.target.closest?.('a.card, a.fl');
    if (!a || a === peekFor || a.closest('.dragging')) return;
    const m = (a.getAttribute('href') || '').match(/^#\/fiche\/(movie|tv)\/(\d+)/);
    if (!m) return;
    hidePeek();
    peekFor = a;
    peekTimer = setTimeout(async () => {
      let data;
      try { data = await peekData(m[1], Number(m[2])); } catch { return; }
      if (peekFor !== a || !a.isConnected) return;
      const { it, local, provs } = data;
      const meta = [it.year, typeLabel(it.type), it.type === 'tv' ? (it.seasons ? `${it.seasons} saison${it.seasons > 1 ? 's' : ''}` : '') : runtime(it.runtime)].filter(Boolean).join(' · ');
      const who = (it.directors || []).slice(0, 2).map((p) => p.name).join(', ');
      peekEl.innerHTML = `
        <b>${esc(it.title)}</b>
        <span class="pm">${esc(meta)}${who ? ` · ${esc(who)}` : ''}</span>
        ${(it.genres || []).length ? `<span class="pg">${esc(it.genres.slice(0, 3).join(', '))}</span>` : ''}
        <div class="pr">
          ${local?.myRating ? `<span class="mine">★ ${fmtRating(local.myRating)}</span>` : ''}
          ${it.tmdbRating ? `<span>TMDB ${String(it.tmdbRating).replace('.', ',')}</span>` : ''}
          ${local ? `<span>${local.status === 'seen' ? '✓ Vu' : 'À voir'}${local.fav ? ' · ❤️' : ''}</span>` : ''}
        </div>
        <p>${esc((it.overview || 'Pas de résumé.').slice(0, 330))}${(it.overview || '').length > 330 ? '…' : ''}</p>
        ${provs.length ? `<div class="pp">${provs.map((p) => `<img src="${img(p.logo_path, 'w92')}" alt="${esc(p.provider_name)}" title="${esc(p.provider_name)}">`).join('')}</div>` : ''}`;
      peekEl.hidden = false;
      const r = a.getBoundingClientRect(), w = peekEl.offsetWidth, h = peekEl.offsetHeight;
      let x = r.right + 12;
      if (x + w > innerWidth - 8) x = r.left - w - 12;
      if (x < 8) x = Math.max(8, Math.min(innerWidth - w - 8, r.left));
      const y = Math.max(8, Math.min(innerHeight - h - 8, r.top));
      peekEl.style.left = `${x}px`; peekEl.style.top = `${y}px`;
    }, 450);
  });
  document.addEventListener('mouseout', (e) => {
    if (peekFor && !peekFor.contains(e.relatedTarget)) hidePeek();
  });
  window.addEventListener('scroll', hidePeek, { passive: true, capture: true });
  window.addEventListener('hashchange', hidePeek);
}

// ======================================================================
// Bonus › Quiz
// ======================================================================
const FAMOUS_DIRECTORS = ['Steven Spielberg', 'Christopher Nolan', 'Martin Scorsese', 'Quentin Tarantino', 'Ridley Scott', 'James Cameron',
  'Denis Villeneuve', 'David Fincher', 'Luc Besson', 'Stanley Kubrick', 'Peter Jackson', 'Tim Burton', 'Clint Eastwood', 'Wes Anderson'];
const shuffle = (a) => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const pickOthers = (list, good, n = 3) => shuffle([...new Set(list)].filter((x) => x && x !== good)).slice(0, n);

function maskTitle(text, title) {
  let out = text;
  const words = title.split(/[\s:,'’-]+/).filter((w) => w.length > 3);
  for (const w of [title, ...words]) out = out.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '▒▒▒');
  return out;
}

// Fabrique une question sur le film f ; pool = autres films (pour les mauvaises réponses)
function makeQuestion(f, pool) {
  const titles = pool.map((x) => x.title);
  const kinds = [];
  if ((f.directors || []).length && f.type === 'movie') kinds.push('director');
  if (f.year) kinds.push('year');
  if ((f.cast || []).some((c) => c.character && !/himself|herself|lui-même|voice/i.test(c.character))) kinds.push('role');
  if (f.backdrop) kinds.push('image', 'image');
  if ((f.overview || '').length > 80) kinds.push('plot');
  const kind = kinds[Math.floor(Math.random() * kinds.length)];
  const titleQ = (good) => shuffle([good, ...pickOthers(titles, good)]);
  switch (kind) {
    case 'director': {
      const good = f.directors[0].name;
      const others = pickOthers([...pool.flatMap((x) => (x.directors || []).map((d) => d.name)), ...FAMOUS_DIRECTORS], good);
      return { q: `Qui a réalisé « ${f.title} » ?`, choices: shuffle([good, ...others]), good };
    }
    case 'year': {
      const y = Number(f.year);
      const deltas = shuffle([-6, -4, -3, -2, -1, 1, 2, 3, 4, 5]).slice(0, 3);
      const good = String(y);
      return { q: `En quelle année est sorti${f.type === 'tv' ? 'e la série' : ''} « ${f.title} » ?`, choices: shuffle([good, ...deltas.map((d) => String(y + d))]), good };
    }
    case 'role': {
      const c = shuffle(f.cast.filter((x) => x.character && !/himself|herself|lui-même|voice/i.test(x.character)).slice(0, 4))[0];
      return { q: `Dans quel${f.type === 'tv' ? 'le série' : ' film'} retrouve-t-on ${c.name} dans le rôle de « ${c.character} » ?`, choices: titleQ(f.title), good: f.title };
    }
    case 'image':
      return { q: 'De quel titre est tirée cette image ?', image: img(f.backdrop, 'w780'), choices: titleQ(f.title), good: f.title };
    default:
      return { q: 'Quel titre se cache derrière ce résumé ?', text: maskTitle(f.overview.slice(0, 380), f.title), choices: titleQ(f.title), good: f.title };
  }
}

let quiz = null;
async function renderQuiz(host) {
  const p = listPrefs('quiz');
  p.src ||= 'mine';
  const best = JSON.parse(localStorage.getItem('mm-quiz-best') || '{}');
  if (!quiz || quiz.done) {
    const mineCount = db.all().filter((i) => i.status === 'seen').length;
    host.innerHTML = `
      <div class="panel quiz-start">
        <h3>❓ Quiz ciné</h3>
        <p>10 questions : réalisateur, année de sortie, rôle d’un acteur, image à reconnaître, résumé mystère.</p>
        <div class="seg big" id="quizSrc"><button data-v="mine">Mes films vus (${mineCount})</button><button data-v="classics">Grands classiques</button></div>
        ${quiz?.done ? `<p class="quiz-score">Score : <b>${quiz.score} / ${quiz.qs.length}</b> ${quiz.score >= 8 ? '🏆' : quiz.score >= 5 ? '👏' : '🎬'}</p>` : ''}
        <p class="hint">Meilleur score : mes films ${best.mine ?? '–'} / 10 · classiques ${best.classics ?? '–'} / 10</p>
        <button class="btn block" id="quizGo">${quiz?.done ? 'Rejouer' : 'Commencer'}</button>
      </div>`;
    $$('#quizSrc button').forEach((b) => b.classList.toggle('on', b.dataset.v === p.src));
    $('#quizSrc').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.src = b.dataset.v; savePrefs(); $$('#quizSrc button').forEach((x) => x.classList.toggle('on', x === b)); } };
    $('#quizGo').onclick = async (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.innerHTML = '<span class="spinner inline"></span> Préparation…';
      try { quiz = await buildQuiz(p.src); }
      catch (err) { toast(err.message); quiz = null; }
      if (host.isConnected) renderQuiz(host);
    };
    return;
  }
  const k = quiz.i, q = quiz.qs[k];
  host.innerHTML = `
    <div class="quiz">
      <div class="quiz-top"><span>Question ${k + 1} / ${quiz.qs.length}</span><span>Score : ${quiz.score}</span></div>
      <div class="saga-bar"><i style="width:${(k / quiz.qs.length) * 100}%"></i></div>
      <h3>${esc(q.q)}</h3>
      ${q.image ? `<img class="quiz-img" src="${q.image}" alt="">` : ''}
      ${q.text ? `<p class="quiz-text">« ${esc(q.text)} »</p>` : ''}
      <div class="quiz-choices">${q.choices.map((c) => `<button class="btn ghost" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>
      <div id="quizNext"></div>
    </div>`;
  $('.quiz-choices').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b || quiz.answered === k) return;
    quiz.answered = k;
    const ok = b.dataset.c === q.good;
    if (ok) quiz.score++;
    navigator.vibrate?.(ok ? 15 : [30, 40, 30]);
    $$('.quiz-choices button').forEach((x) => { x.disabled = true; if (x.dataset.c === q.good) x.classList.add('good'); else if (x === b) x.classList.add('bad'); });
    const last = k === quiz.qs.length - 1;
    $('#quizNext').innerHTML = `<p class="quiz-fb">${ok ? '✅ Bonne réponse !' : `❌ C’était « ${esc(q.good)} ».`}
      <a href="#/fiche/${q.f.type}/${q.f.tmdbId}">Voir la fiche</a></p>
      <button class="btn block" id="quizNextBtn">${last ? 'Voir mon score' : 'Question suivante →'}</button>`;
    $('#quizNextBtn').onclick = () => {
      if (last) {
        quiz.done = true;
        if (quiz.score > (best[quiz.src] ?? -1)) { best[quiz.src] = quiz.score; localStorage.setItem('mm-quiz-best', JSON.stringify(best)); }
      } else quiz.i++;
      renderQuiz(host);
    };
  };
}

async function buildQuiz(src) {
  let pool;
  if (src === 'mine') {
    pool = db.all().filter((i) => i.status === 'seen' && i.title);
    if (pool.length < 4) throw new Error('Il faut au moins 4 titres vus : essayez « Grands classiques ».');
  } else {
    const list = await tmdbList('/discover/movie', { sort_by: 'vote_count.desc', 'vote_count.gte': '8000' }, 'movie', 3);
    const chosen = shuffle(list).slice(0, 14);
    pool = (await pool_(chosen)).filter(Boolean);
    if (pool.length < 4) throw new Error('Classiques indisponibles pour le moment.');
  }
  const films = shuffle(pool);
  const qs = Array.from({ length: 10 }, (_, i) => films[i % films.length]).map((f) => ({ ...makeQuestion(f, pool), f }));
  return { src, qs, i: 0, score: 0, answered: -1, done: false };
}
const pool_ = (list) => pool(list, 4, (w) => details(w.type, w.tmdbId));

let refreshing = false;
async function backgroundRefresh(list) {
  if (refreshing || !navigator.onLine) return;
  const stale = list.filter(isStale);
  if (!stale.length) return;
  refreshing = true;
  try { await pool(stale, 3, refreshItem); } finally { refreshing = false; }
}

// Définition des affiches selon la taille choisie
const cardSize = () => ({ l: 'w500', xl: 'w780' }[cfg.get('posters')] || 'w342');

function emptyHTML(icon, title, text) {
  return `<div class="empty"><div class="big">${icon}</div><h2>${title}</h2><p>${text}</p></div>`;
}

function cardHTML(i, opts) {
  const sub = [i.year, i.type === 'movie' && i.runtime ? runtime(i.runtime) : typeLabel(i.type)].filter(Boolean).join(' · ');
  let badge = '';
  if (i.myRating) badge = `<span class="badge">★ ${fmtRating(i.myRating)}</span>`;
  else if (i.tmdbRating) badge = `<span class="badge tmdb">${i.tmdbRating.toFixed(1)}</span>`;
  if (i.fav || i.reco) badge += `<span class="badge left flag">${i.fav ? '❤️' : ''}${i.reco ? '👍' : ''}</span>`;
  let next = '';
  if (i.type === 'tv' && i.nextEpisode?.date && daysUntil(i.nextEpisode.date) >= 0 && daysUntil(i.nextEpisode.date) <= 60) {
    next = `<span class="badge next">S${i.nextEpisode.season}E${i.nextEpisode.episode} · ${fmtDate(i.nextEpisode.date, { day: 'numeric', month: 'short' })}</span>`;
  }
  return `<a class="card" href="#/fiche/${i.type}/${i.tmdbId}">
    <div class="poster">${i.poster ? `<img src="${img(i.poster, cardSize())}" alt="" loading="lazy" decoding="async">` : `<div class="ph">${esc(i.title)}</div>`}${badge}${next || (opts?.match ? `<span class="badge match">${matchOf(i).pct} %</span>` : '')}</div>
    <div class="t">${esc(i.title)}</div><div class="s">${esc(sub)}</div></a>`;
}

// Carte pour un titre venant de TMDB (pas forcément dans la base)
function remoteCardHTML(r, extra = '') {
  const inBase = db.get(db.keyOf(r.type, r.tmdbId));
  const sub = [r.year, typeLabel(r.type)].filter(Boolean).join(' · ');
  const badge = inBase ? `<span class="badge left">${inBase.status === 'seen' ? '✓ Vu' : 'À voir'}</span>` : '';
  const rating = r.rating ? `<span class="badge tmdb">${Number(r.rating).toFixed(1)}</span>` : '';
  return `<a class="card" href="#/fiche/${r.type}/${r.tmdbId}">
    <div class="poster">${r.poster ? `<img src="${img(r.poster, cardSize())}" alt="" loading="lazy" decoding="async">` : `<div class="ph">${esc(r.title)}</div>`}${badge}${rating}</div>
    <div class="t">${esc(r.title)}</div><div class="s">${esc(sub)}</div>${extra}</a>`;
}

// ======================================================================
// Feuille « + » : rechercher et ajouter
// ======================================================================
const sheet = $('#sheet'), backdrop = $('#sheetBackdrop');
const addState = { type: 'movie', query: '', results: [] };

function openSheet() {
  sheet.hidden = false;
  backdrop.hidden = false;
  document.body.classList.add('sheet-open');
  renderSearchStep();
}
function closeSheet() {
  sheet.hidden = true;
  backdrop.hidden = true;
  document.body.classList.remove('sheet-open');
  sheet.innerHTML = '';
}
$('#addBtn').addEventListener('click', openSheet);
backdrop.addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });

function renderSearchStep() {
  sheet.innerHTML = `
    <div class="grab"></div>
    <header><h2>Ajouter</h2><button class="textbtn" id="sheetClose">Fermer</button></header>
    <div class="seg big" id="addType">
      <button data-v="movie">🎬 Film</button><button data-v="tv">📺 Série</button>
    </div>
    <div class="searchbox mt">
      ${ICON.search}
      <input type="search" id="addQ" placeholder="Titre du film" autocomplete="off" autocorrect="off" enterkeyhint="search" value="${esc(addState.query)}">
    </div>
    <div class="body"><ul class="results" id="addResults"></ul>
      <p class="hint" style="text-align:center;margin-top:18px">Plusieurs titres d’un coup ? <a href="#/import" id="toImport" style="color:var(--accent)">Import en lot</a></p></div>`;
  $('#sheetClose').onclick = closeSheet;
  $('#toImport').onclick = closeSheet;
  const input = $('#addQ');
  const segBtns = $$('#addType button');
  const paintSeg = () => {
    segBtns.forEach((b) => b.classList.toggle('on', b.dataset.v === addState.type));
    input.placeholder = addState.type === 'movie' ? 'Titre du film' : 'Titre de la série';
  };
  segBtns.forEach((b) => b.onclick = () => { addState.type = b.dataset.v; paintSeg(); doSearch(); input.focus(); });
  paintSeg();

  let seq = 0;
  const doSearch = async () => {
    const q = input.value.trim();
    addState.query = input.value;
    const box = $('#addResults');
    if (q.length < 2) { box.innerHTML = '<li class="hint" style="border:0">Tapez au moins 2 lettres.</li>'; return; }
    const my = ++seq;
    box.innerHTML = '<div class="spinner"></div>';
    try {
      const res = await search(addState.type, q);
      if (my !== seq) return;
      addState.results = res;
      if (!res.length) { box.innerHTML = '<li class="hint" style="border:0">Aucun résultat. Vérifiez l’orthographe ou changez Film / Série.</li>'; return; }
      box.innerHTML = res.slice(0, 20).map((r, k) => {
        const inBase = db.get(db.keyOf(r.type, r.tmdbId));
        const lab = inBase ? `<span class="in">Déjà dans « ${inBase.status === 'seen' ? 'Vu' : 'À voir'} »</span>` : '';
        const acts = !inBase ? '' : `<div class="pick-acts">${inBase.status === 'seen'
          ? `<button class="chip sbtn" data-act="rate" data-k="${k}">★ ${inBase.myRating ? 'Changer ma note' : 'Noter'}</button>`
          : `<button class="chip sbtn" data-act="seen" data-k="${k}">✓ Je l’ai vu</button>`}
          <a class="chip sbtn" href="#/fiche/${r.type}/${r.tmdbId}" data-act="open">Revoir la fiche ›</a></div>`;
        return `<li><button class="pick" data-k="${k}">
          <div class="thumb">${r.poster ? `<img src="${img(r.poster, 'w92')}" alt="" loading="lazy">` : ''}</div>
          <div class="info"><b>${esc(r.title)}</b><span>${esc([r.year, r.originalTitle !== r.title ? r.originalTitle : ''].filter(Boolean).join(' · '))}</span>${lab}<span>${esc(r.overview || '')}</span></div>
        </button>${acts}</li>`;
      }).join('');
    } catch (e) {
      if (my === seq) box.innerHTML = `<div class="error">Recherche impossible : ${esc(e.message)}</div>`;
    }
  };
  input.addEventListener('input', debounce(doSearch, 350));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); doSearch(); } });
  $('#addResults').addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]');
    if (a) {
      if (a.dataset.act === 'open') { e.preventDefault(); const h = a.getAttribute('href'); closeSheet(); location.hash = h.slice(1); return; }
      renderConfirmStep(addState.results[Number(a.dataset.k)], 'seen');
      return;
    }
    const b = e.target.closest('button.pick');
    if (b) renderConfirmStep(addState.results[Number(b.dataset.k)]);
  });
  if (addState.query) doSearch();
  setTimeout(() => input.focus(), 250);
}

function renderConfirmStep(r, forceStatus) {
  const existing = db.get(db.keyOf(r.type, r.tmdbId));
  let status = forceStatus || existing?.status || (currentRoute === 'a-voir' ? 'towatch' : 'seen');
  let rating = existing?.myRating || 0;
  sheet.innerHTML = `
    <div class="grab"></div>
    <header><button class="textbtn" id="backSearch" style="margin-left:-8px">‹ Retour</button><button class="textbtn" id="sheetClose">Fermer</button></header>
    <div class="body">
      <div class="pickcard">
        ${posterHTML(r.poster, r.title)}
        <div><h3>${esc(r.title)}</h3><p>${esc([typeLabel(r.type), r.year].filter(Boolean).join(' · '))}</p>
        ${r.rating ? `<p class="mt">TMDB ★ ${Number(r.rating).toFixed(1)}</p>` : ''}</div>
      </div>
      <div class="field"><label>Liste</label>
        <div class="seg big" id="stSeg"><button data-v="seen">✓ Déjà vu</button><button data-v="towatch">À voir</button></div>
      </div>
      <div id="opinion">
        <div class="field"><label>Ma note <span class="muted" style="text-transform:none;letter-spacing:0">(facultatif)</span></label>${starsHTML(rating)}</div>
        <div class="field"><label>Mon avis <span class="muted" style="text-transform:none;letter-spacing:0">(facultatif, modifiable plus tard)</span></label>
          <textarea id="review" placeholder="Ce que j’en ai pensé…">${esc(existing?.myReview || '')}</textarea></div>
      </div>
      <button class="btn block" id="confirmAdd">${existing ? 'Mettre à jour' : 'Ajouter'}</button>
    </div>`;
  $('#sheetClose').onclick = closeSheet;
  $('#backSearch').onclick = renderSearchStep;
  const segBtns = $$('#stSeg button');
  const paint = () => {
    segBtns.forEach((b) => b.classList.toggle('on', b.dataset.v === status));
    $('#opinion').hidden = status !== 'seen';
  };
  segBtns.forEach((b) => b.onclick = () => { status = b.dataset.v; paint(); });
  bindStars(sheet, (v) => { rating = v; });
  paint();

  $('#confirmAdd').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner inline"></span> Récupération des infos…';
    try {
      const review = status === 'seen' ? $('#review').value.trim() : '';
      await addTitle(r.type, r.tmdbId, { status, myRating: status === 'seen' ? rating : 0, myReview: review });
      addState.query = '';
      closeSheet();
      toast(`« ${r.title} » ajouté dans « ${status === 'seen' ? 'Vu' : 'À voir'} »`);
      const target = status === 'seen' ? '#/vu' : '#/a-voir';
      if (location.hash !== target && (currentRoute === 'vu' || currentRoute === 'a-voir')) location.hash = target;
      else if (currentRoute === 'fiche') route();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Réessayer';
      toast('Impossible de récupérer les infos : ' + err.message);
    }
  };
}

// ======================================================================
// Fiche détaillée
// ======================================================================
const previewCache = new Map();

async function renderDetail(type, tmdbId) {
  if (!['movie', 'tv'].includes(type) || !tmdbId) { location.hash = homeHash(); return; }
  const id = db.keyOf(type, tmdbId);
  let item = db.get(id);
  $('#pageTitle').textContent = item?.title || '';

  if (!item) {
    view.innerHTML = '<div class="spinner"></div>';
    try {
      item = previewCache.get(id) || await details(type, tmdbId);
      previewCache.set(id, item);
    } catch (e) {
      view.innerHTML = `<div class="error">Impossible de charger cette fiche : ${esc(e.message)}</div>`;
      return;
    }
    if (currentRoute !== 'fiche') return;
    $('#pageTitle').textContent = item.title;
  }
  paintDetail(item, !!db.get(id));

  // Rafraîchit en arrière-plan si les infos sont anciennes
  if (db.get(id) && isStale(item) && navigator.onLine) {
    refreshItem(item).then((fresh) => {
      if (fresh && location.hash === `#/fiche/${type}/${tmdbId}`) paintDetail(fresh, true, { keepScroll: true });
    }).catch(() => {});
  }
}

function paintDetail(it, inBase, { keepScroll = false } = {}) {
  const y = window.scrollY;
  const isTv = it.type === 'tv';
  const off = new Set(cfg.get('ficheOff')); // rubriques masquées dans « Personnaliser »
  const meta = [
    it.year,
    isTv ? (it.seasons ? `${it.seasons} saison${it.seasons > 1 ? 's' : ''}` : '') : runtime(it.runtime),
    isTv && it.episodes ? `${it.episodes} épisodes` : '',
    isTv ? TV_STATUS[it.tvStatus] || it.tvStatus : '',
  ].filter(Boolean).join(' · ');

  const people = (list, role) => (list || []).map((p) => `<a class="chip" href="#/personne/${p.id}">${esc(p.name)}</a>`).join('');

  let nextHTML = '';
  if (isTv) {
    const n = it.nextEpisode;
    if (n?.date && daysUntil(n.date) >= 0) {
      const d = new Date(n.date + 'T12:00:00');
      nextHTML = `<div class="dsec"><h3>Prochain épisode</h3><div class="nextep">
        <div class="cal"><b>${d.getDate()}</b><span>${fmtDate(n.date, { month: 'short' })}</span></div>
        <p><b>Saison ${n.season}, épisode ${n.episode}</b>${n.name ? ` · ${esc(n.name)}` : ''}<br>
        <small>${fmtDate(n.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · ${inDays(daysUntil(n.date))}</small></p></div></div>`;
    } else if (it.inProduction || it.tvStatus === 'Returning Series') {
      nextHTML = `<div class="dsec"><h3>Prochain épisode</h3><p class="muted" style="margin:0">Série en cours, pas encore de date annoncée.${it.lastEpisode?.date ? ` Dernier épisode : S${it.lastEpisode.season}E${it.lastEpisode.episode}, le ${fmtDate(it.lastEpisode.date)}.` : ''}</p></div>`;
    }
  } else if (it.releaseDate && it.releaseDate > today()) {
    nextHTML = `<div class="dsec"><h3>Sortie</h3><p style="margin:0">Sortie prévue le <b>${fmtDate(it.releaseDate)}</b> (${inDays(daysUntil(it.releaseDate))}).</p></div>`;
  }

  view.innerHTML = `
  <article class="detail">
    <div class="hero">
      ${it.backdrop ? `<div class="bd" style="background-image:url('${img(it.backdrop, 'w780')}')"></div>` : ''}
      <div class="hero-in">
        ${posterHTML(it.poster, it.title, 'w342')}
        <div>
          <h2>${esc(it.title)}</h2>
          ${it.originalTitle && it.originalTitle !== it.title ? `<div class="orig">${esc(it.originalTitle)}</div>` : ''}
          <div class="meta">${esc(typeLabel(it.type))}${meta ? ' · ' + esc(meta) : ''}</div>
          <button class="chip share-btn" id="shareBtn">↗ Partager</button>
        </div>
      </div>
    </div>

    <div class="ratings" id="ratings">
      ${inBase && it.myRating ? `<div class="rate mine"><b>★ ${fmtRating(it.myRating)}/5</b><span>Ma note</span></div>` : ''}
      ${it.tmdbRating ? `<div class="rate"><b>${it.tmdbRating.toFixed(1)}</b><span>TMDB · ${formatVotes(it.tmdbVotes)}</span></div>` : ''}
    </div>

    <div class="dsec">${inBase ? `
      <div class="seg big" id="statusSeg"><button data-v="seen">✓ Vu</button><button data-v="towatch">À voir</button></div>` : `
      <div class="actions" style="grid-template-columns:1fr 1fr">
        <button class="btn" data-add="seen">✓ Déjà vu</button>
        <button class="btn ghost" data-add="towatch">+ À voir</button>
      </div>`}
    </div>

    ${inBase && it.status === 'seen' ? `
    <div class="dsec">
      <h3>Mon avis <span class="saved" id="savedTag">Enregistré ✓</span></h3>
      ${starsHTML(it.myRating)}
      <div class="flags mt">
        <button class="flag ${it.fav ? 'on' : ''}" data-flag="fav">❤️ Coup de cœur</button>
        <button class="flag ${it.reco ? 'on' : ''}" data-flag="reco">👍 À conseiller</button>
      </div>
      <textarea id="myReview" class="mt" placeholder="Ce que j’en ai pensé… (vous pouvez l’écrire plus tard)">${esc(it.myReview || '')}</textarea>
      <div class="row mt"><label class="muted" for="watchedAt" style="font-size:14px">Vu le</label>
        <input type="date" id="watchedAt" value="${esc(it.watchedAt || '')}" max="${today()}" style="width:auto;flex:1"></div>
    </div>` : ''}

    ${off.has('affin') ? '' : affinityHTML(it)}

    ${nextHTML}

    <div class="dsec" id="whereSec" hidden></div>
    <div class="dsec" id="trailerSec" hidden></div>
    ${isTv ? '<div class="dsec" id="epSec" hidden></div>' : ''}

    <div class="dsec">
      <h3>Synopsis</h3>
      ${it.tagline ? `<p class="tagline">${esc(it.tagline)}</p>` : ''}
      <p class="overview">${esc(it.overview || 'Pas de résumé disponible.')}</p>
      ${(it.genres || []).length ? `<div class="chips mt">${it.genres.map((g) => `<span class="chip genre">${esc(g)}</span>`).join('')}</div>` : ''}
      ${off.has('more') ? '' : '<details class="more" id="moreSec"><summary>Plus d’infos <small>(touchez pour déplier)</small></summary><div class="more-body" id="moreBody"></div></details>'}
    </div>

    ${(it.directors || []).length ? `<div class="dsec"><h3>${isTv ? 'Création' : 'Réalisation'}</h3><div class="chips">${people(it.directors)}</div></div>` : ''}

    ${!off.has('music') && (it.composers || []).length ? `<div class="dsec"><h3>Musique</h3><div class="chips">${people(it.composers)}</div><p class="hint" style="margin:6px 0 0;font-size:12px">Touchez un nom pour voir les autres films dont il a fait la musique.</p></div>` : ''}
    ${!off.has('writers') && (it.writers || []).length ? `<div class="dsec"><h3>Scénario</h3><div class="chips">${people(it.writers)}</div></div>` : ''}

    ${!off.has('cast') && (it.cast || []).length ? `<div class="dsec"><h3>Acteurs principaux</h3><div class="cast">
      ${it.cast.map((c) => `<a class="person" href="#/personne/${c.id}">
        <div class="ph">${c.profile ? `<img src="${img(c.profile, 'w185')}" alt="" loading="lazy">` : initials(c.name)}</div>
        <b>${esc(c.name)}</b><span>${esc(c.character)}</span></a>`).join('')}
    </div></div>` : ''}

    ${isTv && it.networks?.length ? `<div class="dsec"><h3>Diffusion</h3><p style="margin:0">${esc(it.networks.join(', '))}</p></div>` : ''}

    ${it.collection && !off.has('saga') ? `<div class="dsec"><h3>Saga</h3><a class="btn ghost block" href="#/lot?collection=${it.collection.id}">🎞️ ${esc(it.collection.name)} : voir et ajouter toute la saga</a></div>` : ''}

    ${off.has('similar') ? '' : '<div class="dsec" id="recoSec"><h3>Si vous avez aimé</h3><div class="spinner"></div></div>'}

    <div class="dsec actions" style="margin-top:28px">
      <a class="btn ghost" href="https://www.themoviedb.org/${it.type}/${it.tmdbId}" target="_blank" rel="noopener">Voir sur TMDB</a>
      ${it.imdbId ? `<a class="btn ghost" href="https://www.imdb.com/title/${it.imdbId}/" target="_blank" rel="noopener">Voir sur IMDb</a>` : ''}
      ${inBase ? `<button class="btn ghost" id="refreshBtn">Actualiser les infos</button>
      <button class="btn danger" id="deleteBtn">Retirer de ma liste</button>` : ''}
    </div>
    <p class="source">Données et images : <a href="https://www.themoviedb.org" target="_blank" rel="noopener">TMDB</a></p>
  </article>`;

  if (keepScroll) window.scrollTo(0, y);
  currentTrailer = null;
  detailSwipe(it);
  $('#shareBtn').onclick = () => shareItem(db.get(it.id) || it);
  $('#moreSec')?.addEventListener('toggle', (e) => {
    if (e.target.open && !e.target.dataset.loaded) { e.target.dataset.loaded = '1'; loadMoreInfo(it, $('#moreBody')); }
  });
  $$('.flags .flag').forEach((b) => b.onclick = async () => {
    const cur = db.get(it.id); const f = b.dataset.flag;
    cur[f] = !cur[f]; await db.put(cur);
    b.classList.toggle('on', cur[f]);
    toast(cur[f] ? (f === 'fav' ? 'Ajouté aux coups de cœur' : 'Ajouté aux titres à conseiller') : 'Retiré de la liste');
  });

  // --- Actions
  if (inBase) {
    const segBtns = $$('#statusSeg button');
    segBtns.forEach((b) => {
      b.classList.toggle('on', b.dataset.v === it.status);
      b.onclick = async () => {
        if (b.dataset.v === it.status) return;
        const cur = db.get(it.id);
        cur.status = b.dataset.v;
        if (cur.status === 'seen' && !cur.watchedAt) cur.watchedAt = today();
        if (cur.status === 'seen') cur.seenAt = Date.now();
        await db.put(cur);
        toast(cur.status === 'seen' ? 'Déplacé dans « Vu »' : 'Déplacé dans « À voir »');
        paintDetail(cur, true, { keepScroll: true });
      };
    });

    const flash = () => { const t = $('#savedTag'); if (t) { t.classList.add('show'); clearTimeout(flash.t); flash.t = setTimeout(() => t.classList.remove('show'), 1400); } };
    bindStars(view, async (v) => {
      const cur = db.get(it.id); cur.myRating = v; await db.put(cur); flash();
      const r = $('#ratings .rate.mine');
      if (v && r) r.querySelector('b').textContent = `★ ${fmtRating(v)}/5`;
      else if (v) $('#ratings').insertAdjacentHTML('afterbegin', `<div class="rate mine"><b>★ ${fmtRating(v)}/5</b><span>Ma note</span></div>`);
      else r?.remove();
    });
    const rev = $('#myReview');
    if (rev) {
      const save = debounce(async () => { const cur = db.get(it.id); cur.myReview = rev.value; await db.put(cur); flash(); }, 600);
      rev.addEventListener('input', save);
    }
    const wa = $('#watchedAt');
    if (wa) wa.addEventListener('change', async () => { const cur = db.get(it.id); cur.watchedAt = wa.value; await db.put(cur); flash(); });

    $('#refreshBtn').onclick = async (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.innerHTML = '<span class="spinner inline"></span> Actualisation…';
      try { const fresh = await refreshItem(db.get(it.id)); toast('Infos à jour'); paintDetail(fresh, true, { keepScroll: true }); }
      catch (err) { toast('Échec : ' + err.message); e.currentTarget.disabled = false; e.currentTarget.textContent = 'Actualiser les infos'; }
    };
    $('#deleteBtn').onclick = async () => {
      if (!confirm(`Retirer « ${it.title} » de votre liste ?`)) return;
      await db.remove(it.id);
      toast('Titre retiré');
      history.length > 1 ? history.back() : (location.hash = homeHash());
    };
  } else {
    $$('[data-add]').forEach((b) => b.onclick = async () => {
      const status = b.dataset.add;
      b.disabled = true;
      try {
        const saved = await addTitle(it.type, it.tmdbId, { status });
        toast(`Ajouté dans « ${status === 'seen' ? 'Vu' : 'À voir'} »`);
        paintDetail(saved, true, { keepScroll: true });
      } catch (err) { b.disabled = false; toast('Échec : ' + err.message); }
    });
  }

  // --- Notes IMDb / Rotten Tomatoes (si OMDb est configuré)
  if (it.imdbId) {
    omdb(it.imdbId).then((r) => {
      if (!r || !$('#ratings')) return;
      const html = [
        r.imdb && `<div class="rate"><b>${esc(r.imdb.replace('/10', ''))}</b><span>IMDb</span></div>`,
        r.rottenTomatoes && `<div class="rate"><b>${esc(r.rottenTomatoes)}</b><span>Rotten Tomatoes</span></div>`,
        r.metacritic && `<div class="rate"><b>${esc(r.metacritic.replace('/100', ''))}</b><span>Metacritic</span></div>`,
      ].filter(Boolean).join('');
      $('#ratings').insertAdjacentHTML('beforeend', html);
    });
  }

  // --- Où regarder, bandes-annonces, épisodes
  if (!off.has('where')) loadWhere(it);
  if (!off.has('trailers')) loadTrailers(it);
  if (isTv && !off.has('episodes')) loadEpisodes(it);

  // --- Recommandations
  if (!off.has('similar')) recommendations(it.type, it.tmdbId).then((list) => {
    const sec = $('#recoSec');
    if (!sec) return;
    const items = list.filter((r) => r.poster).slice(0, 15);
    if (!items.length) { sec.remove(); return; }
    sec.innerHTML = `<h3>Si vous avez aimé</h3><div class="hscroll">${items.map((r) => remoteCardHTML(r)).join('')}</div>`;
  }).catch(() => $('#recoSec')?.remove());
}

// ---------- Où regarder (France) : données JustWatch via TMDB ----------
async function loadWhere(it) {
  let d;
  try { d = await tmdb(`/${it.type}/${it.tmdbId}/watch/providers`); } catch { return; }
  const sec = $('#whereSec');
  if (!sec) return;
  const fr = d.results?.FR;
  const groups = [['flatrate', 'Inclus dans l’abonnement'], ['free', 'Gratuit'], ['ads', 'Gratuit avec pubs'], ['rent', 'Location'], ['buy', 'Achat']];
  const html = groups.filter(([k]) => fr?.[k]?.length).map(([k, label]) => `
    <div class="prov-group"><span>${label}</span><div class="provs">${fr[k]
      .slice().sort((a, b) => (a.display_priority || 0) - (b.display_priority || 0))
      .map((pv) => `<a class="prov" href="${esc(fr.link || '')}" target="_blank" rel="noopener" title="${esc(pv.provider_name)}">
        <img src="${img(pv.logo_path, 'w92')}" alt="${esc(pv.provider_name)}" loading="lazy"><small>${esc(pv.provider_name)}</small></a>`).join('')}</div></div>`).join('');
  sec.hidden = false;
  sec.innerHTML = `<h3>Où regarder en France</h3>${html || '<p class="muted" style="margin:0">Disponible nulle part en streaming en France pour le moment.</p>'}
    <p class="hint" style="margin:8px 0 0;font-size:11px">Source : JustWatch via TMDB. Touchez un logo pour voir les offres.</p>`;
}

// ---------- Bandes-annonces YouTube (VF et VO) ----------
function bestVideo(list) {
  const yt = (list || []).filter((v) => v.site === 'YouTube');
  const score = (v) => (v.type === 'Trailer' ? 4 : v.type === 'Teaser' ? 2 : 0) + (v.official ? 1 : 0) + (v.size >= 1080 ? 0.5 : 0);
  return yt.sort((a, b) => score(b) - score(a) || (b.published_at || '').localeCompare(a.published_at || ''))[0] || null;
}

async function loadTrailers(it) {
  const [fr, en] = await Promise.all([
    tmdb(`/${it.type}/${it.tmdbId}/videos`, { language: 'fr-FR' }).catch(() => null),
    tmdb(`/${it.type}/${it.tmdbId}/videos`, { language: 'en-US' }).catch(() => null),
  ]);
  const sec = $('#trailerSec');
  if (!sec) return;
  const vf = bestVideo(fr?.results), vo = bestVideo(en?.results);
  const yt = (v) => `https://www.youtube.com/watch?v=${encodeURIComponent(v.key)}`;
  if (vf || vo) currentTrailer = yt(vf || vo);
  const search = (s) => `https://www.youtube.com/results?search_query=${encodeURIComponent(`${it.title} ${it.year || ''} ${s}`)}`;
  const card = (v, label, fallback) => v
    ? `<a class="trailer" href="${yt(v)}" target="_blank" rel="noopener">
        <div class="thumb"><img src="https://i.ytimg.com/vi/${encodeURIComponent(v.key)}/mqdefault.jpg" alt="" loading="lazy"><span>▶</span></div>
        <div><b>${label}</b><small>${esc(v.name)}</small></div></a>`
    : `<a class="trailer none" href="${fallback}" target="_blank" rel="noopener"><div class="thumb"><span>🔎</span></div>
        <div><b>${label}</b><small>Pas trouvée : chercher sur YouTube</small></div></a>`;
  sec.hidden = false;
  sec.innerHTML = `<h3>Bande-annonce</h3><div class="trailers">
    ${card(vf, 'Version française', search('bande annonce vf'))}
    ${card(vo, 'Version originale', search('official trailer'))}</div>`;
}

// ---------- Séries : saisons et épisodes ----------
async function loadEpisodes(it) {
  const sec = $('#epSec');
  if (!sec || !it.seasons) return;
  const nums = Array.from({ length: it.seasons }, (_, k) => k + 1);
  let sel = it.nextEpisode?.season || it.lastEpisode?.season || it.seasons;
  if (!nums.includes(sel)) sel = it.seasons;
  sec.hidden = false;
  sec.innerHTML = `<h3>Épisodes</h3>
    <div class="row scroll" id="seasonChips" style="margin-bottom:10px">${nums.map((n) => `<button class="chip sbtn" data-n="${n}">Saison ${n}</button>`).join('')}</div>
    <div id="epList"><div class="spinner"></div></div>`;
  const show = async (n) => {
    $$('#seasonChips .sbtn').forEach((b) => b.classList.toggle('on', Number(b.dataset.n) === n));
    const box = $('#epList');
    box.innerHTML = '<div class="spinner"></div>';
    let d;
    try { d = await tmdb(`/tv/${it.tmdbId}/season/${n}`); } catch (e) { box.innerHTML = `<div class="error">${esc(e.message)}</div>`; return; }
    if (!$('#epList')) return;
    const t = today();
    const eps = d.episodes || [];
    const aired = eps.filter((e) => e.air_date && e.air_date <= t && e.vote_count);
    const avg = aired.length ? aired.reduce((s, e) => s + e.vote_average, 0) / aired.length : 0;
    box.innerHTML = `${avg ? `<p class="hint" style="margin:0 0 8px">Moyenne de la saison : <b style="color:var(--text)">${avg.toFixed(1)}</b> / 10 · ${eps.length} épisodes</p>` : ''}
      <div class="eps">${eps.map((e) => {
        const future = !e.air_date || e.air_date > t;
        const rate = !future && e.vote_count ? `<span class="tm ${e.vote_average >= 8 ? 'hi' : ''}">★ ${e.vote_average.toFixed(1)}</span>` : '';
        const when = e.air_date ? fmtDate(e.air_date, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Date inconnue';
        return `<details class="ep ${future ? 'future' : ''}"><summary>
          <span class="en">${e.episode_number}</span>
          <span class="et"><b>${esc(e.name || `Épisode ${e.episode_number}`)}</b><small>${when}${future && e.air_date ? ` · ${inDays(daysUntil(e.air_date))}` : ''}${e.runtime ? ` · ${e.runtime} min` : ''}</small></span>
          ${future ? '<span class="pill">À venir</span>' : rate}</summary>
          ${e.still_path ? `<img src="${img(e.still_path, 'w300')}" alt="" loading="lazy">` : ''}
          <p>${esc(e.overview || 'Pas de résumé disponible.')}</p></details>`;
      }).join('')}</div>`;
  };
  $('#seasonChips').onclick = (e) => { const b = e.target.closest('.sbtn'); if (b) show(Number(b.dataset.n)); };
  show(sel);
  requestAnimationFrame(() => $(`#seasonChips .sbtn[data-n="${sel}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest' }));
}

const formatVotes = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace('.', ',')} k votes` : `${n || 0} votes`);

// ======================================================================
// Page d'une personne (acteur, réalisateur, créateur)
// ======================================================================
async function renderPerson(pid) {
  // D'abord : ce qu'on a dans la base (instantané, même hors ligne)
  const peopleOf = (i) => [...(i.cast || []), ...(i.directors || []), ...(i.composers || []), ...(i.writers || [])];
  const mine = db.all().filter((i) => peopleOf(i).some((p) => p.id === pid));
  const local = mine.flatMap(peopleOf).find((p) => p.id === pid);
  $('#pageTitle').textContent = local?.name || '';

  const roleOf = (i) => {
    const r = [];
    if ((i.directors || []).some((p) => p.id === pid)) r.push(i.type === 'tv' ? 'Création' : 'Réalisation');
    if ((i.composers || []).some((p) => p.id === pid)) r.push('Musique');
    if ((i.writers || []).some((p) => p.id === pid)) r.push('Scénario');
    const c = (i.cast || []).find((p) => p.id === pid);
    if (c) r.push(c.character ? `Rôle : ${c.character}` : 'Acteur');
    return r.join(' · ');
  };

  const head = (p) => `<div class="phead">
      <div class="ph">${p?.profile ? `<img src="${img(p.profile, 'w185')}" alt="">` : initials(p?.name)}</div>
      <div><h2>${esc(p?.name || '')}</h2><p>${p?.knownFor ? esc(DEPT[p.knownFor] || p.knownFor) : ''}</p>
      <p>${mine.length} titre${mine.length > 1 ? 's' : ''} dans ma base</p></div></div>`;

  mine.sort((a, b) => (b.year || '').localeCompare(a.year || ''));
  const mineHTML = mine.length
    ? `<h3 class="sect">Dans ma base</h3><div class="grid">${mine.map((i) => cardHTML(i).replace('</a>', `<div class="why">${esc(roleOf(i))}</div></a>`)).join('')}</div>`
    : '';
  setNav(mine);
  view.innerHTML = head(local) + mineHTML + '<div id="filmo"><div class="spinner"></div></div>';

  try {
    const p = await person(pid);
    if (currentRoute !== 'personne') return;
    $('#pageTitle').textContent = p.name;
    view.querySelector('.phead').outerHTML = head(p);
    const bio = p.bio ? `<details class="mt"><summary>Biographie</summary><p class="bio mt">${esc(p.bio)}</p></details>` : '';
    const card = (w) => remoteCardHTML(w, w.role ? `<div class="why">${esc(w.role)}</div>` : '');
    const canLot = p.groups.some((g) => g.key === 'directing' && g.items.some((w) => w.type === 'movie'));
    $('#filmo').innerHTML = bio + (canLot ? `<a class="btn ghost block mt" href="#/lot?person=${pid}">➕ Ajouter ses films à « À voir »</a>` : '')
      + `<h3 class="sect">Filmographie par métier</h3>` + p.groups.map((g) => `
      <details class="theme pgroup" ${g.key === 'self' ? '' : 'open'}>
        <summary class="sect theme-h">${esc(g.label)} <span>${g.items.length}</span></summary>
        <div class="grid">${g.items.map(card).join('')}</div>
      </details>`).join('');
    setNav([...mine, ...p.groups.filter((g) => g.key !== 'self').flatMap((g) => g.items)]);
  } catch (e) {
    $('#filmo').innerHTML = navigator.onLine ? `<div class="error">Filmographie indisponible : ${esc(e.message)}</div>` : '';
  }
}
const DEPT = { Acting: 'Acteur / actrice', Directing: 'Réalisation', Writing: 'Scénario', Production: 'Production', Sound: 'Musique', Camera: 'Image', Editing: 'Montage' };

// ======================================================================
// Prochaines sorties
// ======================================================================
const SORTIES_TABS = [['mine', 'Mes titres'], ['cinema', 'Au cinéma'], ['stream', 'En streaming']];
async function renderUpcoming() {
  const p = listPrefs('sorties');
  const tabs = shownOf(SORTIES_TABS, 'sortiesOff');
  if (!tabs.some(([v]) => v === p.tab)) p.tab = tabs[0][0];
  view.innerHTML = `
    <div class="seg big" id="soTabs" style="margin-bottom:10px">
      ${tabs.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}
    </div>
    <div class="row" style="justify-content:flex-end;margin-bottom:8px"><button class="chip toggle ${p.themes ? 'on' : ''}" id="soTheme">🎭 Par thème</button></div>
    <div id="soBody"></div>`;
  $$('#soTabs button').forEach((b) => b.classList.toggle('on', b.dataset.v === p.tab));
  $('#soTabs').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.tab = b.dataset.v; savePrefs(); renderUpcoming(); } };
  $('#soTheme').onclick = () => { p.themes = !p.themes; savePrefs(); renderUpcoming(); };
  swipeTabs(tabs.map(([v]) => v), () => p.tab, (v) => { p.tab = v; savePrefs(); renderUpcoming(); });
  const body = $('#soBody');
  if (p.tab === 'mine') return upcomingMine(body, p);
  body.innerHTML = '<div class="spinner"></div>';
  try {
    const gmap = await genreNames();
    const t = today();
    const ago = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
    const ahead = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    let sections;
    if (p.tab === 'cinema') {
      const [now, soon] = await Promise.all([
        tmdbList('/movie/now_playing', { region: 'FR' }, 'movie', 2),
        tmdbList('/discover/movie', { region: 'FR', with_release_type: '3|2', 'release_date.gte': ahead(1), 'release_date.lte': ahead(60), sort_by: 'popularity.desc' }, 'movie', 1),
      ]);
      now.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      soon.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
      sections = [['🎟️ Actuellement au cinéma', now], ['🗓️ Bientôt au cinéma', soon]];
    } else {
      const [mv, tv] = await Promise.all([
        tmdbList('/discover/movie', { watch_region: 'FR', with_watch_monetization_types: 'flatrate', 'primary_release_date.gte': ago(150), 'primary_release_date.lte': t, sort_by: 'popularity.desc', 'vote_count.gte': '20' }, 'movie', 2),
        tmdbList('/discover/tv', { watch_region: 'FR', with_watch_monetization_types: 'flatrate', 'first_air_date.gte': ago(120), 'first_air_date.lte': t, sort_by: 'popularity.desc', 'vote_count.gte': '5' }, 'tv', 2),
      ]);
      sections = [['🍿 Films récents sur les plateformes', mv], ['📺 Nouvelles séries', tv]];
    }
    if (currentRoute !== 'sorties') return;
    const card = (r) => remoteCardHTML(r, r.date ? `<div class="why">${r.date > t ? 'Sortie ' : ''}${fmtDate(r.date, { day: 'numeric', month: 'short', year: r.date.slice(0, 4) === t.slice(0, 4) ? undefined : 'numeric' })}</div>` : '');
    setNav(sections.flatMap(([, list]) => list));
    body.innerHTML = (p.themes ? themeToolsHTML() : '') + sections.map(([title, list]) => list.length
      ? `<h3 class="sect">${title}</h3>${p.themes ? themeRowsHTML(list, card, gmap, { tools: false }) : `<div class="grid">${list.map(card).join('')}</div>`}`
      : '').join('') + '<p class="source">Disponibilités en France : JustWatch via TMDB. Touchez un titre pour voir sur quelle plateforme.</p>';
  } catch (e) {
    body.innerHTML = `<div class="error">Liste indisponible : ${esc(e.message)}</div>`;
  }
}

async function upcomingMine(body, p) {
  const paint = (loading) => {
    const t = today();
    const shows = db.all().filter((i) => i.type === 'tv');
    const movies = db.all().filter((i) => i.type === 'movie' && i.releaseDate && i.releaseDate >= t);
    const upcoming = shows.filter((i) => i.nextEpisode?.date && i.nextEpisode.date >= t)
      .map((i) => ({ i, date: i.nextEpisode.date, label: `Saison ${i.nextEpisode.season} · épisode ${i.nextEpisode.episode}${i.nextEpisode.episode === 1 ? ' (nouvelle saison)' : ''}` }))
      .concat(movies.map((i) => ({ i, date: i.releaseDate, label: 'Sortie du film' })))
      .sort((a, b) => a.date.localeCompare(b.date));
    const waiting = shows.filter((i) => !(i.nextEpisode?.date && i.nextEpisode.date >= t) && (i.inProduction || ['Returning Series', 'In Production', 'Planned'].includes(i.tvStatus)));
    const ended = shows.filter((i) => ['Ended', 'Canceled'].includes(i.tvStatus));

    if (!shows.length && !movies.length) {
      body.innerHTML = emptyHTML('📅', 'Aucune série suivie', 'Ajoutez des séries (vues ou à voir) : leurs prochains épisodes et nouvelles saisons apparaîtront ici. Les onglets « Au cinéma » et « En streaming » montrent les dernières sorties.');
      return;
    }
    setNav([...new Set([...upcoming.map((u) => u.i), ...waiting, ...ended])]);
    if (p.themes) {
      const list = [...new Set([...upcoming.map((u) => u.i), ...waiting])];
      body.innerHTML = list.length ? themeRowsHTML(list, cardHTML) : '<p class="hint">Aucune sortie annoncée pour vos titres.</p>';
      return;
    }
    const ag = ({ i, date, label }) => {
      const d = new Date(date + 'T12:00:00');
      const n = daysUntil(date);
      return `<a class="ag" href="#/fiche/${i.type}/${i.tmdbId}">
        <div class="date"><b>${d.getDate()}</b><span>${fmtDate(date, { month: 'short' })}</span><small>${d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() : fmtDate(date, { weekday: 'short' })}</small></div>
        ${posterHTML(i.poster, '', 'w92')}
        <div class="info"><b>${esc(i.title)}</b><span>${esc(label)}</span></div>
        <div class="in">${inDays(n)}</div></a>`;
    };
    const simple = (i, txt) => `<a class="ag compact" href="#/fiche/${i.type}/${i.tmdbId}">
        ${posterHTML(i.poster, '', 'w92')}
        <div class="info"><b>${esc(i.title)}</b><span>${esc(txt)}</span></div></a>`;
    body.innerHTML = `
      ${loading ? '<p class="hint"><span class="spinner inline"></span> Mise à jour des dates…</p>' : ''}
      <h3 class="sect" style="margin-top:4px">À venir</h3>
      ${upcoming.length ? `<div class="agenda">${upcoming.map(ag).join('')}</div>` : '<p class="hint">Aucune date annoncée pour vos séries pour le moment.</p>'}
      ${waiting.length ? `<h3 class="sect">En cours, date non annoncée</h3><div class="agenda">${waiting.map((i) => simple(i, [TV_STATUS[i.tvStatus] || i.tvStatus, i.lastEpisode?.date ? `dernier épisode le ${fmtDate(i.lastEpisode.date)}` : ''].filter(Boolean).join(' · '))).join('')}</div>` : ''}
      ${ended.length ? `<details class="mt" style="margin-top:22px"><summary>Séries terminées ou annulées (${ended.length})</summary><div class="agenda mt">${ended.map((i) => simple(i, `${TV_STATUS[i.tvStatus]}${i.seasons ? ` · ${i.seasons} saison${i.seasons > 1 ? 's' : ''}` : ''}`)).join('')}</div></details>` : ''}`;
  };
  const stale = db.all().filter((i) => i.type === 'tv').filter(isStale);
  paint(stale.length > 0 && navigator.onLine);
  if (stale.length && navigator.onLine) {
    await pool(stale, 4, refreshItem);
    if (currentRoute === 'sorties' && $('#soBody') === body) paint(false);
  }
}

// ======================================================================
// Personnalisation : application des réglages (voir js/config.js)
// ======================================================================
// Rubriques encore affichées ; si tout est masqué, on garde la première.
function shownOf(tabs, key) {
  const off = cfg.get(key);
  const on = tabs.filter(([v]) => !off.includes(v));
  return on.length ? on : tabs.slice(0, 1);
}

// Affichage et tri « à l'ouverture » des listes ; « last » = garder le dernier utilisé.
function applyListDefaults() {
  for (const [key, suffix] of [['seen', 'Seen'], ['towatch', 'Towatch']]) {
    const p = listPrefs(key), v = cfg.get('view' + suffix), s = cfg.get('sort' + suffix);
    if (v !== 'last') p.view = v;
    if (s !== 'last' && SORTS[s] && p.sort !== s) { p.sort = s; p.dir = SORTS[s].dir; }
  }
  savePrefs();
}

// Un réglage a changé ici ou sur un autre appareil : on l'applique tout de suite.
cfg.onChange((keys) => {
  cfg.applyLook();
  applyTabs();
  if (keys.some((k) => !cfg.isAppearance(k))) profileMemo = null;
  if (keys.some((k) => /^(view|sort)(Seen|Towatch)$/.test(k))) applyListDefaults();
  if (currentRoute === 'vu' || currentRoute === 'a-voir') updateGrid?.();
  else if (currentRoute === 'perso') paintCustomize?.();
  else if (currentRoute === 'gouts') paintTaste?.();
});

// ======================================================================
// Écran « Personnaliser »
// ======================================================================
const FICHE_PARTS = [
  ['affin', 'Pourquoi ça peut vous plaire'], ['where', 'Où regarder'], ['trailers', 'Bandes-annonces'], ['episodes', 'Épisodes (séries)'],
  ['more', 'Plus d’infos (Wikipédia, budget…)'], ['music', 'Musique'], ['writers', 'Scénario'], ['cast', 'Acteurs principaux'],
  ['saga', 'Saga'], ['similar', 'Si vous avez aimé'],
];
const VIEW_NAMES = [['last', 'Le dernier utilisé'], ['grid', 'Affiches'], ['list', 'Liste'], ['flow', 'Carrousel'], ['themes', 'Par thème']];
let paintCustomize = null;

const switchHTML = (attr, on, label, hint = '', disabled = false) =>
  `<label class="switch"><span>${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ''}</span><input type="checkbox" role="switch" ${attr} ${on ? 'checked' : ''} ${disabled ? 'disabled' : ''}></label>`;
const segHTML = (key, list) => `<div class="seg big" data-seg="${key}">${list.map(([v, l]) => `<button data-v="${v}" class="${cfg.get(key) === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
const selectHTML = (key, list) => `<select class="select" data-sel="${key}">${list.map(([v, l]) => `<option value="${v}" ${cfg.get(key) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

function renderCustomize() {
  $('#pageTitle').textContent = 'Personnaliser';
  view.innerHTML = '<div id="perso"></div>';
  const box = $('#perso');
  const sorts = (status) => [['last', 'Le dernier utilisé'], ...Object.entries(SORTS).filter(([, s]) => !s.only || s.only === status).map(([k, s]) => [k, s.label])];
  const parts = (title, hint, key, list) => {
    const shown = shownOf(list, key).length;
    return `<div class="panel"><h3>${title}</h3><p>${hint}</p>${list.map(([v, l]) => {
      const on = !cfg.get(key).includes(v);
      return switchHTML(`data-off="${key}" data-v="${v}"`, on, l, '', on && shown === 1 && key !== 'ficheOff');
    }).join('')}</div>`;
  };

  paintCustomize = () => {
    if (!box.isConnected) return;
    const samples = db.all().filter((i) => i.poster).sort((a, b) => (b.myRating || 0) - (a.myRating || 0) || (b.addedAt || 0) - (a.addedAt || 0)).slice(0, 8);
    const order = cfg.tabOrder(), visible = cfg.visibleTabs(), home = cfg.homeTab();
    box.innerHTML = `
      <div class="panel">
        <h3>Couleurs</h3>
        <h4>Ambiance</h4>
        <div class="looks">${cfg.LOOKS.map(([v, l]) => `<button class="look ${cfg.get('look') === v ? 'on' : ''}" data-look-v="${v}" aria-pressed="${cfg.get('look') === v}"><span><em ${v === 'auto' ? 'class="half"' : `data-look="${v}"`}><i></i><i></i></em></span>${l}</button>`).join('')}</div>
        ${cfg.get('look') === 'auto' ? '<p class="hint mt" style="margin-bottom:0">Clair ou Nuit, selon le réglage de votre appareil.</p>' : ''}
        <h4>Couleur principale</h4>
        <div class="accents">${cfg.ACCENTS.map(([v, l]) => `<button class="accent ${cfg.get('accent') === v ? 'on' : ''}" data-accent="${v}" aria-label="${l}" title="${l}" aria-pressed="${cfg.get('accent') === v}">${cfg.get('accent') === v ? '✓' : ''}</button>`).join('')}</div>
      </div>

      <div class="panel">
        <h3>Affiches</h3>
        <h4>Taille</h4>
        ${segHTML('posters', cfg.POSTERS)}
        ${samples.length ? `<div class="preview" aria-hidden="true" inert>${samples.map((i) => cardHTML(i)).join('')}</div>` : ''}
        <div class="mt">
        ${switchHTML('data-bool="titles"', cfg.get('titles'), 'Titre sous l’affiche')}
        ${switchHTML('data-bool="badges"', cfg.get('badges'), 'Note sur l’affiche')}
        </div>
      </div>

      <div class="panel">
        <h3>Accueil et onglets</h3>
        <h4>Page d’accueil</h4>
        <select class="select" data-sel="home">${visible.map((id) => `<option value="${id}" ${home === id ? 'selected' : ''}>${esc(TAB_NAMES[id])}</option>`).join('')}</select>
        <h4>Onglets du bas : ordre et affichage</h4>
        <div class="tabrows">${order.map((id, k) => `<div class="tabrow">
          <button class="mv" data-mv="-1" data-id="${id}" aria-label="Avancer ${esc(TAB_NAMES[id])}" ${k ? '' : 'disabled'}>${ICON.up}</button>
          <button class="mv" data-mv="1" data-id="${id}" aria-label="Reculer ${esc(TAB_NAMES[id])}" ${k < order.length - 1 ? '' : 'disabled'}>${ICON.down}</button>
          ${switchHTML(`data-tabon="${id}"`, visible.includes(id), TAB_NAMES[id], '', visible.length === 1 && visible.includes(id))}
        </div>`).join('')}</div>
      </div>

      <div class="panel">
        <h3>Listes à l’ouverture</h3>
        <p>Choisissez comment vos listes s’affichent quand vous ouvrez l’appli.</p>
        <div class="sel2">
          <label>« Vu » : affichage ${selectHTML('viewSeen', VIEW_NAMES)}</label>
          <label>« Vu » : tri ${selectHTML('sortSeen', sorts('seen'))}</label>
          <label>« À voir » : affichage ${selectHTML('viewTowatch', VIEW_NAMES)}</label>
          <label>« À voir » : tri ${selectHTML('sortTowatch', sorts('towatch'))}</label>
        </div>
        <div class="mt">${switchHTML('data-bool="quick"', cfg.get('quick'), 'Boutons « Ce soir » et « Ajout rapide » dans « À voir »')}</div>
      </div>

      ${parts('Rubriques des fiches', 'Décochez ce que vous ne regardez jamais.', 'ficheOff', FICHE_PARTS)}
      ${parts('Rubriques de « Sorties »', 'Au moins une reste affichée.', 'sortiesOff', SORTIES_TABS)}
      ${parts('Rubriques de « Bonus »', 'Au moins une reste affichée.', 'bonusOff', BONUS_TABS)}

      <div class="panel">
        <h3>Partage entre appareils</h3>
        ${sync.key ? '' : '<p>La synchro n’est pas activée sur cet appareil : ces réglages restent ici. Activez-la dans <a href="#/reglages">Réglages</a>.</p>'}
        ${switchHTML('data-sync', !cfg.localOnly(), 'Même apparence sur tous mes appareils', 'Désactivez pour garder des réglages propres à cet appareil. Vos goûts et plateformes restent partagés.')}
        <button class="btn ghost small mt" style="width:100%" id="persoReset" ${cfg.isCustomized() ? '' : 'disabled'}>Revenir à l’apparence d’origine</button>
      </div>`;
  };
  paintCustomize();

  // Après un changement l'écran est redessiné : on rend le focus au même bouton (clavier).
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    let again = '';
    if (d.lookV) { cfg.set('look', d.lookV); again = `[data-look-v="${d.lookV}"]`; }
    else if (d.accent) { cfg.set('accent', d.accent); again = `.accent[data-accent="${d.accent}"]`; }
    else if (d.mv) {
      const o = cfg.tabOrder(), k = o.indexOf(d.id), j = k + Number(d.mv);
      if (j < 0 || j >= o.length) return;
      [o[k], o[j]] = [o[j], o[k]];
      cfg.set('tabs', o);
      again = `.mv[data-id="${d.id}"][data-mv="${d.mv}"]`;
    } else if (b.closest('[data-seg]')) { const k = b.closest('[data-seg]').dataset.seg; cfg.set(k, d.v); again = `[data-seg="${k}"] [data-v="${d.v}"]`; }
    else if (b.id === 'persoReset') {
      if (!confirm('Revenir à l’apparence d’origine ? Vos titres, vos notes et vos goûts ne changent pas.')) return;
      cfg.resetAppearance();
      toast('Apparence d’origine rétablie');
    }
    if (again) $(again, box)?.focus({ preventScroll: true });
  });
  box.addEventListener('change', (e) => {
    const t = e.target, d = t.dataset;
    let again = '';
    if (d.sel) { cfg.set(d.sel, t.value); again = `[data-sel="${d.sel}"]`; }
    else if (d.bool) { cfg.set(d.bool, t.checked); again = `[data-bool="${d.bool}"]`; }
    else if (d.off) { cfg.toggleIn(d.off, d.v); again = `[data-off="${d.off}"][data-v="${d.v}"]`; }
    else if (d.tabon) { cfg.toggleIn('tabsOff', d.tabon); again = `[data-tabon="${d.tabon}"]`; }
    else if ('sync' in d) { cfg.setLocalOnly(!t.checked); if (t.checked) syncNow(); toast(t.checked ? 'Apparence partagée entre vos appareils' : 'Apparence propre à cet appareil'); }
    if (again) $(again, box)?.focus({ preventScroll: true });
  });
}

// ======================================================================
// Profil de goûts (calculs dans js/taste.js)
// ======================================================================
let profileMemo = null, matchMemo = new Map();
db.onChange(() => { profileMemo = null; });

const adjustments = () => {
  const out = { genre: {}, person: {}, topic: {} };
  for (const k of cfg.ids('adj:')) { const m = k.match(/^(genre|person|topic):(.+)$/); if (m) out[m[1]][m[2]] = cfg.get('adj:' + k); }
  return out;
};
function myProfile() {
  if (!profileMemo) { profileMemo = buildProfile(db.all(), adjustments()); matchMemo = new Map(); }
  return profileMemo;
}
// Affinité d'un titre dont on a la fiche complète (gardée en mémoire tant que rien ne change)
function matchOf(it) {
  const prof = myProfile();
  const id = db.keyOf(it.type, it.tmdbId);
  if (!matchMemo.has(id)) matchMemo.set(id, match(prof, it, { seeds: it.near || nearOf(id), mode: cfg.get('sugMode') }));
  return matchMemo.get(id);
}
const nearOf = (id) => sugCache?.list.find((r) => db.keyOf(r.type, r.tmdbId) === id)?.near || [];
const profileReady = () => myProfile().seen >= 3;

// Encadré de la fiche, pour les titres pas encore vus
function affinityHTML(it) {
  if (db.get(it.id || db.keyOf(it.type, it.tmdbId))?.status === 'seen' || !profileReady()) return '';
  const m = matchOf(it);
  const reasons = m.reasons.slice(0, 4).map((r) => r.text);
  return `<div class="dsec"><h3>Pour vous</h3><div class="affin"><b>${m.pct} %</b><div>
    <ul>${reasons.length ? reasons.map((t) => `<li>${esc(t)}</li>`).join('') : '<li>Peu de points communs avec ce que vous avez aimé jusqu’ici.</li>'}</ul>
    <a href="#/gouts">Estimation d’après mon profil de goûts</a></div></div></div>`;
}

const ROLE_NAMES = { director: 'Réalisation', actor: 'Acteurs', writer: 'Scénario', composer: 'Musique' };
const SUG_MODES = [['safe', 'Valeurs sûres'], ['balanced', 'Équilibré'], ['discover', 'Découverte']];
const SUG_HINTS = {
  safe: 'Des titres connus et bien notés, très proches de ce que vous aimez.',
  balanced: 'Un mélange de vos goûts, de bonnes notes et de quelques surprises.',
  discover: 'Des titres moins connus, plus loin de vos habitudes.',
};
let paintTaste = null;

function renderTaste() {
  $('#pageTitle').textContent = 'Mon profil de goûts';
  view.innerHTML = '<div id="gouts"></div>';
  const box = $('#gouts');
  const open = new Set(); // listes dépliées

  paintTaste = () => {
    if (!box.isConnected) return;
    const prof = myProfile();
    const hidden = cfg.ids('no:');
    if (!prof.seen && !cfg.ids('adj:').length) {
      box.innerHTML = emptyHTML('✨', 'Pas encore de profil', 'Ajoutez des films et séries que vous avez vus, et notez-les : votre profil se construit tout seul.');
      return;
    }
    const row = (kind, f) => {
      const bits = [f.seen ? `${f.seen} vu${f.seen > 1 ? 's' : ''}` : 'pas encore vu', f.avg ? `${fmtAvg(f.avg)} ★ de moyenne` : ''].filter(Boolean);
      const sub = f.adj === 'never' ? 'Jamais proposé' : bits.join(' · ');
      const name = f.name || 'Personne';
      return `<div class="taste ${f.adj === 'never' ? 'never' : ''}">
        ${kind === 'person' ? `<a class="av" href="#/personne/${f.key}" tabindex="-1" aria-hidden="true">${f.profile ? `<img src="${img(f.profile, 'w185')}" alt="" loading="lazy">` : initials(name)}</a>` : ''}
        ${kind === 'person' ? `<a class="nm" href="#/personne/${f.key}">` : '<div class="nm">'}<b>${esc(name)}</b><small>${esc(sub)}</small>${kind === 'person' ? '</a>' : '</div>'}
        <div class="adj" data-kind="${kind}" data-key="${esc(f.key)}">${[['more', '👍', 'Plus souvent'], ['less', '👎', 'Moins souvent'], ['never', '🚫', 'Jamais']].map(([v, ic, l]) =>
          `<button data-a="${v}" class="${f.adj === v ? 'on' : ''}" aria-pressed="${f.adj === v}" aria-label="${l} : ${esc(name)}" title="${l}">${ic}</button>`).join('')}</div>
      </div>`;
    };
    // Les favoris d'abord, et toujours ceux que vous avez réglés à la main.
    const list = (id, title, kind, n, opt) => {
      const all = [...prof[kind].values()].filter((f) => f.name && (f.adj || f.seen >= (opt.min || 1)) && (!opt.role || f.role === opt.role))
        .sort((a, b) => b.score - a.score || b.seen - a.seen);
      if (!all.length) return '';
      const max = open.has(id) ? 60 : n;
      const shown = all.filter((f, k) => k < max || f.adj);
      return `<div class="panel"><h3>${title}</h3>${shown.map((f) => row(kind, f)).join('')}
        ${all.length > n ? `<button class="textbtn" data-more="${id}">${open.has(id) ? 'Voir moins' : `Voir plus (${all.length - n})`}</button>` : ''}</div>`;
    };
    const unrated = db.all().filter((i) => i.status === 'seen' && !i.myRating).length;
    box.innerHTML = `
      <div class="panel">
        <h3>Ce que l’appli a compris</h3>
        <p>Calculé à partir de ${prof.seen} titre${prof.seen > 1 ? 's' : ''} vu${prof.seen > 1 ? 's' : ''}, dont ${prof.rated} noté${prof.rated > 1 ? 's' : ''}.
        ${unrated ? `Il reste ${unrated} titre${unrated > 1 ? 's' : ''} à noter : plus vous notez, plus c’est juste.` : 'Tout est noté, votre profil est au plus précis.'}</p>
        ${unrated ? '<button class="btn ghost small" id="toRate">Noter mes titres</button>' : ''}
        <h4>Style des propositions</h4>
        ${segHTML('sugMode', SUG_MODES)}
        <p class="hint" style="margin:8px 0 0">${SUG_HINTS[cfg.get('sugMode')] || ''}</p>
        <p class="hint" style="margin:14px 0 0">👍 pour en voir plus souvent, 👎 moins souvent, 🚫 jamais. Touchez à nouveau pour annuler.</p>
      </div>
      <div class="tastes">
        ${list('genre', 'Genres', 'genre', 7, {})}
        ${list('topic', 'Thèmes', 'topic', 7, { min: 2 })}
        ${list('director', 'Réalisateurs et créateurs', 'person', 6, { role: 'director' })}
        ${list('actor', 'Acteurs', 'person', 6, { role: 'actor', min: 2 })}
      </div>
      ${hidden.length ? `<div class="panel"><h3>Suggestions masquées</h3><p>Vous avez masqué ${hidden.length} suggestion${hidden.length > 1 ? 's' : ''} avec la croix.</p><button class="btn ghost small" id="unhide">Tout réafficher</button></div>` : ''}
      <a class="btn block" href="#/pour-moi">Voir mes propositions</a>`;
  };
  paintTaste();
  // Les titres ajoutés avec d'anciennes versions n'ont pas encore leurs mots-clés (thèmes).
  ensureKeywords(db.all(), () => paintTaste?.());

  box.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const adj = b.closest('.adj');
    let again = '';
    if (adj) {
      const key = `adj:${adj.dataset.kind}:${adj.dataset.key}`;
      cfg.set(key, cfg.get(key) === b.dataset.a ? 0 : b.dataset.a);
      again = `.adj[data-kind="${adj.dataset.kind}"][data-key="${CSS.escape(adj.dataset.key)}"] [data-a="${b.dataset.a}"]`;
    } else if (b.closest('[data-seg]')) { cfg.set('sugMode', b.dataset.v); again = `[data-seg] [data-v="${b.dataset.v}"]`; }
    else if (b.dataset.more) { open.has(b.dataset.more) ? open.delete(b.dataset.more) : open.add(b.dataset.more); paintTaste(); again = `[data-more="${b.dataset.more}"]`; }
    else if (b.id === 'unhide') { cfg.ids('no:').forEach((id) => cfg.set('no:' + id, 0)); toast('Suggestions réaffichées'); }
    else if (b.id === 'toRate') { Object.assign(listPrefs('seen'), { type: 'all', rating: 'none', genre: '', decade: '', flag: '', dur: '', q: '' }); savePrefs(); location.hash = '#/vu'; }
    if (again) $(again, box)?.focus({ preventScroll: true });
  });
}
const fmtAvg = (v) => (Math.round(v * 10) / 10).toFixed(1).replace('.', ',');

// ======================================================================
// « Pour moi » : propositions calculées à partir du profil
// ======================================================================
const SUG_KEY = 'mm-sug';
let sugCache = (() => { try { return JSON.parse(localStorage.getItem(SUG_KEY)); } catch { return null; } })();
if (sugCache && !Array.isArray(sugCache.list)) sugCache = null;
let sugBusy = null;

// Empreinte de ce qui influence les propositions : tant qu'elle ne change pas, on garde le calcul du jour.
function sugSignature() {
  const s = db.all().filter((i) => i.status === 'seen').map((i) => `${i.id}:${i.myRating || 0}${i.fav ? 'f' : ''}${i.reco ? 'r' : ''}`).sort().join(',')
    + JSON.stringify(adjustments()) + cfg.get('sugMode');
  let h = 0;
  for (let k = 0; k < s.length; k++) h = (h * 31 + s.charCodeAt(k)) | 0;
  return `${today()}:${h}`;
}

async function computeSuggestions() {
  const all = db.all();
  const prof = myProfile();
  const mode = cfg.get('sugMode');
  const sig = sugSignature();
  const gmap = await genreNames();

  if (!all.length) {
    const d = await tmdb('/trending/all/week');
    return { sig, trending: true, list: (d.results || []).filter((r) => (r.media_type === 'movie' || r.media_type === 'tv') && r.poster_path)
      .map((r) => ({ ...fromList(r, 'movie'), genres: [], reasons: [], providers: [] })) };
  }

  // 1. Points de départ : les titres les plus aimés (à défaut : vus récemment, puis « à voir »)
  const like = (i) => (i.myRating || 0) + (i.fav ? 1 : 0) + (i.reco ? 0.5 : 0);
  const seen = all.filter((i) => i.status === 'seen');
  let seeds = seen.filter((i) => i.myRating >= 4 || i.fav).sort((a, b) => like(b) - like(a) || seenTime(b) - seenTime(a));
  if (seeds.length < 6) seeds = seeds.concat(seen.filter((i) => !seeds.includes(i) && !(i.myRating && i.myRating < 3)).sort((a, b) => seenTime(b) - seenTime(a)));
  if (!seeds.length) seeds = all.filter((i) => i.status === 'towatch');
  // Les meilleurs, plus quelques autres qui changent chaque jour pour renouveler les idées.
  const day = Math.floor(Date.now() / 86400000);
  const rest = seeds.slice(9, 60);
  seeds = seeds.slice(0, 9).concat(rest.length ? Array.from({ length: Math.min(5, rest.length) }, (_, k) => rest[(day * 5 + k) % rest.length]) : []);

  // 2. Titres candidats : proches des titres aimés, des personnes et des genres préférés
  const cand = new Map();
  let ok = 0;
  const add = (r, seed, who) => {
    const key = db.keyOf(r.type, r.tmdbId);
    if (db.has(key) || !r.poster) return;
    const genres = r.genres || (r.genreIds || []).map((g) => gmap[g]).filter(Boolean);
    const cur = cand.get(key) || { ...r, genres, seeds: [] };
    if (seed && !cur.seeds.some((x) => x.title === seed.title)) cur.seeds.push(seed);
    // La fiche complète n'est pas encore connue : on note au moins la personne qui a mené à ce titre.
    if (who) cur[who.as] = [...(cur[who.as] || []), who.p];
    cand.set(key, cur);
  };
  const people = [...top(prof, 'person', 4, { role: 'director' }), ...top(prof, 'person', 4, { role: 'actor', min: 2 })];
  const minVotes = { safe: 1500, balanced: 400, discover: 150 }[mode] || 400;
  const inv = {};
  for (const [id, name] of Object.entries(gmap)) for (const g of normGenres([name])) (inv[g] ||= []).push(id);
  const favGenres = top(prof, 'genre', 3, { min: 2 });
  const jobs = [
    ...seeds.map((s) => async () => {
      const w = s.myRating ? s.myRating / 5 : s.fav ? 0.9 : 0.55;
      (await recommendations(s.type, s.tmdbId)).forEach((r, rank) => add(r, { title: s.title, r: s.myRating || 0, fav: !!s.fav, w: w / Math.sqrt(1 + rank / 3) }));
    }),
    ...people.map((f) => async () => {
      const p = await person(Number(f.key));
      const g = p.groups.filter((x) => (f.role === 'director' ? x.key === 'directing' || x.key === 'creator' : x.key === 'acting')).flatMap((x) => x.items);
      g.filter((w) => w.date && w.date <= today() && w.votes >= minVotes / 2 && w.rating >= 6).sort((a, b) => b.rating - a.rating).slice(0, 12)
        .forEach((w) => add(w, null, { as: f.role === 'director' ? 'directors' : 'cast', p: { id: Number(f.key), name: f.name } }));
    }),
    ...favGenres.flatMap((f) => ['movie', 'tv'].map((type) => async () => {
      const ids = (inv[f.key] || []).join('|');
      if (!ids) return;
      const page = mode === 'safe' ? 1 : 1 + (day % 3);
      const d = await tmdb(`/discover/${type}`, { with_genres: ids, sort_by: 'vote_average.desc', 'vote_count.gte': String(type === 'tv' ? Math.round(minVotes / 2) : minVotes), page: String(page), ...(type === 'tv' ? { without_genres: '10767,10763' } : {}) });
      (d.results || []).forEach((r) => add(fromList(r, type)));
    })),
  ];
  await pool(jobs, 5, async (job) => { await job(); ok++; });
  if (!ok) throw new Error(navigator.onLine ? 'TMDB ne répond pas' : 'vous êtes hors ligne');

  // 3. Premier tri rapide, puis fiche complète (acteurs, thèmes, plateformes) pour les plus prometteurs
  for (const r of cand.values()) r.seeds = r.seeds.sort((a, b) => b.w - a.w).slice(0, 4);
  const quick = [...cand.values()].map((r) => ({ ...r, m: match(prof, r, { seeds: r.seeds, mode }) })).filter((r) => !r.m.blocked);
  const pickBest = (type, n) => diversify(quick.filter((r) => r.type === type), n);
  const short = [...pickBest('movie', 34), ...pickBest('tv', 22)];
  const full = await pool(short, 6, async (r) => {
    const key = db.keyOf(r.type, r.tmdbId);
    let d = previewCache.get(key);
    if (!d?.providers) previewCache.set(key, d = await details(r.type, r.tmdbId, { providers: true }));
    return { ...r, genres: d.genres, providers: d.providers, m: match(prof, d, { seeds: r.seeds, mode }) };
  });
  const list = short.map((r, k) => full[k] || r).filter((r) => !r.m.blocked);
  const slim = (r) => ({
    tmdbId: r.tmdbId, type: r.type, title: r.title, year: r.year, poster: r.poster, rating: r.rating,
    genres: r.genres, providers: r.providers || null, pct: r.m.pct, reasons: r.m.reasons.slice(0, 3).map((x) => x.text), near: r.seeds,
  });
  // On ne montre pas ce qui vous correspond peu, sauf s'il n'y a presque rien d'autre.
  const good = list.filter((r) => r.m.pct >= 50);
  return { sig, list: diversify(good.length >= 12 ? good : list, 60).map(slim) };
}

async function renderSuggestions() {
  const p = listPrefs('sug');
  const prof = myProfile();
  const mine = myPlatforms();
  const names = [...top(prof, 'genre', 2, { min: 2 }), ...top(prof, 'person', 1, { role: 'director' }), ...top(prof, 'person', 1, { role: 'actor', min: 2 })].map((f) => f.name);
  view.innerHTML = `
    <a class="taste-card" href="#/gouts"><div><b>✨ Mon profil de goûts</b><span>${names.length ? esc(names.join(', ')) : 'Notez vos titres pour affiner les propositions.'}</span></div></a>
    <div class="row" style="justify-content:space-between;margin-bottom:10px">
      <div class="seg" id="sugSeg"><button data-v="all">Tous</button><button data-v="movie">Films</button><button data-v="tv">Séries</button></div>
      <button class="btn ghost small" id="sugRefresh">Actualiser</button>
    </div>
    <div class="sug-tools">
      <button class="chip toggle ${p.themes ? 'on' : ''}" id="sugTheme">🎭 Par thème</button>
      ${mine.size ? `<button class="chip toggle ${p.mine ? 'on' : ''}" id="sugMine">📺 Sur mes plateformes</button>` : ''}
      <a class="chip" href="#/ce-soir">🌙 Ce soir</a>
    </div>
    <p class="hint" id="sugHint"></p>
    <div id="sugGrid"></div>`;
  const grid = $('#sugGrid');
  const paintSeg = () => $$('#sugSeg button').forEach((x) => x.classList.toggle('on', x.dataset.v === p.type));
  $$('#sugSeg button').forEach((b) => { b.onclick = () => { p.type = b.dataset.v; savePrefs(); paintSeg(); paint(); }; });
  paintSeg();
  swipeTabs(['all', 'movie', 'tv'], () => p.type || 'all', (v) => $(`#sugSeg button[data-v="${v}"]`)?.click());
  $('#sugTheme').onclick = (e) => { p.themes = !p.themes; savePrefs(); e.currentTarget.classList.toggle('on', p.themes); paint(); };
  if ($('#sugMine')) $('#sugMine').onclick = (e) => { p.mine = !p.mine; savePrefs(); e.currentTarget.classList.toggle('on', p.mine); paint(); };
  $('#sugRefresh').onclick = () => load(true);

  const paint = () => {
    if (!sugCache || !grid.isConnected) return;
    const hidden = new Set(cfg.ids('no:'));
    const usable = sugCache.list.filter((r) => !hidden.has(db.keyOf(r.type, r.tmdbId)) && !db.has(db.keyOf(r.type, r.tmdbId)) && (p.type === 'all' || r.type === p.type));
    const list = p.mine && mine.size ? usable.filter((r) => r.providers && platformMatches(r.providers, mine).length) : usable;
    if (!list.length) {
      grid.innerHTML = usable.length ? emptyHTML('📺', 'Rien sur vos plateformes', 'Retirez le filtre pour voir toutes les propositions.')
        : emptyHTML('✨', 'Pas de proposition pour le moment', 'Ajoutez et notez quelques titres pour que je puisse vous proposer des idées.');
      setNav([]);
      return;
    }
    const card = (r) => remoteCardHTML(r, r.reasons[0] ? `<div class="why sug">${esc(r.reasons[0])}</div>` : '')
      .replace('<div class="poster">', () => `<div class="poster"><button class="dismiss" data-dismiss="${db.keyOf(r.type, r.tmdbId)}" aria-label="Pas intéressé">✕</button>${r.pct ? `<span class="badge match">${r.pct} %</span>` : ''}`);
    setNav(list);
    grid.innerHTML = p.themes ? themeRowsHTML(list, card) : `<div class="grid">${list.map(card).join('')}</div>`;
  };
  const hint = (busy) => {
    const el = $('#sugHint');
    if (!el || !grid.isConnected) return;
    el.innerHTML = busy ? '<span class="spinner inline"></span> Analyse de vos goûts…'
      : sugCache?.trending ? 'Votre base est vide : voici les titres populaires de la semaine.'
        : 'Le pourcentage estime à quel point le titre correspond à vos goûts. Touchez une affiche pour voir toutes les raisons.';
  };
  const load = async (force) => {
    // L'ancien résultat reste affiché pendant le nouveau calcul.
    if (sugCache?.list.length) paint(); else grid.innerHTML = '<div class="spinner"></div>';
    if (!force && sugCache?.sig === sugSignature()) { hint(false); return; }
    hint(true);
    const btn = $('#sugRefresh');
    btn.disabled = true;
    try {
      sugBusy ||= computeSuggestions().finally(() => { sugBusy = null; });
      sugCache = await sugBusy;
      profileMemo = null; // les fiches ouvertes reprennent la même estimation
      try { localStorage.setItem(SUG_KEY, JSON.stringify(sugCache)); } catch {}
      hint(false);
      paint();
    } catch (e) {
      if (!grid.isConnected) return;
      if (sugCache?.list.length) { $('#sugHint').textContent = `Mise à jour impossible : ${e.message}. Voici les dernières propositions.`; }
      else { $('#sugHint').textContent = ''; grid.innerHTML = `<div class="error">Propositions indisponibles : ${esc(e.message)}</div>`; }
    } finally { btn.disabled = false; }
  };
  grid.addEventListener('click', (e) => {
    const b = e.target.closest('[data-dismiss]');
    if (!b) return;
    e.preventDefault();
    cfg.set('no:' + b.dataset.dismiss, 1);
    b.closest('.card').remove();
    toast('Suggestion masquée');
  });
  load(false);
}

// ======================================================================
// Réglages : stats, sauvegarde, installation, à propos
// ======================================================================
async function renderSettings() {
  $('#pageTitle').textContent = 'Réglages';
  const all = db.all();
  const seenMovies = all.filter((i) => i.status === 'seen' && i.type === 'movie');
  const seenShows = all.filter((i) => i.status === 'seen' && i.type === 'tv');
  const towatch = all.filter((i) => i.status === 'towatch');
  const hours = Math.round(seenMovies.reduce((s, i) => s + (i.runtime || 0), 0) / 60);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;

  view.innerHTML = `
    <div class="big-links">
      <a class="big-link" href="#/perso"><i>🎨</i><div><b>Personnaliser l’appli</b><span>Couleurs, affiches, accueil, onglets, rubriques</span></div></a>
      <a class="big-link" href="#/gouts"><i>✨</i><div><b>Mon profil de goûts</b><span>Ce que l’appli a compris, et comment l’ajuster</span></div></a>
    </div>
    <div class="panel">
      <h3>Application</h3>
      <p>Version ${APP_VERSION}. Si une nouveauté vient d’être publiée, touchez ce bouton pour la récupérer.</p>
      <button class="btn block" id="updateBtn">Mettre à jour l’appli</button>
    </div>

    <div class="panel">
      <h3>Synchronisation entre appareils</h3>
      <div id="syncBox"><div class="spinner"></div></div>
    </div>

    <div class="panel">
      <h3>Notifications</h3>
      <div id="notifBox"><div class="spinner"></div></div>
    </div>

    ${platformsPanelHTML()}

    <div class="panel">
      <h3>Ma base</h3>
      <div class="stats">
        <div class="stat"><b>${seenMovies.length}</b><span>films vus</span></div>
        <div class="stat"><b>${seenShows.length}</b><span>séries vues</span></div>
        <div class="stat"><b>${towatch.length}</b><span>titres à voir</span></div>
        <div class="stat"><b>${hours}</b><span>heures de films</span></div>
      </div>
    </div>

    <div class="panel">
      <h3>Sauvegarde</h3>
      <p>Vos données sont enregistrées sur cet appareil. Exportez-les régulièrement (par exemple dans Fichiers ou iCloud Drive) pour ne rien perdre, ou pour les transférer sur un autre appareil.</p>
      <div class="actions">
        <button class="btn" id="exportBtn">Exporter ma base (JSON)</button>
        <button class="btn ghost" id="importBtn">Importer une sauvegarde</button>
        <input type="file" id="importFile" accept="application/json,.json" hidden>
      </div>
      <p class="hint mt" style="margin-bottom:0">L’import fusionne avec la base actuelle : rien n’est effacé.</p>
    </div>

    <div class="panel">
      <h3>Import en lot</h3>
      <p>Collez une liste de titres (un par ligne) : chaque titre est cherché dans TMDB, vous validez, puis tout est ajouté d’un coup.</p>
      <a class="btn ghost block" href="#/import">Importer une liste de titres</a>
    </div>

    <div class="panel">
      <h3>Mise à jour des infos</h3>
      <p>Les séries se mettent à jour toutes seules (dates des prochains épisodes). Vous pouvez aussi tout actualiser d’un coup.</p>
      <button class="btn ghost block" id="refreshAll">Actualiser toutes les fiches (${all.length})</button>
    </div>

    ${isStandalone ? '' : `<div class="panel" id="androidInstall" ${installPrompt ? '' : 'hidden'}>
      <h3>Installer sur Android</h3>
      <p>Ajoute MyMovies comme une vraie appli (écran d’accueil et liste des applis).</p>
      <button class="btn block" id="installBtn">Installer l’appli</button>
    </div>`}

    ${isStandalone ? '' : `<div class="panel">
      <h3>Installer sur iPhone / iPad</h3>
      <ol>
        <li>Ouvrez ce site dans <b>Safari</b>.</li>
        <li>Touchez le bouton <b>Partager</b> (carré avec une flèche vers le haut).</li>
        <li>Choisissez <b>« Sur l’écran d’accueil »</b>, puis <b>Ajouter</b>.</li>
      </ol>
    </div>`}

    <div class="panel">
      <h3>Notes IMDb et Rotten Tomatoes</h3>
      <p id="omdbStatus"><span class="status-dot"></span>Vérification…</p>
    </div>

    <div class="panel">
      <h3>À propos</h3>
      <p>MyMovies utilise l’API de TMDB pour les affiches, résumés, acteurs et notes.</p>
      <p><a href="https://www.themoviedb.org" target="_blank" rel="noopener"><img src="https://www.themoviedb.org/assets/2/v4/logos/v2/blue_short-8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c.svg" alt="TMDB" style="height:14px"></a></p>
      <p style="margin:0">This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
    </div>

    <div class="panel">
      <h3>Zone sensible</h3>
      <button class="btn danger block" id="wipeBtn">Effacer toute ma base</button>
    </div>
    <p class="source">MyMovies · version ${APP_VERSION}</p>`;

  $('#updateBtn').onclick = updateApp;
  bindPlatformsPanel();
  if ($('#installBtn')) $('#installBtn').onclick = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const r = await installPrompt.userChoice.catch(() => null);
    installPrompt = null;
    $('#androidInstall').hidden = true;
    if (r?.outcome === 'accepted') toast('Installation en cours… regardez dans la liste de vos applis');
  };
  setupSyncPanel();
  $('#exportBtn').onclick = exportBase;
  $('#importBtn').onclick = () => $('#importFile').click();
  $('#importFile').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const text = await f.text();
      const r = await db.importJSON(text, 'merge');
      cfg.importAll(JSON.parse(text).settings);
      toast(`${r.written} titre${r.written > 1 ? 's' : ''} importé${r.written > 1 ? 's' : ''}`);
      renderSettings();
    } catch (err) { toast('Import impossible : ' + err.message); }
  };
  $('#refreshAll').onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    let done = 0;
    const list = db.all();
    await pool(list, 4, async (it) => { await refreshItem(it); b.textContent = `Actualisation… ${++done}/${list.length}`; });
    toast('Toutes les fiches sont à jour');
    b.disabled = false;
    b.textContent = `Actualiser toutes les fiches (${list.length})`;
  };
  $('#wipeBtn').onclick = async () => {
    if (!confirm('Effacer tous vos films et séries de cet appareil ?\nPensez à exporter une sauvegarde avant. Si la synchro est activée, vos titres reviendront à la prochaine synchro.')) return;
    await db.clear();
    toast('Base effacée');
    renderSettings();
  };

  fetch('/api/omdb').then((r) => r.json()).then((d) => {
    $('#omdbStatus').innerHTML = d.enabled
      ? '<span class="status-dot on"></span>Activées : les notes IMDb, Rotten Tomatoes et Metacritic s’affichent sur les fiches.'
      : '<span class="status-dot"></span>Pas encore activées. Il suffira d’ajouter une clé OMDB_API_KEY sur Vercel.';
  }).catch(() => { $('#omdbStatus').textContent = 'Statut indisponible hors ligne.'; });
}

async function updateApp() {
  const btn = $('#updateBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner inline"></span> Mise à jour…';
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.update();
    // Vide le cache des fichiers de l'appli (pas celui des affiches) puis recharge.
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('mymovies-v')).map((k) => caches.delete(k)));
  } catch {}
  sessionStorage.setItem('mm-updated', '1');
  location.reload();
}

async function exportBase() {
  const json = db.exportJSON({ settings: cfg.exportAll() });
  const name = `mymovies-${today()}.json`;
  const file = new File([json], name, { type: 'application/json' });
  // Sur iPhone/iPad : menu de partage (Enregistrer dans Fichiers, AirDrop, mail…)
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Sauvegarde MyMovies' }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast('Sauvegarde téléchargée');
}

// ======================================================================
// Synchronisation entre appareils (/api/sync, Upstash Redis)
// ======================================================================
const sync = {
  key: localStorage.getItem('mm-sync-key') || '',
  last: Number(localStorage.getItem('mm-sync-last') || 0),
  busy: false,
  error: '',
};

async function hashCode(code) {
  const data = new TextEncoder().encode('mymovies:' + code.trim().toLowerCase());
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function syncNow({ quiet = true } = {}) {
  if (!sync.key || sync.busy || !navigator.onLine) return false;
  sync.busy = true;
  const tomb = db.tombstones();
  const ids = [...db.dirty()];
  const changes = ids.map((id) => db.get(id) || (tomb[id] ? { id, deleted: true, updatedAt: tomb[id] } : null)).filter(Boolean);
  const settings = cfg.changes();
  try {
    const r = await fetch('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: sync.key, changes, settings }) });
    const d = await r.json();
    if (!r.ok || !d.enabled) throw new Error(d.error || 'Synchro non activée sur le serveur');
    db.clearDirty(ids);
    // « settings » absent : serveur pas encore à jour, on renverra plus tard.
    if (d.settings) { cfg.sent(settings); cfg.applyRemote(d.settings); }
    const n = await db.applyRemote(d.items || []);
    sync.last = Date.now();
    sync.error = '';
    localStorage.setItem('mm-sync-last', String(sync.last));
    if (!quiet) toast(n ? `Synchronisé : ${n} changement${n > 1 ? 's' : ''} reçu${n > 1 ? 's' : ''}` : 'Synchronisé ✓');
    return true;
  } catch (e) {
    sync.error = e.message;
    if (!quiet) toast('Synchro impossible : ' + e.message);
    return false;
  } finally {
    sync.busy = false;
    if (currentRoute === 'reglages') paintSyncPanel?.();
  }
}

const autoSync = debounce(() => {
  if (sync.busy) return autoSync();
  if (db.dirty().size || cfg.hasChanges()) syncNow();
}, 2500);
db.onChange(autoSync);
cfg.onChange(autoSync);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
window.addEventListener('online', () => syncNow());

let paintSyncPanel = null;
function setupSyncPanel() {
  const box = $('#syncBox');
  if (!box) return;
  let serverOn = null;
  paintSyncPanel = () => {
    if (!$('#syncBox')) return;
    if (serverOn === false) {
      box.innerHTML = `<p>La synchronisation n’est pas encore activée sur Vercel. Pour l’activer (gratuit, une seule fois) :</p>
        <ol><li>Sur vercel.com, ouvrez le projet <b>mymovies</b>, onglet <b>Storage</b>.</li>
        <li>Choisissez <b>Redis</b> (offre gratuite), créez la base et reliez-la au projet.</li>
        <li>Revenez ici et touchez « Mettre à jour l’appli ».</li></ol>`;
      return;
    }
    if (!sync.key) {
      box.innerHTML = `<p>Choisissez un code secret (au moins 8 caractères) et saisissez le même sur chaque appareil : iPad, téléphone, Safari… Vos listes, votre personnalisation et vos goûts seront partagés automatiquement.</p>
        <input type="password" id="syncCode" placeholder="Code de synchro" autocomplete="off" style="width:100%;height:44px;border-radius:12px;border:1px solid var(--line);background:var(--bg2);padding:0 12px;font-size:16px">
        <button class="btn block mt" id="syncOn">Activer la synchro</button>`;
      $('#syncOn').onclick = async () => {
        const code = $('#syncCode').value;
        if (code.trim().length < 8) { toast('Le code doit faire au moins 8 caractères'); return; }
        sync.key = await hashCode(code);
        localStorage.setItem('mm-sync-key', sync.key);
        db.markAllDirty();
        cfg.markAllDirty();
        const ok = await syncNow({ quiet: false });
        if (!ok) { sync.key = ''; localStorage.removeItem('mm-sync-key'); }
        paintSyncPanel();
      };
      return;
    }
    const when = sync.last ? new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' }).format(sync.last) : 'jamais';
    box.innerHTML = `<p><span class="status-dot ${sync.error ? '' : 'on'}"></span>${sync.error ? 'Erreur : ' + esc(sync.error) : 'Synchro activée'} · dernière synchro : ${when}</p>
      <div class="actions"><button class="btn ghost" id="syncBtn">Synchroniser maintenant</button>
      <button class="btn danger" id="syncOff">Désactiver sur cet appareil</button></div>`;
    $('#syncBtn').onclick = (e) => { e.currentTarget.disabled = true; syncNow({ quiet: false }); };
    $('#syncOff').onclick = () => {
      if (!confirm('Désactiver la synchro sur cet appareil ? Vos titres restent sur l’appareil.')) return;
      sync.key = ''; localStorage.removeItem('mm-sync-key'); paintSyncPanel();
    };
  };
  paintSyncPanel();
  fetch('/api/sync').then((r) => r.json()).then((d) => { serverOn = !!d.enabled; paintSyncPanel(); }).catch(() => {});
  const paintBoth = paintSyncPanel;
  paintSyncPanel = () => { paintBoth(); paintNotifPanel(); };
  paintNotifPanel();
}

// ======================================================================
// Démarrage
// ======================================================================
(async function start() {
  try { await db.load(); }
  catch (e) { view.innerHTML = '<div class="error">Stockage indisponible sur ce navigateur (navigation privée ?).</div>'; return; }
  cfg.applyLook();
  applyTabs();
  // Nouvelle ouverture de l'appli (pas un simple rechargement) : page d'accueil et tris choisis.
  // Les applis déjà installées s'ouvrent toujours sur « #/vu », d'où ce cas particulier.
  if (!sessionStorage.getItem('mm-open')) {
    sessionStorage.setItem('mm-open', '1');
    applyListDefaults();
    if (['', '#', '#/', '#/vu'].includes(location.hash)) history.replaceState(history.state, '', homeHash());
  }
  route();
  syncNow();
  if (sessionStorage.getItem('mm-updated')) { sessionStorage.removeItem('mm-updated'); toast(`Appli à jour (version ${APP_VERSION})`); }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').then((reg) => reg.update()).catch(() => {});
  }
})();

// ======================================================================
// Import en lot : une liste de titres → recherche TMDB → validation → ajout
// Format d'une ligne : « Titre [année] »  (facultatif : « // texte d'origine »,
// et un « ? » au début pour signaler un titre incertain à vérifier)
// ======================================================================
const simKey = (s) => norm(s).replace(/[^a-z0-9]+/g, ' ').trim();
function similarity(a, b) {
  a = simKey(a); b = simKey(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const grams = (s) => { const g = new Map(); const t = ` ${s} `; for (let i = 0; i < t.length - 1; i++) { const k = t.slice(i, i + 2); g.set(k, (g.get(k) || 0) + 1); } return g; };
  const ga = grams(a), gb = grams(b);
  let inter = 0, na = 0, nb = 0;
  for (const v of ga.values()) na += v;
  for (const v of gb.values()) nb += v;
  for (const [k, v] of ga) inter += Math.min(v, gb.get(k) || 0);
  return (2 * inter) / (na + nb);
}

function parseLine(raw) {
  let [q, said = ''] = raw.split('//').map((x) => x.trim());
  const doubtful = q.startsWith('?');
  q = q.replace(/^\?\s*/, '');
  let year = '';
  const m = q.match(/^(.+?)[\s(]+((?:19|20)\d{2})\)?$/);
  if (m) { q = m[1].trim(); year = m[2]; }
  return { raw, query: q, year, said, doubtful };
}

async function matchLine(type, line) {
  const p = { query: line.query };
  let res = [];
  if (line.year) {
    try { res = await tmdbSearchYear(type, line.query, line.year); } catch {}
  }
  if (!res.length) res = await search(type, line.query);
  if (!res.length) {
    // Titre déformé (dictée) : on réessaie avec moins de mots.
    const words = line.query.split(/\s+/).filter(Boolean);
    const tries = [];
    if (words.length > 2) tries.push(words.slice(1).join(' '), words.slice(0, -1).join(' '));
    tries.push(...words.filter((w) => w.length > 4));
    for (const t of tries) {
      try { res = await search(type, t); } catch { res = []; }
      if (res.length) break;
    }
  }
  const scored = res.slice(0, 10).map((r, rank) => {
    const sim = Math.max(similarity(line.query, r.title), similarity(line.query, r.originalTitle || ''));
    const yearBonus = line.year && r.year === line.year ? 0.15 : 0;
    return { ...r, sim, score: sim + yearBonus + 0.08 / (rank + 1) };
  }).sort((a, b) => b.score - a.score);
  return scored;
}

async function tmdbSearchYear(type, query, year) {
  const d = await tmdb(`/search/${type}`, type === 'movie' ? { query, year } : { query, first_air_date_year: year });
  return (d.results || []).map((r) => ({
    tmdbId: r.id, type, title: r.title || r.name, originalTitle: r.original_title || r.original_name,
    year: (r.release_date || r.first_air_date || '').slice(0, 4), poster: r.poster_path, rating: r.vote_average,
  }));
}

function renderImport(params) {
  $('#pageTitle').textContent = 'Import en lot';
  const st = {
    type: params.get('t') === 'tv' ? 'tv' : 'movie',
    status: ['seen', 'towatch'].includes(params.get('s')) ? params.get('s') : '',
    text: params.get('l') || '',
    rows: [],
  };

  view.innerHTML = `
    <div class="panel">
      <div class="field"><label>Type</label>
        <div class="seg big" id="impType"><button data-v="movie">🎬 Films</button><button data-v="tv">📺 Séries</button></div></div>
      <div class="field"><label>Ajouter dans</label>
        <div class="seg big" id="impStatus"><button data-v="seen">✓ Vu</button><button data-v="towatch">À voir</button></div></div>
      <div class="field"><label>Titres, un par ligne</label>
        <textarea id="impText" rows="8" placeholder="Inception&#10;Le Menu 2022&#10;Donnie Darko">${esc(st.text)}</textarea>
        ${SpeechRec ? `<button class="btn ghost block mt" id="impMic" type="button">🎤 Dicter des titres</button>
        <p class="hint" style="margin:6px 0 0">Marquez une petite pause entre chaque titre (ou dites « virgule »). Touchez à nouveau pour arrêter.</p>` : ''}
        <p class="hint" style="margin:6px 0 0">Ajoutez l’année à la fin pour lever un doute (ex. « Ghost Rider 2007 »).</p></div>
      <button class="btn block" id="impSearch">Chercher dans TMDB</button>
    </div>
    <div id="impSummary" class="count"></div>
    <ul class="imp" id="impRows"></ul>
    <div class="imp-bar" id="impBar" hidden><button class="btn block" id="impAdd"></button></div>`;

  const paintSegs = () => {
    $$('#impType button').forEach((b) => b.classList.toggle('on', b.dataset.v === st.type));
    $$('#impStatus button').forEach((b) => b.classList.toggle('on', b.dataset.v === st.status));
    paintBar();
  };
  $$('#impType button').forEach((b) => b.onclick = () => { if (st.type !== b.dataset.v) { st.type = b.dataset.v; paintSegs(); if (st.rows.length) runSearch(); } });
  $$('#impStatus button').forEach((b) => b.onclick = () => { st.status = b.dataset.v; paintSegs(); });

  const label = { ok: 'Trouvé', check: 'À vérifier', none: 'Introuvable', dup: 'Déjà dans ma base', skip: 'Ignoré' };

  function rowHTML(r, k) {
    const m = r.match;
    const state = r.state;
    return `<li class="imp-row ${state}" data-k="${k}">
      <label class="imp-main">
        <input type="checkbox" ${r.checked ? 'checked' : ''} ${!m || state === 'dup' ? 'disabled' : ''}>
        <div class="thumb">${m?.poster ? `<img src="${img(m.poster, 'w92')}" alt="" loading="lazy">` : ''}</div>
        <div class="info">
          ${m ? `<b>${esc(m.title)}${m.year ? ` (${m.year})` : ''}</b>${m.originalTitle && m.originalTitle !== m.title ? `<span>${esc(m.originalTitle)}</span>` : ''}` : `<b class="muted">Aucune correspondance</b>`}
          <span>Votre ligne : « ${esc(r.line.said || r.line.raw)} »</span>
          <span class="tag ${state}">${label[state]}</span>
        </div>
      </label>
      <button class="textbtn imp-change">${r.open ? 'Fermer' : 'Changer'}</button>
      ${r.open ? `<div class="imp-alt">
        <div class="row"><input type="search" class="imp-q" value="${esc(r.line.query)}" style="flex:1;height:38px;border-radius:10px;border:1px solid var(--line);background:var(--bg2);padding:0 10px;font-size:16px">
          <button class="btn small imp-research">Chercher</button></div>
        <ul class="results">${(r.alts || []).slice(0, 8).map((a, j) => `<li><button class="pick imp-pick" data-j="${j}">
          <div class="thumb">${a.poster ? `<img src="${img(a.poster, 'w92')}" alt="" loading="lazy">` : ''}</div>
          <div class="info"><b>${esc(a.title)}</b><span>${esc([a.year, a.originalTitle !== a.title ? a.originalTitle : ''].filter(Boolean).join(' · '))}</span></div></button></li>`).join('') || '<li class="hint">Aucun résultat.</li>'}</ul>
        <button class="btn ghost small imp-skip">Ignorer cette ligne</button>
      </div>` : ''}
    </li>`;
  }

  function paintRows() {
    if (!$('#impRows')) return;
    $('#impRows').innerHTML = st.rows.map(rowHTML).join('');
    const c = (s) => st.rows.filter((r) => r.state === s).length;
    $('#impSummary').textContent = st.rows.length
      ? `${st.rows.length} lignes · ${c('ok')} trouvées · ${c('check')} à vérifier · ${c('none')} introuvables${c('dup') ? ` · ${c('dup')} déjà dans la base` : ''}`
      : '';
    paintBar();
  }

  function paintBar() {
    const n = st.rows.filter((r) => r.checked && r.match).length;
    const bar = $('#impBar'), btn = $('#impAdd');
    if (!bar) return;
    bar.hidden = !st.rows.length;
    btn.disabled = !n || !st.status;
    btn.textContent = !st.status ? 'Choisissez « Vu » ou « À voir » en haut'
      : `Ajouter ${n} titre${n > 1 ? 's' : ''} dans « ${st.status === 'seen' ? 'Vu' : 'À voir'} »`;
  }

  function setMatch(r, m, state) {
    r.match = m;
    const dup = m && db.has(db.keyOf(st.type, m.tmdbId));
    r.state = !m ? 'none' : dup ? 'dup' : state;
    r.checked = r.state === 'ok';
  }

  async function runSearch() {
    const lines = $('#impText').value.split('\n').map((x) => x.trim()).filter(Boolean).map(parseLine);
    if (!lines.length) { toast('Ajoutez au moins un titre'); return; }
    st.rows = lines.map((line) => ({ line, state: 'none', match: null, alts: [], checked: false, open: false }));
    const btn = $('#impSearch');
    btn.disabled = true;
    let done = 0;
    $('#impRows').innerHTML = '';
    await pool(st.rows, 3, async (r) => {
      try {
        const alts = await matchLine(st.type, r.line);
        r.alts = alts;
        const best = alts[0];
        const sure = best && best.sim >= 0.8 && !r.line.doubtful && !(alts[1] && alts[1].sim >= 0.95 && !r.line.year);
        setMatch(r, best || null, sure ? 'ok' : 'check');
      } catch (e) { r.state = 'none'; }
      btn.textContent = `Recherche… ${++done}/${st.rows.length}`;
    });
    btn.disabled = false;
    btn.textContent = 'Relancer la recherche';
    paintRows();
  }

  $('#impSearch').onclick = runSearch;
  if ($('#impMic')) bindDictation($('#impMic'), $('#impText'));

  $('#impRows').addEventListener('click', async (e) => {
    const li = e.target.closest('.imp-row');
    if (!li) return;
    const r = st.rows[Number(li.dataset.k)];
    if (e.target.matches('input[type=checkbox]')) { r.checked = e.target.checked; paintBar(); return; }
    if (e.target.closest('.imp-change')) { r.open = !r.open; paintRows(); return; }
    if (e.target.closest('.imp-skip')) { r.match = null; r.state = 'skip'; r.checked = false; r.open = false; paintRows(); return; }
    const pick = e.target.closest('.imp-pick');
    if (pick) { setMatch(r, r.alts[Number(pick.dataset.j)], 'ok'); if (r.state === 'ok') r.checked = true; r.open = false; paintRows(); return; }
    if (e.target.closest('.imp-research')) {
      const q = li.querySelector('.imp-q').value.trim();
      if (!q) return;
      r.line = { ...parseLine(q), said: r.line.said || r.line.raw };
      try { r.alts = await matchLine(st.type, r.line); } catch { r.alts = []; }
      paintRows();
    }
  });
  $('#impRows').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('.imp-q')) { e.preventDefault(); e.target.closest('.imp-row').querySelector('.imp-research').click(); }
  });

  $('#impAdd').onclick = async (e) => {
    const btn = e.currentTarget;
    const todo = st.rows.filter((r) => r.checked && r.match);
    if (!todo.length || !st.status) return;
    btn.disabled = true;
    let done = 0, failed = 0;
    await pool(todo, 3, async (r) => {
      try { await addTitle(st.type, r.match.tmdbId, { status: st.status }); r.state = 'dup'; r.checked = false; }
      catch { failed++; }
      btn.textContent = `Ajout… ${++done}/${todo.length}`;
    });
    paintRows();
    toast(`${todo.length - failed} titre${todo.length - failed > 1 ? 's' : ''} ajouté${todo.length - failed > 1 ? 's' : ''}${failed ? ` · ${failed} en échec` : ''}`);
  };

  paintSegs();
  if (st.text) runSearch();
}
