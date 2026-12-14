// Service worker: busca letras en LRCLIB y las guarda en caché.

const API = 'https://lrclib.net/api';
const CACHE_PREFIX = 'lyr:';
const CACHE_MAX = 300; // entradas máximas en caché

chrome.runtime.onInstalled.addListener(() => {
  // Al hacer clic en el ícono de la extensión se abre el panel lateral.
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'fetchLyrics') return false;
  getLyrics(msg.track)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true; // respuesta asíncrona
});

async function getLyrics({ artist = '', title = '', duration = null }) {
  artist = artist.trim();
  title = title.trim();
  if (!title) throw new Error('No hay título para buscar');

  const key = CACHE_PREFIX + `${artist}|${title}`.toLowerCase();
  const cached = (await chrome.storage.local.get(key))[key];
  if (cached) return cached.data;

  const data = await lookup(artist, title, duration);
  if (data) await saveCache(key, data);
  return data; // null = no encontrada
}

async function lookup(artist, title, duration) {
  // 1) Coincidencia exacta (usa la duración para elegir la versión correcta).
  if (artist) {
    const params = new URLSearchParams({ artist_name: artist, track_name: title });
    if (duration) params.set('duration', Math.round(duration));
    const exact = await request(`/get?${params}`);
    if (exact && hasLyrics(exact)) return normalize(exact);
  }

  // 2) Búsqueda por campos.
  if (artist) {
    const params = new URLSearchParams({ artist_name: artist, track_name: title });
    const best = pickBest(await request(`/search?${params}`), duration);
    if (best) return normalize(best);
  }

  // 3) Búsqueda libre.
  const q = new URLSearchParams({ q: `${artist} ${title}`.trim() });
  const best = pickBest(await request(`/search?${q}`), duration);
  return best ? normalize(best) : null;
}

async function request(path) {
  const res = await fetch(API + path);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`LRCLIB respondió ${res.status}`);
  return res.json();
}

function hasLyrics(r) {
  return Boolean(r && (r.syncedLyrics || r.plainLyrics || r.instrumental));
}

function pickBest(results, duration) {
  if (!Array.isArray(results)) return null;
  const candidates = results.filter(hasLyrics);
  if (!candidates.length) return null;

  const score = (r) => {
    let s = 0;
    if (r.syncedLyrics) s += 20;
    if (duration && r.duration) {
      const diff = Math.abs(r.duration - duration);
      s += diff <= 3 ? 30 : diff <= 10 ? 10 : -20;
    }
    return s;
  };
  return candidates.reduce((best, r) => (score(r) > score(best) ? r : best));
}

function normalize(r) {
  return {
    id: r.id,
    artist: r.artistName,
    title: r.trackName,
    album: r.albumName,
    duration: r.duration,
    instrumental: Boolean(r.instrumental),
    synced: r.syncedLyrics || null,
    plain: r.plainLyrics || null,
  };
}

async function saveCache(key, data) {
  await chrome.storage.local.set({ [key]: { data, at: Date.now() } });

  // Poda simple: si hay demasiadas entradas, borra las más viejas.
  const all = await chrome.storage.local.get(null);
  const entries = Object.entries(all).filter(([k]) => k.startsWith(CACHE_PREFIX));
  if (entries.length > CACHE_MAX) {
    entries.sort((a, b) => a[1].at - b[1].at);
    const toRemove = entries.slice(0, entries.length - CACHE_MAX).map(([k]) => k);
    await chrome.storage.local.remove(toRemove);
  }
}
