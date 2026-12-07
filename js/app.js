import * as db from './db.js';
import { img, search, details, recommendations, person, omdb, tmdb } from './tmdb.js';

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

function starsHTML(value = 0, { readonly = false, name = 'rating' } = {}) {
  let h = `<div class="stars${readonly ? ' ro' : ''}" data-name="${name}" data-value="${value || 0}">`;
  for (let i = 1; i <= 5; i++) {
    h += readonly
      ? `<span class="${i <= value ? 'on' : ''}">${ICON.star}</span>`
      : `<button type="button" data-v="${i}" class="${i <= value ? 'on' : ''}" aria-label="${i} étoile${i > 1 ? 's' : ''}">${ICON.star}</button>`;
  }
  return h + '</div>';
}

// Branche le comportement « toucher une étoile » ; retoucher la même étoile efface la note.
function bindStars(root, onChange) {
  $$('.stars:not(.ro)', root).forEach((el) => {
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      let v = Number(b.dataset.v);
      if (v === Number(el.dataset.value)) v = 0;
      el.dataset.value = v;
      $$('button', el).forEach((x) => x.classList.toggle('on', Number(x.dataset.v) <= v));
      onChange?.(v);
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

const APP_VERSION = '1.5';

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
  };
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
const TABS = { vu: 'Vu', 'a-voir': 'À voir', sorties: 'Prochaines sorties', 'pour-moi': 'Suggestions pour moi' };
let currentRoute = '';
let navDepth = 0;

function route() {
  const full = location.hash.replace(/^#\/?/, '') || 'vu';
  const qi = full.indexOf('?');
  const hash = qi < 0 ? full : full.slice(0, qi);
  const params = new URLSearchParams(qi < 0 ? '' : full.slice(qi + 1));
  const [name, ...args] = hash.split('/');
  currentRoute = name;
  const isTab = name in TABS;
  $$('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === name));
  $('#backBtn').hidden = isTab;
  $('#settingsBtn').hidden = !isTab;
  $('#addBtn').hidden = name === 'reglages' || name === 'import';
  $('#pageTitle').textContent = TABS[name] || '';
  window.scrollTo(0, 0);
  view.innerHTML = '';

  switch (name) {
    case 'vu': return renderList('seen');
    case 'a-voir': return renderList('towatch');
    case 'sorties': return renderUpcoming();
    case 'pour-moi': return renderSuggestions();
    case 'fiche': return renderDetail(args[0], Number(args[1]));
    case 'personne': return renderPerson(Number(args[0]));
    case 'reglages': return renderSettings();
    case 'import': return renderImport(params);
    default: location.hash = '#/vu';
  }
}

window.addEventListener('hashchange', () => { navDepth++; route(); });
$('#backBtn').addEventListener('click', () => {
  if (navDepth > 0 && history.length > 1) history.back();
  else location.hash = '#/vu';
});

// Ré-affiche la vue courante quand la base change (sauf fiches, gérées localement).
db.onChange(debounce(() => {
  if (currentRoute === 'vu' || currentRoute === 'a-voir') updateGrid?.();
}, 50));

// ======================================================================
// Listes « Vu » et « À voir »
// ======================================================================
let updateGrid = null;

const SORTS = {
  added: { label: "Date d'ajout", key: (i) => i.addedAt || 0, dir: 'desc' },
  watched: { label: 'Date de visionnage', key: (i) => i.watchedAt || '', dir: 'desc', only: 'seen' },
  title: { label: 'Titre', key: (i) => norm(i.title), dir: 'asc' },
  year: { label: 'Année', key: (i) => i.releaseDate || i.year || '', dir: 'desc' },
  mine: { label: 'Ma note', key: (i) => i.myRating || 0, dir: 'desc' },
  tmdb: { label: 'Note TMDB', key: (i) => i.tmdbRating || 0, dir: 'desc' },
  next: { label: 'Prochain épisode', key: (i) => i.nextEpisode?.date || '9999', dir: 'asc' },
};

const VIEW_ICONS = {
  grid: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="9" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/><rect x="14" y="15" width="7" height="6" rx="1.5"/></svg>',
  list: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="4" height="5" rx="1"/><rect x="3" y="15" width="4" height="5" rx="1"/><path d="M10 6h11M10 9h7M10 17h11M10 20h7"/></svg>',
  flow: '<svg viewBox="0 0 24 24"><rect x="8" y="4" width="8" height="16" rx="1.5"/><path d="M5 6.5v11M2 8v8M19 6.5v11M22 8v8"/></svg>',
  filter: '<svg viewBox="0 0 24 24"><path d="M3 5h18M6 12h12M10 19h4"/></svg>',
};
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
        </div>
      </div>
    </div>
    <div class="lib" id="lib">
      <div class="aside-backdrop" id="asideBd"></div>
      <aside class="aside" id="aside">
        <div class="aside-head"><b>Trier et filtrer</b><button class="textbtn" id="asideClose">OK</button></div>
        <h4>Trier par</h4>
        <div class="opts" id="sortOpts">${sortOpts.map(([k, s]) => `<button data-v="${k}">${s.label}</button>`).join('')}</div>
        <button class="btn ghost small mt" id="dirBtn" style="width:100%"></button>
        <h4>Ma note</h4>
        <div class="opts" id="rateOpts">${RATING_FILTERS.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div>
        <h4>Genre</h4>
        <div class="opts" id="genreOpts"></div>
        <h4>Époque</h4>
        <div class="opts" id="decadeOpts"></div>
        <button class="btn ghost small mt" id="resetFilt" style="width:100%">Effacer les filtres</button>
      </aside>
      <div class="lib-main">
        <div class="count" id="count"></div>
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
      const r = ka < kb ? -1 : ka > kb ? 1 : 0;
      return p.dir === 'asc' ? r : -r;
    });

    const activeFilters = [p.genre, p.decade, p.rating].filter(Boolean).length;
    $('#filtDot').hidden = !activeFilters;

    const total = base.length;
    const peopleHint = matchedPeople.size ? ` · avec ${[...matchedPeople].slice(0, 3).join(', ')}` : '';
    $('#count').textContent = total ? `${list.length} titre${list.length > 1 ? 's' : ''}${list.length !== total ? ` sur ${total}` : ''} · tri : ${s.label.toLowerCase()}${peopleHint}` : '';

    const wrap = $('#gridWrap');
    if (!total) {
      wrap.innerHTML = status === 'seen'
        ? emptyHTML('🎬', 'Aucun titre vu pour l’instant', 'Touchez le bouton + pour ajouter un film ou une série que vous avez déjà vu.')
        : emptyHTML('🍿', 'Votre liste à voir est vide', 'Touchez + pour noter un film ou une série à voir, ou piochez dans l’onglet « Pour moi ».');
      return;
    }
    if (!list.length) { wrap.innerHTML = emptyHTML('🔎', 'Aucun résultat', 'Essayez un autre mot, ou retirez un filtre.'); return; }
    if (p.view === 'list') wrap.innerHTML = `<div class="rows">${list.map(rowItemHTML).join('')}</div>`;
    else if (p.view === 'flow') renderFlow(wrap, list);
    else wrap.innerHTML = `<div class="grid">${list.map(cardHTML).join('')}</div>`;
  };
  updateGrid = paint;

  q.addEventListener('input', debounce(() => { p.q = q.value; qClear.hidden = !q.value; paint(); }, 120));
  qClear.addEventListener('click', () => { q.value = ''; p.q = ''; qClear.hidden = true; paint(); q.focus(); });
  $('#typeSeg').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.type = b.dataset.v; paint(); } };
  $('#viewSeg').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.view = b.dataset.v; paint(); } };
  $('#sortOpts').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.sort = b.dataset.v; p.dir = SORTS[p.sort].dir; paint(); } };
  $('#rateOpts').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.rating = b.dataset.v; paint(); } };
  $('#genreOpts').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.genre = b.dataset.v; paint(); } };
  $('#decadeOpts').onclick = (e) => { const b = e.target.closest('button'); if (b) { p.decade = b.dataset.v; paint(); } };
  $('#dirBtn').onclick = () => { p.dir = p.dir === 'asc' ? 'desc' : 'asc'; paint(); };
  $('#resetFilt').onclick = () => { p.genre = ''; p.decade = ''; p.rating = ''; paint(); };
  paint();

  backgroundRefresh(db.all().filter((i) => i.status === status && i.type === 'tv'));
}

