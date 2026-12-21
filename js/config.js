// Personnalisation : réglages de l'appli, enregistrés sur l'appareil et
// partagés entre les appareils par la synchro.
// Chaque réglage est une petite fiche { v: valeur, t: date du changement } :
// à la synchro, c'est toujours le changement le plus récent qui gagne, réglage par réglage.

const KEY = 'mm-config';
const DIRTY = 'mm-config-dirty';
const LOCAL_ONLY = 'mm-config-local'; // « 1 » : l'apparence reste propre à cet appareil

export const TAB_IDS = ['vu', 'a-voir', 'sorties', 'pour-moi', 'bonus'];
export const LOOKS = [['dark', 'Nuit'], ['oled', 'Noir pur'], ['blue', 'Bleu nuit'], ['cinema', 'Cinéma'], ['light', 'Clair'], ['auto', 'Automatique']];
export const ACCENTS = [['amber', 'Ambre'], ['orange', 'Orange'], ['red', 'Rouge'], ['pink', 'Rose'], ['violet', 'Violet'], ['blue', 'Bleu'], ['teal', 'Turquoise'], ['green', 'Vert']];
export const POSTERS = [['s', 'Petites'], ['m', 'Moyennes'], ['l', 'Grandes'], ['xl', 'Géantes']];

// Réglages d'apparence et d'organisation (écran « Personnaliser »)
const DEFAULTS = {
  look: 'dark', accent: 'amber',
  posters: 'm', titles: true, badges: true,
  home: 'vu', tabs: TAB_IDS, tabsOff: [],
  viewSeen: 'last', viewTowatch: 'last', sortSeen: 'last', sortTowatch: 'last',
  quick: true, ficheOff: [], bonusOff: [], sortiesOff: [],
};
// Réglages toujours partagés : profil de goûts et propositions.
// S'y ajoutent des clés libres : « plat:netflix », « no:movie-123 », « adj:genre:Horreur ».
const SHARED = { sugMode: 'balanced' };

const read = (k, def) => { try { return JSON.parse(localStorage.getItem(k)) ?? def; } catch { return def; } };
let doc = read(KEY, null);
const dirty = new Set(read(DIRTY, []));
const listeners = new Set();
const save = () => {
  localStorage.setItem(KEY, JSON.stringify(doc));
  localStorage.setItem(DIRTY, JSON.stringify([...dirty]));
};
const emit = (keys) => { for (const fn of listeners) fn(keys); };

if (!doc) {
  // Première ouverture avec la personnalisation : on reprend les plateformes et
  // les suggestions masquées enregistrées par les versions précédentes.
  doc = {};
  const t = Date.now();
  for (const id of read('mm-platforms', [])) { doc['plat:' + id] = { v: 1, t }; dirty.add('plat:' + id); }
  for (const id of read('mm-dismissed', [])) { doc['no:' + id] = { v: 1, t }; dirty.add('no:' + id); }
  save();
}

export const onChange = (fn) => { listeners.add(fn); };
export const isAppearance = (k) => k in DEFAULTS;
export const localOnly = () => localStorage.getItem(LOCAL_ONLY) === '1';
export function setLocalOnly(on) { on ? localStorage.setItem(LOCAL_ONLY, '1') : localStorage.removeItem(LOCAL_ONLY); }

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function get(k) {
  const v = doc[k]?.v;
  const def = k in DEFAULTS ? DEFAULTS[k] : SHARED[k];
  // Une valeur d'un autre type (donnée abîmée) est ignorée.
  if (v === undefined || v === null || (def !== undefined && (typeof v !== typeof def || Array.isArray(v) !== Array.isArray(def)))) return def;
  return v;
}
export function set(k, v) {
  if (same(get(k), v)) return;
  // Toujours plus récent que la valeur remplacée, même si l'horloge d'un autre appareil avance.
  doc[k] = { v, t: Math.max(Date.now(), (doc[k]?.t || 0) + 1) };
  dirty.add(k);
  save();
  emit([k]);
}
export const toggleIn = (k, id) => { const l = get(k); set(k, l.includes(id) ? l.filter((x) => x !== id) : [...l, id]); };
// Clés libres actives : ids('plat:') → ['netflix', 'canal']
export const ids = (prefix) => Object.keys(doc).filter((k) => k.startsWith(prefix) && doc[k].v).map((k) => k.slice(prefix.length));
export function resetAppearance() { for (const k of Object.keys(DEFAULTS)) set(k, DEFAULTS[k]); }
export const isCustomized = () => Object.keys(DEFAULTS).some((k) => !same(get(k), DEFAULTS[k]));

// ---------- Onglets ----------
export const tabOrder = () => { const o = get('tabs').filter((x) => TAB_IDS.includes(x)); return [...new Set([...o, ...TAB_IDS])]; };
export function visibleTabs() {
  const off = get('tabsOff');
  const on = tabOrder().filter((x) => !off.includes(x));
  return on.length ? on : ['vu'];
}
export const homeTab = () => { const v = visibleTabs(); return v.includes(get('home')) ? get('home') : v[0]; };

// ---------- Synchro ----------
const MAX_BATCH = 500;
export const hasChanges = () => changes().length > 0;
export function changes() {
  const solo = localOnly();
  return [...dirty].filter((k) => doc[k] && !(solo && isAppearance(k))).slice(0, MAX_BATCH).map((k) => ({ k, v: doc[k].v, t: doc[k].t }));
}
// Un réglage modifié pendant l'envoi reste à envoyer.
export function sent(list) { for (const c of list) if (doc[c.k]?.t === c.t) dirty.delete(c.k); save(); }
export function markAllDirty() { for (const k of Object.keys(doc)) dirty.add(k); save(); }
export function applyRemote(list, { all = false } = {}) {
  const solo = !all && localOnly();
  const changed = [];
  for (const r of list || []) {
    if (!r || typeof r.k !== 'string' || !(r.t > 0) || (solo && isAppearance(r.k))) continue;
    if ((doc[r.k]?.t || 0) >= r.t) continue;
    doc[r.k] = { v: r.v, t: r.t };
    dirty.delete(r.k);
    changed.push(r.k);
  }
  if (changed.length) { save(); emit(changed); }
  return changed;
}

// ---------- Sauvegarde ----------
export const exportAll = () => Object.entries(doc).map(([k, x]) => ({ k, v: x.v, t: x.t }));
export function importAll(list) {
  const changed = applyRemote(Array.isArray(list) ? list : [], { all: true });
  changed.forEach((k) => dirty.add(k));
  save();
  return changed.length;
}

// ---------- Application du thème ----------
// Les couleurs elles-mêmes sont dans css/app.css ([data-look], [data-accent]).
// index.html refait ce calcul avant l'affichage, pour éviter un flash de couleur.
const media = window.matchMedia('(prefers-color-scheme: light)');
export function applyLook() {
  const root = document.documentElement;
  const look = get('look');
  root.dataset.look = look === 'auto' ? (media.matches ? 'light' : 'dark') : look;
  root.dataset.accent = get('accent');
  root.dataset.posters = get('posters');
  root.toggleAttribute('data-notitles', !get('titles'));
  root.toggleAttribute('data-nobadges', !get('badges'));
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
}
media.addEventListener?.('change', applyLook);
