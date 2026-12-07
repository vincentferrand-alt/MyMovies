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
  await tx('readwrite', (s) => s.put(item));
  emit();
  return item;
}

export async function putMany(list) {
  for (const it of list) items.set(it.id, it);
  await tx('readwrite', (s) => { for (const it of list) s.put(it); });
  emit();
}

export async function remove(id) {
  items.delete(id);
  await tx('readwrite', (s) => s.delete(id));
  emit();
}

export async function clear() {
  items.clear();
  await tx('readwrite', (s) => s.clear());
  emit();
}

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { for (const fn of listeners) fn(); }

// ---------- Export / import JSON ----------
export function exportJSON() {
  return JSON.stringify({
    app: 'MyMovies',
    version: 1,
    exportedAt: new Date().toISOString(),
    items: all(),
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
