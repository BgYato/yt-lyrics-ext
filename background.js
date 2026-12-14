// Service worker: busca letras en LRCLIB (con caché), aplica las preferencias
// guardadas de cada video y traduce con MyMemory cuando el navegador no tiene
// traductor integrado.

importScripts('shared.js');

const API = 'https://lrclib.net/api';
const MYMEMORY = 'https://api.mymemory.translated.net/get';
const CACHE_PREFIX = 'lyr2:';
const CACHE_MAX = 100; // canciones en caché (cada una guarda varias versiones)
const MAX_ALTERNATIVES = 8;

chrome.runtime.onInstalled.addListener(async () => {
  // Al hacer clic en el ícono de la extensión se abre el panel lateral.
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

  // Limpia la caché del formato anterior (v0.1).
  const all = await chrome.storage.local.get(null);
  const old = Object.keys(all).filter((k) => k.startsWith('lyr:'));
  if (old.length) await chrome.storage.local.remove(old);
});

const handlers = {
  resolve: (msg) => resolve(msg.track),
  fetchLyrics: (msg) => getLyrics(msg.track),
  getById: (msg) => getById(msg.id),
  translate: (msg) => translateRemote(msg.texts, msg.source, msg.target),
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  handler(msg)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true; // respuesta asíncrona
});

// ---------- Letras ----------

// Letra para un video, teniendo en cuenta sus preferencias guardadas:
// corrección manual de artista/canción, versión elegida y desfase.
// Lo usan tanto el panel lateral como el karaoke sobre el video.
async function resolve(track) {
  const key = YTL.videoKey(track);
  const pref = (await chrome.storage.local.get(key))[key] || {};
  const query = pref.title
    ? { artist: pref.artist || '', title: pref.title }
    : { artist: track.artist || '', title: track.title || '' };

  const result = await getLyrics({ ...query, duration: track.duration || null });
  if (!result) return { query, result: null, chosen: null, offset: 0 };

  let chosen = result.best;
  if (pref.lyricsId && pref.lyricsId !== chosen.id) {
    const alt = result.alternatives.find((a) => a.id === pref.lyricsId);
    if (alt) {
      chosen = alt;
    } else {
      // La versión elegida no está entre los resultados de esta búsqueda.
      const byId = await getById(pref.lyricsId).catch(() => null);
      if (byId) {
        chosen = byId;
        result.alternatives = [byId, ...result.alternatives];
      }
    }
  }

  const offset = pref.offsetLyricsId === chosen.id ? pref.offset || 0 : 0;
  return { query, result, chosen, offset };
}

async function getLyrics({ artist = '', title = '', duration = null }) {
  artist = artist.trim();
  title = title.trim();
  if (!title) throw new Error('No hay título para buscar');

  const key = CACHE_PREFIX + `${artist}|${title}`.toLowerCase();
  const cached = (await chrome.storage.local.get(key))[key];
  if (cached) return cached.data;

  const data = await lookup(artist, title, duration);
  if (data) await saveCache(key, data);
  return data; // null = no encontrada; si no, { best, alternatives }
}

async function getById(id) {
  const r = await request(`/get/${encodeURIComponent(id)}`);
  return r && hasLyrics(r) ? normalize(r) : null;
}

async function lookup(artist, title, duration) {
  let exact = null;
  let list = [];

  if (artist) {
    // Coincidencia exacta (la duración ayuda a elegir la versión) + búsqueda por campos.
    const exactParams = new URLSearchParams({ artist_name: artist, track_name: title });
    if (duration) exactParams.set('duration', Math.round(duration));
    const searchParams = new URLSearchParams({ artist_name: artist, track_name: title });
    const [e, s] = await Promise.all([
      request(`/get?${exactParams}`),
      request(`/search?${searchParams}`),
    ]);
    exact = e && hasLyrics(e) ? e : null;
    list = [...(exact ? [exact] : []), ...(Array.isArray(s) ? s : [])];
  }

  if (!list.some(hasLyrics)) {
    // Búsqueda libre como último recurso.
    const q = new URLSearchParams({ q: `${artist} ${title}`.trim() });
    const s = await request(`/search?${q}`);
    list = Array.isArray(s) ? s : [];
  }

  const seen = new Set();
  const ranked = list
    .filter((r) => hasLyrics(r) && !seen.has(r.id) && seen.add(r.id))
    .map((r) => ({ r, s: score(r, duration) + (r.id === exact?.id ? 100 : 0) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, MAX_ALTERNATIVES)
    .map(({ r }) => normalize(r));

  return ranked.length ? { best: ranked[0], alternatives: ranked } : null;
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

function score(r, duration) {
  let s = 0;
  if (r.syncedLyrics) s += 20;
  if (duration && r.duration) {
    const diff = Math.abs(r.duration - duration);
    s += diff <= 3 ? 30 : diff <= 10 ? 10 : -20;
  }
  return s;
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

// ---------- Traducción (respaldo con MyMemory) ----------
// MyMemory acepta hasta ~500 bytes por consulta y conserva los saltos de línea,
// así que se agrupan varias líneas por consulta.

const MAX_CHUNK_BYTES = 450;
const byteLen = (s) => new TextEncoder().encode(s).length;

async function translateRemote(texts, source, target) {
  const chunks = [];
  let cur = [];
  for (const t of texts) {
    const next = [...cur, t].join('\n');
    if (cur.length && byteLen(next) > MAX_CHUNK_BYTES) {
      chunks.push(cur);
      cur = [t];
    } else {
      cur.push(t);
    }
  }
  if (cur.length) chunks.push(cur);

  const out = [];
  let detected = source || null;
  for (const chunk of chunks) {
    const res = await myMemory(chunk.join('\n'), detected, target);
    if (res.same) return { same: true, detected: detected || target, translations: [] };
    detected = detected || res.detected;
    let parts = res.text.split('\n');
    if (parts.length !== chunk.length) {
      // Si se pierde la correspondencia de líneas, se traduce una por una.
      parts = [];
      for (const line of chunk) parts.push((await myMemory(line, detected, target)).text);
    }
    out.push(...parts);
  }
  return { same: false, detected, translations: out };
}

async function myMemory(text, source, target) {
  const params = new URLSearchParams({ q: text, langpair: `${source || 'Autodetect'}|${target}` });
  const res = await fetch(`${MYMEMORY}?${params}`);
  if (!res.ok) throw new Error(`El traductor respondió ${res.status}`);
  const data = await res.json();
  const msg = data.responseData?.translatedText || '';
  if (/SELECT TWO DISTINCT LANGUAGES/i.test(msg)) return { same: true };
  if (String(data.responseStatus) !== '200' || data.quotaFinished) {
    throw new Error(
      /QUOTA|USED ALL/i.test(msg + data.responseDetails)
        ? 'Se agotó la cuota diaria gratuita del traductor'
        : data.responseDetails || 'Error del traductor'
    );
  }
  return { text: decodeEntities(msg), detected: data.responseData?.detectedLanguage || null };
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
