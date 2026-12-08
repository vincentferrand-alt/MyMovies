// Outils communs aux notifications (clés VAPID, abonnements, TMDB).
import crypto from 'node:crypto';
import webpush from 'web-push';
import { store } from './_store.js';

export const SUBS = 'mm:push:subs';

// Clés VAPID : variables Vercel si présentes, sinon créées une fois et gardées dans Redis.
let vapidP = null;
export function vapid() {
  if (!vapidP) {
    vapidP = (async () => {
      if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
        return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
      }
      const saved = await store.get('mm:push:vapid');
      if (saved) return JSON.parse(saved);
      const keys = webpush.generateVAPIDKeys();
      await store.set('mm:push:vapid', JSON.stringify(keys));
      return keys;
    })().catch((e) => { vapidP = null; throw e; });
  }
  return vapidP;
}

export const subId = (endpoint) => crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 32);

export async function send(subscription, payload) {
  const k = await vapid();
  return webpush.sendNotification(subscription, JSON.stringify(payload), {
    vapidDetails: { subject: 'https://mymovies-puce.vercel.app', publicKey: k.publicKey, privateKey: k.privateKey },
    TTL: 12 * 3600,
  });
}

export async function tmdbGet(path) {
  const key = process.env.TMDB_API_KEY;
  if (!key) throw new Error('TMDB_API_KEY manquante');
  const url = new URL('https://api.themoviedb.org/3' + path);
  url.searchParams.set('language', 'fr-FR');
  const headers = { accept: 'application/json' };
  if (key.startsWith('eyJ')) headers.authorization = `Bearer ${key}`;
  else url.searchParams.set('api_key', key);
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`TMDB ${r.status}`);
  return r.json();
}
