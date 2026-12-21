// Stockage local (IndexedDB) : les données restent sur l'appareil.
// Toute la base est aussi gardée en mémoire pour des tris/filtres instantanés.

const DB_NAME = 'mymovies';
const STORE = 'items';
let dbp = null;
const items = new Map();
const listeners = new Set();

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    const out = fn(store);
    t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export async function load() {
  const all = await tx('readonly', (s) => s.getAll());
  items.clear();
  for (const it of all || []) items.set(it.id, it);
  // Demande au navigateur de ne pas effacer les données (si possible).
  try { navigator.storage?.persist?.(); } catch {}
  return all;
}

export const all = () => [...items.values()];
export const get = (id) => items.get(id);
export const has = (id) => items.has(id);
export const keyOf = (type, tmdbId) => `${type}-${tmdbId}`;

export async function put(item) {
  item.updatedAt = Date.now();
  items.set(item.id, item);
  markDirty([item.id]);
  await tx('readwrite', (s) => s.put(item));
  emit();
  return item;
}

export async function putMany(list) {
  for (const it of list) items.set(it.id, it);
  markDirty(list.map((x) => x.id));
  await tx('readwrite', (s) => { for (const it of list) s.put(it); });
  emit();
}

// Titres supprimés (pour propager la suppression aux autres appareils)
const TOMB = 'mm-tombstones';
const DIRTY = 'mm-dirty';
export const dirty = () => new Set(JSON.parse(localStorage.getItem(DIRTY) || '[]'));
const markDirty = (ids) => { const d = dirty(); ids.forEach((i) => d.add(i)); localStorage.setItem(DIRTY, JSON.stringify([...d])); };
export const markAllDirty = () => markDirty([...items.keys(), ...Object.keys(tombstones())]);
export const clearDirty = (ids) => { const d = dirty(); ids.forEach((i) => d.delete(i)); localStorage.setItem(DIRTY, JSON.stringify([...d])); };
export const tombstones = () => JSON.parse(localStorage.getItem(TOMB) || '{}');
const setTomb = (t) => localStorage.setItem(TOMB, JSON.stringify(t));

// Écrit des titres venus d'un autre appareil sans changer leur date de mise à jour.
export async function applyRemote(list) {
  const t = tombstones();
  const puts = [], dels = [];
  for (const r of list) {
    const cur = items.get(r.id);
    const localTs = Math.max(cur?.updatedAt || 0, t[r.id] || 0);
    if ((r.updatedAt || 0) <= localTs) continue;
    if (r.deleted) { if (cur) dels.push(r.id); t[r.id] = r.updatedAt; }
    else { puts.push(r); delete t[r.id]; }
  }
  if (!puts.length && !dels.length) return 0;
  for (const it of puts) items.set(it.id, it);
  for (const id of dels) items.delete(id);
  setTomb(t);
  await tx('readwrite', (s) => { for (const it of puts) s.put(it); for (const id of dels) s.delete(id); });
  emit();
  return puts.length + dels.length;
}

export async function remove(id) {
  setTomb({ ...tombstones(), [id]: Date.now() });
  markDirty([id]);
  items.delete(id);
  await tx('readwrite', (s) => s.delete(id));
  emit();
}

// Efface cet appareil seulement (la synchro pourra tout ramener).
export async function clear() {
  items.clear();
  localStorage.removeItem(DIRTY);
  await tx('readwrite', (s) => s.clear());
  emit();
}

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { for (const fn of listeners) fn(); }

// ---------- Export / import JSON ----------
export function exportJSON(extra = {}) {
  return JSON.stringify({
    app: 'MyMovies',
    version: 1,
    exportedAt: new Date().toISOString(),
    items: all(),
    ...extra,
  }, null, 2);
}

// mode 'merge' : garde la version la plus récente de chaque titre.
// mode 'replace' : remplace toute la base.
export async function importJSON(text, mode = 'merge') {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : data.items;
  if (!Array.isArray(list)) throw new Error('Fichier non reconnu.');
  const valid = list.filter((x) => x && x.id && x.type && x.tmdbId);
  if (mode === 'replace') await clear();
  const toWrite = valid.filter((x) => {
    const cur = items.get(x.id);
    return !cur || (x.updatedAt || 0) >= (cur.updatedAt || 0);
  });
  await putMany(toWrite);
  return { total: valid.length, written: toWrite.length };
}
