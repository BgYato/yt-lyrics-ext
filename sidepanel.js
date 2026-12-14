// Panel lateral: se conecta a la pestaña activa, pide la letra al service
// worker y la sincroniza con el tiempo del video.

const $ = (id) => document.getElementById(id);
const el = {
  title: $('track-title'),
  artist: $('track-artist'),
  toggleEdit: $('toggle-edit'),
  form: $('edit-form'),
  inArtist: $('in-artist'),
  inTitle: $('in-title'),
  toolbar: $('toolbar'),
  badge: $('badge'),
  offMinus: $('off-minus'),
  offPlus: $('off-plus'),
  offValue: $('off-value'),
  status: $('status'),
  lyrics: $('lyrics'),
};

const NO_VIDEO_MSG =
  'Abre un video de YouTube o una canción en YouTube Music.\n\nSi la pestaña ya estaba abierta antes de instalar la extensión, recárgala.';

let port = null;
let tabId = null;
let reqId = 0;
let track = null; // canción detectada en la página
let lines = []; // [{ t, text, node }] si la letra es sincronizada
let activeIdx = -1;
let offset = 0; // segundos que se suman al tiempo del video
let lastTime = 0;
let userScrollUntil = 0;
let pendingSearch = null;

// ---------- Conexión con la pestaña ----------

async function attachToActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  if (tab.id === tabId && port) return;
  port?.disconnect();
  port = null;
  tabId = tab.id;
  connect(tab.id);
}

function connect(id) {
  let p;
  try {
    p = chrome.tabs.connect(id, { name: 'yt-lyrics' });
  } catch {
    showNoVideo();
    return;
  }
  port = p;
  p.onMessage.addListener(onPortMessage);
  p.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // no hay content script en esa pestaña
    if (port !== p) return;
    port = null;
    showNoVideo();
  });
  p.postMessage({ type: 'getTrack' });
}

chrome.tabs.onActivated.addListener(attachToActiveTab);
chrome.tabs.onUpdated.addListener((id, info) => {
  // Recarga o navegación completa en la pestaña actual: reconectar.
  if (id === tabId && info.status === 'complete' && !port) connect(id);
});
chrome.windows.onFocusChanged.addListener(() => attachToActiveTab());

function onPortMessage(msg) {
  switch (msg.type) {
    case 'track':
      onTrack(msg.track);
      break;
    case 'duration':
      if (track) track.duration = msg.duration;
      if (pendingSearch) runPendingSearch();
      break;
    case 'time':
      if (!msg.ad) onTime(msg.time);
      break;
  }
}

// ---------- Canción y búsqueda ----------

function onTrack(t) {
  clearTimeout(pendingSearch);
  pendingSearch = null;
  if (t && track && sameTrack(t, track)) return;

  track = t;
  offset = 0;
  updateOffset();

  if (!t || !t.title) {
    showNoVideo();
    return;
  }

  setHeader(t.title, t.artist);
  el.inArtist.value = t.artist;
  el.inTitle.value = t.title;

  // Si aún no hay duración (o hay un anuncio), espera un poco: ayuda a
  // elegir la versión correcta de la letra.
  if (t.duration) {
    search(t);
  } else {
    showStatus('Buscando letra…');
    pendingSearch = setTimeout(runPendingSearch, 1500);
  }
}

function runPendingSearch() {
  clearTimeout(pendingSearch);
  pendingSearch = null;
  if (track) search(track);
}

function sameTrack(a, b) {
  return a.videoId === b.videoId && a.rawTitle === b.rawTitle && a.rawArtist === b.rawArtist;
}

async function search({ artist, title, duration }) {
  const id = ++reqId;
  showStatus('Buscando letra…');
  let resp;
  try {
    resp = await chrome.runtime.sendMessage({
      type: 'fetchLyrics',
      track: { artist, title, duration },
    });
  } catch (err) {
    resp = { ok: false, error: String(err?.message || err) };
  }
  if (id !== reqId) return; // llegó otra canción mientras tanto

  if (!resp?.ok) {
    showStatus(`Error al buscar la letra: ${resp?.error || 'desconocido'}`);
  } else if (!resp.result) {
    showStatus(
      `No encontré la letra de “${title}”${artist ? ` de ${artist}` : ''}.\n\nCorrige el artista o la canción con el botón ✎.`
    );
    el.form.hidden = false;
  } else {
    renderLyrics(resp.result);
  }
}