function rowItemHTML(i) {
  const meta = [i.year, typeLabel(i.type), i.type === 'tv' ? (i.seasons ? `${i.seasons} saison${i.seasons > 1 ? 's' : ''}` : '') : runtime(i.runtime)].filter(Boolean).join(' · ');
  const next = i.type === 'tv' && i.nextEpisode?.date && daysUntil(i.nextEpisode.date) >= 0
    ? `<span class="pill">S${i.nextEpisode.season}E${i.nextEpisode.episode} · ${fmtDate(i.nextEpisode.date, { day: 'numeric', month: 'short' })}</span>` : '';
  return `<a class="rowitem" href="#/fiche/${i.type}/${i.tmdbId}">
    <div class="poster">${i.poster ? `<img src="${img(i.poster, 'w154')}" alt="" loading="lazy" decoding="async">` : `<div class="ph">${esc(i.title)}</div>`}</div>
    <div class="ri">
      <b>${esc(i.title)}</b>
      <span>${esc(meta)}</span>
      <span class="g">${esc((i.genres || []).slice(0, 3).join(', '))}</span>
      <div class="rr">${i.myRating ? starsHTML(i.myRating, { readonly: true }) : '<span class="muted">Pas noté</span>'}
        ${i.tmdbRating ? `<span class="tm">TMDB ${i.tmdbRating.toFixed(1)}</span>` : ''}${next}</div>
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
  let current = -1;
  const update = () => {
    if (!flow.isConnected) { window.removeEventListener('resize', update); return; }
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
      info.innerHTML = `<b>${esc(it.title)}</b><span>${esc([it.year, typeLabel(it.type), (it.genres || []).slice(0, 2).join(', ')].filter(Boolean).join(' · '))}</span>
        <div>${it.myRating ? starsHTML(it.myRating, { readonly: true }) : ''}${it.tmdbRating ? ` <span class="tm">TMDB ${it.tmdbRating.toFixed(1)}</span>` : ''}</div>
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

let refreshing = false;
async function backgroundRefresh(list) {
  if (refreshing || !navigator.onLine) return;
  const stale = list.filter(isStale);
  if (!stale.length) return;
  refreshing = true;
  try { await pool(stale, 3, refreshItem); } finally { refreshing = false; }
}

function emptyHTML(icon, title, text) {
  return `<div class="empty"><div class="big">${icon}</div><h2>${title}</h2><p>${text}</p></div>`;
}

function cardHTML(i) {
  const sub = [i.year, typeLabel(i.type)].filter(Boolean).join(' · ');
  let badge = '';
  if (i.myRating) badge = `<span class="badge">★ ${i.myRating}</span>`;
  else if (i.tmdbRating) badge = `<span class="badge tmdb">${i.tmdbRating.toFixed(1)}</span>`;
  let next = '';
  if (i.type === 'tv' && i.nextEpisode?.date && daysUntil(i.nextEpisode.date) >= 0 && daysUntil(i.nextEpisode.date) <= 60) {
    next = `<span class="badge next">S${i.nextEpisode.season}E${i.nextEpisode.episode} · ${fmtDate(i.nextEpisode.date, { day: 'numeric', month: 'short' })}</span>`;
  }
  return `<a class="card" href="#/fiche/${i.type}/${i.tmdbId}">
    <div class="poster">${i.poster ? `<img src="${img(i.poster)}" alt="" loading="lazy" decoding="async">` : `<div class="ph">${esc(i.title)}</div>`}${badge}${next}</div>
    <div class="t">${esc(i.title)}</div><div class="s">${esc(sub)}</div></a>`;
}

// Carte pour un titre venant de TMDB (pas forcément dans la base)
function remoteCardHTML(r, extra = '') {
  const inBase = db.get(db.keyOf(r.type, r.tmdbId));
  const sub = [r.year, typeLabel(r.type)].filter(Boolean).join(' · ');
  const badge = inBase ? `<span class="badge left">${inBase.status === 'seen' ? '✓ Vu' : 'À voir'}</span>` : '';
  const rating = r.rating ? `<span class="badge tmdb">${Number(r.rating).toFixed(1)}</span>` : '';
  return `<a class="card" href="#/fiche/${r.type}/${r.tmdbId}">
    <div class="poster">${r.poster ? `<img src="${img(r.poster)}" alt="" loading="lazy" decoding="async">` : `<div class="ph">${esc(r.title)}</div>`}${badge}${rating}</div>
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
        return `<li><button class="pick" data-k="${k}">
          <div class="thumb">${r.poster ? `<img src="${img(r.poster, 'w92')}" alt="" loading="lazy">` : ''}</div>
          <div class="info"><b>${esc(r.title)}</b><span>${esc([r.year, r.originalTitle !== r.title ? r.originalTitle : ''].filter(Boolean).join(' · '))}</span>${lab}<span>${esc(r.overview || '')}</span></div>
        </button></li>`;
      }).join('');
    } catch (e) {
      if (my === seq) box.innerHTML = `<div class="error">Recherche impossible : ${esc(e.message)}</div>`;
    }
  };
  input.addEventListener('input', debounce(doSearch, 350));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); doSearch(); } });
  $('#addResults').addEventListener('click', (e) => {
    const b = e.target.closest('button.pick');
    if (b) renderConfirmStep(addState.results[Number(b.dataset.k)]);
  });
  if (addState.query) doSearch();
  setTimeout(() => input.focus(), 250);
}

function renderConfirmStep(r) {
  const existing = db.get(db.keyOf(r.type, r.tmdbId));
  let status = existing?.status || (currentRoute === 'a-voir' ? 'towatch' : 'seen');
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
  if (!['movie', 'tv'].includes(type) || !tmdbId) { location.hash = '#/vu'; return; }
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
        </div>
      </div>
    </div>

    <div class="ratings" id="ratings">
      ${inBase && it.myRating ? `<div class="rate mine"><b>★ ${it.myRating}/5</b><span>Ma note</span></div>` : ''}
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
      <textarea id="myReview" class="mt" placeholder="Ce que j’en ai pensé… (vous pouvez l’écrire plus tard)">${esc(it.myReview || '')}</textarea>
      <div class="row mt"><label class="muted" for="watchedAt" style="font-size:14px">Vu le</label>
        <input type="date" id="watchedAt" value="${esc(it.watchedAt || '')}" max="${today()}" style="width:auto;flex:1"></div>
    </div>` : ''}

    ${nextHTML}

    <div class="dsec" id="whereSec" hidden></div>
    <div class="dsec" id="trailerSec" hidden></div>
    ${isTv ? '<div class="dsec" id="epSec" hidden></div>' : ''}

    <div class="dsec">
      <h3>Synopsis</h3>
      ${it.tagline ? `<p class="tagline">${esc(it.tagline)}</p>` : ''}
      <p class="overview">${esc(it.overview || 'Pas de résumé disponible.')}</p>
      ${(it.genres || []).length ? `<div class="chips mt">${it.genres.map((g) => `<span class="chip genre">${esc(g)}</span>`).join('')}</div>` : ''}
    </div>

    ${(it.directors || []).length ? `<div class="dsec"><h3>${isTv ? 'Création' : 'Réalisation'}</h3><div class="chips">${people(it.directors)}</div></div>` : ''}

    ${(it.cast || []).length ? `<div class="dsec"><h3>Acteurs principaux</h3><div class="cast">
      ${it.cast.map((c) => `<a class="person" href="#/personne/${c.id}">
        <div class="ph">${c.profile ? `<img src="${img(c.profile, 'w185')}" alt="" loading="lazy">` : initials(c.name)}</div>
        <b>${esc(c.name)}</b><span>${esc(c.character)}</span></a>`).join('')}
    </div></div>` : ''}

    ${isTv && it.networks?.length ? `<div class="dsec"><h3>Diffusion</h3><p style="margin:0">${esc(it.networks.join(', '))}</p></div>` : ''}

    <div class="dsec" id="recoSec"><h3>Si vous avez aimé</h3><div class="spinner"></div></div>

    <div class="dsec actions" style="margin-top:28px">
      <a class="btn ghost" href="https://www.themoviedb.org/${it.type}/${it.tmdbId}" target="_blank" rel="noopener">Voir sur TMDB</a>
      ${it.imdbId ? `<a class="btn ghost" href="https://www.imdb.com/title/${it.imdbId}/" target="_blank" rel="noopener">Voir sur IMDb</a>` : ''}
      ${inBase ? `<button class="btn ghost" id="refreshBtn">Actualiser les infos</button>
      <button class="btn danger" id="deleteBtn">Retirer de ma liste</button>` : ''}
    </div>
    <p class="source">Données et images : <a href="https://www.themoviedb.org" target="_blank" rel="noopener">TMDB</a></p>
  </article>`;

  if (keepScroll) window.scrollTo(0, y);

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
        await db.put(cur);
        toast(cur.status === 'seen' ? 'Déplacé dans « Vu »' : 'Déplacé dans « À voir »');
        paintDetail(cur, true, { keepScroll: true });
      };
    });

    const flash = () => { const t = $('#savedTag'); if (t) { t.classList.add('show'); clearTimeout(flash.t); flash.t = setTimeout(() => t.classList.remove('show'), 1400); } };
    bindStars(view, async (v) => {
      const cur = db.get(it.id); cur.myRating = v; await db.put(cur); flash();
      const r = $('#ratings .rate.mine');
      if (v && r) r.querySelector('b').textContent = `★ ${v}/5`;
      else if (v) $('#ratings').insertAdjacentHTML('afterbegin', `<div class="rate mine"><b>★ ${v}/5</b><span>Ma note</span></div>`);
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
      history.length > 1 ? history.back() : (location.hash = '#/vu');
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
  loadWhere(it);
  loadTrailers(it);
  if (isTv) loadEpisodes(it);

  // --- Recommandations
  recommendations(it.type, it.tmdbId).then((list) => {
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
  const mine = db.all().filter((i) => [...(i.cast || []), ...(i.directors || [])].some((p) => p.id === pid));
  const local = mine.flatMap((i) => [...(i.cast || []), ...(i.directors || [])]).find((p) => p.id === pid);
  $('#pageTitle').textContent = local?.name || '';

  const roleOf = (i) => {
    const r = [];
    if ((i.directors || []).some((p) => p.id === pid)) r.push(i.type === 'tv' ? 'Création' : 'Réalisation');
    const c = (i.cast || []).find((p) => p.id === pid);
    if (c) r.push(c.character ? `Rôle : ${c.character}` : 'Acteur');
    return r.join(' · ');
  };

  const head = (p) => `<div class="phead">
      <div class="ph">${p?.profile ? `<img src="${img(p.profile, 'w185')}" alt="">` : initials(p?.name)}</div>
      <div><h2>${esc(p?.name || '')}</h2><p>${p?.knownFor ? esc(DEPT[p.knownFor] || p.knownFor) : ''}</p>
      <p>${mine.length} titre${mine.length > 1 ? 's' : ''} dans ma base</p></div></div>`;

  const mineHTML = mine.length
    ? `<h3 class="sect">Dans ma base</h3><div class="grid">${mine.sort((a, b) => (b.year || '').localeCompare(a.year || '')).map((i) => cardHTML(i).replace('</a>', `<div class="why">${esc(roleOf(i))}</div></a>`)).join('')}</div>`
    : '';

  view.innerHTML = head(local) + mineHTML + '<div id="filmo"><div class="spinner"></div></div>';

  try {
    const p = await person(pid);
    if (currentRoute !== 'personne') return;
    $('#pageTitle').textContent = p.name;
    view.querySelector('.phead').outerHTML = head(p);
    const bio = p.bio ? `<details class="mt"><summary>Biographie</summary><p class="bio mt">${esc(p.bio)}</p></details>` : '';
    const others = p.works.filter((w) => !db.has(db.keyOf(w.type, w.tmdbId)));
    $('#filmo').innerHTML = bio + (others.length
      ? `<h3 class="sect">Autres titres connus</h3><div class="grid">${others.map((w) => remoteCardHTML(w)).join('')}</div>`
      : '');
  } catch (e) {
    $('#filmo').innerHTML = navigator.onLine ? `<div class="error">Filmographie indisponible : ${esc(e.message)}</div>` : '';
  }
}
const DEPT = { Acting: 'Acteur / actrice', Directing: 'Réalisation', Writing: 'Scénario', Production: 'Production', Sound: 'Musique', Camera: 'Image', Editing: 'Montage' };

// ======================================================================
// Prochaines sorties
// ======================================================================
async function renderUpcoming() {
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
      view.innerHTML = emptyHTML('📅', 'Aucune série suivie', 'Ajoutez des séries (vues ou à voir) : leurs prochains épisodes et nouvelles saisons apparaîtront ici.');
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

    view.innerHTML = `
      ${loading ? '<p class="hint"><span class="spinner inline"></span> Mise à jour des dates…</p>' : ''}
      <h3 class="sect" style="margin-top:4px">À venir</h3>
      ${upcoming.length ? `<div class="agenda">${upcoming.map(ag).join('')}</div>` : '<p class="hint">Aucune date annoncée pour vos séries pour le moment.</p>'}
      ${waiting.length ? `<h3 class="sect">En cours, date non annoncée</h3><div class="agenda">${waiting.map((i) => simple(i, [TV_STATUS[i.tvStatus] || i.tvStatus, i.lastEpisode?.date ? `dernier épisode le ${fmtDate(i.lastEpisode.date)}` : ''].filter(Boolean).join(' · '))).join('')}</div>` : ''}
      ${ended.length ? `<details class="mt" style="margin-top:22px"><summary>Séries terminées ou annulées (${ended.length})</summary><div class="agenda mt">${ended.map((i) => simple(i, `${TV_STATUS[i.tvStatus]}${i.seasons ? ` · ${i.seasons} saison${i.seasons > 1 ? 's' : ''}` : ''}`)).join('')}</div></details>` : ''}
    `;
  };

  const shows = db.all().filter((i) => i.type === 'tv');
  const stale = shows.filter(isStale);
  paint(stale.length > 0 && navigator.onLine);
  if (stale.length && navigator.onLine) {
    await pool(stale, 4, refreshItem);
    if (currentRoute === 'sorties') paint(false);
  }
}

// ======================================================================
// Suggestions
// ======================================================================
const dismissed = new Set(JSON.parse(localStorage.getItem('mm-dismissed') || '[]'));
let sugCache = null;

async function renderSuggestions(force = false) {
  const p = listPrefs('sug');
  view.innerHTML = `
    <div class="row" style="justify-content:space-between;margin-bottom:12px">
      <div class="seg" id="sugSeg"><button data-v="all">Tous</button><button data-v="movie">Films</button><button data-v="tv">Séries</button></div>
      <button class="btn ghost small" id="sugRefresh">Actualiser</button>
    </div>
    <p class="hint" id="sugHint"></p>
    <div id="sugGrid"><div class="spinner"></div></div>`;
  $$('#sugSeg button').forEach((b) => {
    b.classList.toggle('on', b.dataset.v === p.type);
    b.onclick = () => { p.type = b.dataset.v; savePrefs(); $$('#sugSeg button').forEach((x) => x.classList.toggle('on', x === b)); paintSug(); };
  });
  $('#sugRefresh').onclick = () => { sugCache = null; renderSuggestions(true); };

  const all = db.all();
  // Graines : ce que vous avez le mieux noté, sinon vos derniers « vus », sinon vos « à voir »
  let seeds = all.filter((i) => i.status === 'seen' && i.myRating >= 4).sort((a, b) => b.myRating - a.myRating || (b.updatedAt || 0) - (a.updatedAt || 0));
  let why = 'Basé sur les titres que vous avez notés 4 ou 5 étoiles.';
  if (seeds.length < 3) {
    const more = all.filter((i) => i.status === 'seen' && !seeds.includes(i) && !(i.myRating && i.myRating < 3)).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    seeds = seeds.concat(more);
    why = 'Basé sur vos titres vus. Notez-les pour des suggestions plus fines.';
  }
  if (!seeds.length) { seeds = all.filter((i) => i.status === 'towatch'); why = 'Basé sur votre liste à voir.'; }
  seeds = seeds.slice(0, 12);

  const sig = seeds.map((s) => s.id).join(',');
  if (!force && sugCache?.sig === sig) { $('#sugHint').textContent = sugCache.why; paintSug(); return; }

  try {
    let scored;
    if (!seeds.length) {
      const d = await tmdb('/trending/all/week');
      why = 'Votre base est vide : voici les titres populaires de la semaine.';
      scored = (d.results || []).filter((r) => r.media_type === 'movie' || r.media_type === 'tv').map((r) => ({
        tmdbId: r.id, type: r.media_type, title: r.title || r.name, year: (r.release_date || r.first_air_date || '').slice(0, 4),
        poster: r.poster_path, rating: r.vote_average, because: [],
      }));
    } else {
      const lists = await pool(seeds, 4, (s) => recommendations(s.type, s.tmdbId));
      const map = new Map();
      lists.forEach((list, k) => {
        const seed = seeds[k];
        const w = seed.myRating ? seed.myRating / 5 : 0.7;
        (list || []).forEach((r, rank) => {
          const key = db.keyOf(r.type, r.tmdbId);
          if (db.has(key) || !r.poster) return;
          const cur = map.get(key) || { ...r, score: 0, because: [] };
          cur.score += w * (1 / Math.sqrt(rank + 1)) + (r.rating || 0) / 100;
          if (!cur.because.includes(seed.title)) cur.because.push(seed.title);
          map.set(key, cur);
        });
      });
      scored = [...map.values()].sort((a, b) => b.score - a.score);
    }
    sugCache = { sig, why, list: scored };
    if (currentRoute !== 'pour-moi') return;
    $('#sugHint').textContent = why;
    paintSug();
  } catch (e) {
    $('#sugGrid').innerHTML = `<div class="error">Suggestions indisponibles : ${esc(e.message)}</div>`;
  }

  function paintSug() {
    if (!sugCache) return;
    const list = sugCache.list
      .filter((r) => !dismissed.has(db.keyOf(r.type, r.tmdbId)) && !db.has(db.keyOf(r.type, r.tmdbId)))
      .filter((r) => p.type === 'all' || r.type === p.type)
      .slice(0, 40);
    const grid = $('#sugGrid');
    if (!list.length) { grid.innerHTML = emptyHTML('✨', 'Pas de suggestion pour le moment', 'Ajoutez et notez quelques titres pour que je puisse vous proposer des idées.'); return; }
    grid.innerHTML = `<div class="grid">${list.map((r) => remoteCardHTML(r,
      r.because.length ? `<div class="why">Car vous avez aimé ${esc(r.because.slice(0, 2).join(', '))}</div>` : '')
      .replace('<div class="poster">', `<div class="poster"><button class="dismiss" data-dismiss="${db.keyOf(r.type, r.tmdbId)}" aria-label="Pas intéressé">✕</button>`)).join('')}</div>`;
  }

  $('#sugGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-dismiss]');
    if (!b) return;
    e.preventDefault();
    dismissed.add(b.dataset.dismiss);
    localStorage.setItem('mm-dismissed', JSON.stringify([...dismissed]));
    b.closest('.card').remove();
    toast('Suggestion masquée');
  });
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
      const r = await db.importJSON(await f.text(), 'merge');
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
  const json = db.exportJSON();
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
  try {
    const r = await fetch('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: sync.key, changes }) });
    const d = await r.json();
    if (!r.ok || !d.enabled) throw new Error(d.error || 'Synchro non activée sur le serveur');
    db.clearDirty(ids);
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

const autoSync = debounce(() => { if (db.dirty().size) syncNow(); }, 2500);
db.onChange(autoSync);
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
      box.innerHTML = `<p>Choisissez un code secret (au moins 8 caractères) et saisissez le même sur chaque appareil : iPad, téléphone, Safari… Vos listes seront partagées automatiquement.</p>
        <input type="password" id="syncCode" placeholder="Code de synchro" autocomplete="off" style="width:100%;height:44px;border-radius:12px;border:1px solid var(--line);background:var(--bg2);padding:0 12px;font-size:16px">
        <button class="btn block mt" id="syncOn">Activer la synchro</button>`;
      $('#syncOn').onclick = async () => {
        const code = $('#syncCode').value;
        if (code.trim().length < 8) { toast('Le code doit faire au moins 8 caractères'); return; }
        sync.key = await hashCode(code);
        localStorage.setItem('mm-sync-key', sync.key);
        db.markAllDirty();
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
}

// ======================================================================
// Démarrage
// ======================================================================
(async function start() {
  try { await db.load(); }
  catch (e) { view.innerHTML = '<div class="error">Stockage indisponible sur ce navigateur (navigation privée ?).</div>'; return; }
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