el.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const artist = el.inArtist.value.trim();
  const title = el.inTitle.value.trim();
  if (!title) return;
  setHeader(title, artist);
  search({ artist, title, duration: track?.duration || null });
});

el.toggleEdit.addEventListener('click', () => {
  el.form.hidden = !el.form.hidden;
  if (!el.form.hidden) el.inTitle.focus();
});

// ---------- Render ----------

function parseLRC(lrc) {
  const out = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const tags = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!tags.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of tags) out.push({ t: Number(m[1]) * 60 + Number(m[2]), text });
  }
  return out.sort((a, b) => a.t - b.t);
}

function renderLyrics(data) {
  setHeader(data.title, data.artist);
  el.form.hidden = true;
  el.lyrics.replaceChildren();
  lines = [];
  activeIdx = -1;

  if (data.instrumental && !data.synced && !data.plain) {
    showStatus('🎵 Canción instrumental');
    return;
  }

  if (data.synced) {
    lines = parseLRC(data.synced);
    el.lyrics.className = 'lyrics synced';
    for (const line of lines) {
      const node = document.createElement('p');
      node.className = 'line' + (line.text ? '' : ' empty');
      node.textContent = line.text || '♪';
      node.addEventListener('click', () => {
        port?.postMessage({ type: 'seek', time: Math.max(0, line.t - offset) });
        userScrollUntil = 0;
      });
      line.node = node;
      el.lyrics.append(node);
    }
    el.badge.textContent = 'Sincronizada';
  } else {
    el.lyrics.className = 'lyrics plain';
    for (const text of data.plain.split(/\r?\n/)) {
      const node = document.createElement('p');
      node.className = 'line' + (text.trim() ? '' : ' empty');
      node.textContent = text;
      el.lyrics.append(node);
    }
    el.badge.textContent = 'Sin sincronizar';
  }

  el.status.hidden = true;
  el.lyrics.hidden = false;
  el.toolbar.hidden = false;
  el.offMinus.parentElement.hidden = !lines.length;
  el.lyrics.scrollTop = 0;
  if (lines.length) onTime(lastTime);
}

function onTime(time) {
  lastTime = time;
  if (!lines.length) return;
  const t = time + offset;

  // Última línea cuyo tiempo ya pasó (búsqueda binaria).
  let lo = 0;
  let hi = lines.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= t) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx === activeIdx) return;

  lines.forEach((l, i) => {
    l.node.classList.toggle('active', i === idx);
    l.node.classList.toggle('past', i < idx);
  });
  activeIdx = idx;

  if (idx >= 0 && Date.now() > userScrollUntil) {
    lines[idx].node.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

// Si el usuario hace scroll manual, se pausa el auto-scroll unos segundos.
for (const ev of ['wheel', 'touchmove', 'keydown']) {
  el.lyrics.addEventListener(ev, () => (userScrollUntil = Date.now() + 4000), { passive: true });
}

// ---------- Desfase ----------

function updateOffset() {
  el.offValue.textContent = `${offset > 0 ? '+' : ''}${offset.toFixed(1)} s`;
}
el.offMinus.addEventListener('click', () => {
  offset -= 0.5;
  updateOffset();
  activeIdx = -2;
  onTime(lastTime);
});
el.offPlus.addEventListener('click', () => {
  offset += 0.5;
  updateOffset();
  activeIdx = -2;
  onTime(lastTime);
});

// ---------- Utilidades de UI ----------

function setHeader(title, artist) {
  el.title.textContent = title || '—';
  el.title.title = title || '';
  el.artist.textContent = artist || '';
}

function showStatus(text) {
  el.status.textContent = text;
  el.status.style.whiteSpace = 'pre-line';
  el.status.hidden = false;
  el.lyrics.hidden = true;
  el.toolbar.hidden = true;
  lines = [];
}

function showNoVideo() {
  track = null;
  reqId++;
  setHeader('—', '');
  showStatus(NO_VIDEO_MSG);
}

attachToActiveTab();
