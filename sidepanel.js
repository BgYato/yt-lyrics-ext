// Panel lateral: se conecta a la pestaña activa, pide la letra al service
// worker, la sincroniza con el video, recuerda las preferencias de cada video,
// traduce la letra y controla los ajustes de lectura y el karaoke.

const $ = (id) => document.getElementById(id);
const el = {
  title: $('track-title'),
  artist: $('track-artist'),
  toggleEdit: $('toggle-edit'),
  toggleSettings: $('toggle-settings'),
  form: $('edit-form'),
  inArtist: $('in-artist'),
  inTitle: $('in-title'),
  forget: $('forget'),
  settingsPanel: $('settings'),
  toolbar: $('toolbar'),
  version: $('version'),
  versionField: $('version-field'),
  badge: $('badge'),
  badgeText: $('badge-text'),
  translate: $('translate'),
  lang: $('lang'),
  langWrap: $('lang-wrap'),
  karaoke: $('karaoke'),
  copy: $('copy'),
  offset: $('offset'),
  offMinus: $('off-minus'),
  offPlus: $('off-plus'),
  offValue: $('off-value'),
  trStatus: $('tr-status'),
  trCredit: $('tr-credit'),
  trEngine: $('tr-engine'),
  status: $('status'),
  lyrics: $('lyrics'),
  appVersion: $('app-version'),
};

const NO_VIDEO_MSG =
  'Abre un video de YouTube o una canción en YouTube Music.\n\nSi la pestaña ya estaba abierta antes de instalar la extensión, recárgala.';

const LANGUAGES = {
  es: 'Español',
  en: 'Inglés',
  pt: 'Portugués',
  fr: 'Francés',
  it: 'Italiano',
  de: 'Alemán',
  ja: 'Japonés',
  ko: 'Coreano',
};

let port = null;
let tabId = null;
let reqId = 0;
let track = null; // canción detectada en la página
let pref = {}; // preferencias guardadas para este video
let result = null; // { best, alternatives } de LRCLIB
let current = null; // letra mostrada
let lineNodes = []; // [{ node, text, trNode }]
let lines = []; // [{ t, node }] si la letra es sincronizada
let activeIdx = -1;
let offset = 0; // segundos que se suman al tiempo del video
let lastTime = 0;
let userScrollUntil = 0;
let pendingSearch = null;
let settings = { ...YTL.DEFAULT_SETTINGS };

// ---------- Almacenamiento ----------

async function loadPref(t) {
  const key = YTL.videoKey(t);
  return (await chrome.storage.local.get(key))[key] || {};
}

function savePref() {
  if (!track) return Promise.resolve();
  const key = YTL.videoKey(track);
  const clean = Object.fromEntries(Object.entries(pref).filter(([, v]) => v != null && v !== ''));
  return Object.keys(clean).length
    ? chrome.storage.local.set({ [key]: { ...clean, at: Date.now() } })
    : chrome.storage.local.remove(key);
}

function saveSettings() {
  return chrome.storage.local.set({ settings });
}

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

async function onTrack(t) {
  clearTimeout(pendingSearch);
  pendingSearch = null;
  if (t && track && sameTrack(t, track)) return;

  track = t;
  const id = ++reqId;

  if (!t || !t.title) {
    showNoVideo();
    return;
  }

  pref = await loadPref(t);
  if (id !== reqId) return;

  el.toggleEdit.hidden = false;
  const query = pref.title ? { artist: pref.artist || '', title: pref.title } : t;
  setHeader(query.title, query.artist);
  el.inArtist.value = query.artist;
  el.inTitle.value = query.title;
  el.forget.hidden = !pref.title;

  // Si aún no hay duración (o hay un anuncio), espera un poco: ayuda a
  // elegir la versión correcta de la letra.
  if (t.duration) {
    search();
  } else {
    showStatus('Buscando letra…');
    pendingSearch = setTimeout(runPendingSearch, 1500);
  }
}

function runPendingSearch() {
  clearTimeout(pendingSearch);
  pendingSearch = null;
  if (track) search();
}

function sameTrack(a, b) {
  return a.videoId === b.videoId && a.rawTitle === b.rawTitle && a.rawArtist === b.rawArtist;
}

function ask(msg) {
  return chrome.runtime.sendMessage(msg).catch((err) => ({ ok: false, error: String(err?.message || err) }));
}

// Busca la letra del video actual aplicando sus preferencias guardadas
// (la lógica vive en el service worker y la comparte el karaoke).
async function search() {
  const id = ++reqId;
  showStatus('Buscando letra…');
  const resp = await ask({ type: 'resolve', track });
  if (id !== reqId) return; // llegó otra canción mientras tanto

  if (!resp?.ok) {
    showStatus(`Error al buscar la letra: ${resp?.error || 'desconocido'}`);
    return;
  }

  const { query, chosen } = resp.result;
  if (!chosen) {
    result = null;
    showStatus(
      `No encontré la letra de “${query.title}”${query.artist ? ` de ${query.artist}` : ''}.\n\nCorrige el artista o la canción con el botón ✎.`
    );
    setDrawer('edit');
    return;
  }

  result = resp.result.result;
  renderVersions();
  showLyrics(chosen, resp.result.offset);
}

el.form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const artist = el.inArtist.value.trim();
  const title = el.inTitle.value.trim();
  if (!title || !track) return;
  // Se recuerda la corrección para este video (y se descarta la versión elegida).
  pref = { artist, title };
  await savePref();
  el.forget.hidden = false;
  setHeader(title, artist);
  search();
});

el.forget.addEventListener('click', async () => {
  if (!track) return;
  pref = {};
  await savePref();
  el.forget.hidden = true;
  el.inArtist.value = track.artist;
  el.inTitle.value = track.title;
  setHeader(track.title, track.artist);
  search();
});

// ---------- Cajones (corrección y ajustes) ----------

function setDrawer(name) {
  el.form.hidden = name !== 'edit';
  el.settingsPanel.hidden = name !== 'settings';
  el.toggleEdit.setAttribute('aria-expanded', String(name === 'edit'));
  el.toggleSettings.setAttribute('aria-expanded', String(name === 'settings'));
}

el.toggleEdit.addEventListener('click', () => {
  setDrawer(el.form.hidden ? 'edit' : null);
  if (!el.form.hidden) el.inTitle.focus();
});

el.toggleSettings.addEventListener('click', () => {
  setDrawer(el.settingsPanel.hidden ? 'settings' : null);
});

// ---------- Versiones ----------

function formatDuration(s) {
  if (!s) return '';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.round(s % 60)).padStart(2, '0')}`;
}

function renderVersions() {
  el.version.replaceChildren();
  const alts = result?.alternatives || [];
  for (const a of alts) {
    const opt = document.createElement('option');
    opt.value = a.id;
    const best = result.best;
    const other = a.title !== best.title || a.artist !== best.artist ? `${a.artist} – ${a.title} · ` : '';
    const parts = [a.album || 'Sin álbum', formatDuration(a.duration), a.synced ? 'sincronizada' : 'solo texto'];
    opt.textContent = other + parts.filter(Boolean).join(' · ');
    el.version.append(opt);
  }
  el.versionField.hidden = alts.length < 2;
}

el.version.addEventListener('change', () => {
  const alt = result?.alternatives.find((a) => String(a.id) === el.version.value);
  if (!alt) return;
  pref.lyricsId = alt.id === result.best.id && !pref.title ? null : alt.id;
  savePref();
  showLyrics(alt, pref.offsetLyricsId === alt.id ? pref.offset || 0 : 0);
});

// ---------- Render ----------

function makeLine(text) {
  const node = document.createElement('p');
  node.className = 'line' + (text ? '' : ' empty');
  const txt = document.createElement('span');
  txt.textContent = text || '♪';
  const tr = document.createElement('span');
  tr.className = 'tr';
  node.append(txt, tr);
  lineNodes.push({ node, text, trNode: tr });
  return node;
}

function showLyrics(data, initialOffset = 0) {
  current = data;
  el.version.value = String(data.id);
  setHeader(data.title, data.artist);
  setDrawer(el.settingsPanel.hidden ? null : 'settings');
  el.lyrics.replaceChildren();
  lines = [];
  lineNodes = [];
  activeIdx = -1;

  offset = initialOffset;
  updateOffset();

  if (data.instrumental && !data.synced && !data.plain) {
    showStatus('🎵 Canción instrumental');
    el.toolbar.hidden = false;
    return;
  }

  if (data.synced) {
    el.lyrics.className = 'lyrics synced';
    for (const line of YTL.parseLRC(data.synced)) {
      const node = makeLine(line.text);
      node.addEventListener('click', () => {
        port?.postMessage({ type: 'seek', time: Math.max(0, line.t - offset) });
        userScrollUntil = 0;
      });
      lines.push({ t: line.t, node });
      el.lyrics.append(node);
    }
    setBadge(true);
  } else {
    el.lyrics.className = 'lyrics plain';
    for (const text of data.plain.split(/\r?\n/)) el.lyrics.append(makeLine(text.trim()));
    setBadge(false);
  }

  el.status.hidden = true;
  el.lyrics.hidden = false;
  el.toolbar.hidden = false;
  el.offset.hidden = !lines.length;
  el.lyrics.scrollTop = 0;
  if (lines.length) onTime(lastTime);
  applyTranslation();
}

function onTime(time) {
  lastTime = time;
  if (!lines.length) return;

  const idx = YTL.lineIndexAt(lines, time + offset);
  if (idx === activeIdx) return;

  lines.forEach((l, i) => {
    l.node.classList.toggle('active', i === idx);
    l.node.classList.toggle('past', i < idx);
  });
  activeIdx = idx;

  if (idx >= 0 && Date.now() > userScrollUntil) scrollToLine(lines[idx].node);
}

// Centra la línea solo dentro del área de la letra (scrollIntoView movería
// todo el panel).
function scrollToLine(node, behavior = 'smooth') {
  el.lyrics.scrollTo({
    top: node.offsetTop - el.lyrics.clientHeight / 2 + node.offsetHeight / 2,
    behavior,
  });
}

// Si el usuario hace scroll manual, se pausa el auto-scroll unos segundos.
for (const ev of ['wheel', 'touchmove', 'keydown']) {
  el.lyrics.addEventListener(ev, () => (userScrollUntil = Date.now() + 4000), { passive: true });
}

// ---------- Desfase (se guarda por video) ----------

function updateOffset() {
  el.offValue.textContent = `${offset > 0 ? '+' : ''}${offset.toFixed(1)} s`;
}

function changeOffset(delta) {
  offset = Math.round((offset + delta) * 10) / 10;
  updateOffset();
  activeIdx = -2;
  onTime(lastTime);
  if (current) {
    pref.offset = offset || null;
    pref.offsetLyricsId = offset ? current.id : null;
    savePref();
  }
}

el.offMinus.addEventListener('click', () => changeOffset(-0.5));
el.offPlus.addEventListener('click', () => changeOffset(0.5));

// ---------- Copiar letra ----------

el.copy.addEventListener('click', async () => {
  if (!lineNodes.length) return;
  const header = current ? `${current.title} — ${current.artist}\n\n` : '';
  const body = lineNodes
    .map(({ text, trNode }) => (trNode.textContent ? `${text}\n${trNode.textContent}` : text))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  try {
    await navigator.clipboard.writeText(header + body + '\n');
    flash(el.copy, 'Letra copiada');
  } catch {
    flash(el.copy, 'No se pudo copiar', true);
  }
});

function flash(button, label, isError = false) {
  const prev = button.title;
  button.classList.add(isError ? 'error' : 'done');
  button.title = label;
  clearTimeout(button._t);
  button._t = setTimeout(() => {
    button.classList.remove('done', 'error');
    button.title = prev;
  }, 1600);
}

// ---------- Traducción ----------
// Primero intenta el traductor integrado de Chrome (en el equipo, sin límites);
// si no está disponible, usa MyMemory a través del service worker.

let trId = 0;
const translators = new Map();

for (const [code, name] of Object.entries(LANGUAGES)) {
  const opt = document.createElement('option');
  opt.value = code;
  opt.textContent = name;
  el.lang.append(opt);
}

el.translate.addEventListener('click', () => {
  settings.translate = !settings.translate;
  saveSettings();
  applySettings();
  applyTranslation();
});

el.lang.addEventListener('change', () => {
  settings.lang = el.lang.value;
  saveSettings();
  applyTranslation();
});

function setTrStatus(text, isError = false) {
  el.trStatus.textContent = text;
  el.trStatus.classList.toggle('error', isError);
  el.trStatus.hidden = !text;
}

function setEngine(engine) {
  el.trEngine.textContent = engine || '';
  el.trCredit.hidden = !engine;
}

function fillTranslations(map) {
  for (const { text, trNode } of lineNodes) {
    const tr = text ? map[text] : '';
    trNode.textContent = tr && tr.toLowerCase() !== text.toLowerCase() ? tr : '';
  }
}

async function applyTranslation() {
  const id = ++trId;
  fillTranslations({});
  setTrStatus('');
  setEngine('');
  if (!settings.translate || !current || !lineNodes.length) return;

  const target = settings.lang;
  const texts = [...new Set(lineNodes.map((l) => l.text).filter(Boolean))];
  if (!texts.length) return;

  const key = YTL.translationKey(current.id, target);
  const cached = (await chrome.storage.local.get(key))[key];
  if (id !== trId) return;

  let res = cached;
  if (!res) {
    setTrStatus('Traduciendo…');
    try {
      res = await translateLocal(texts, target, id);
      if (id !== trId) return; // cambió la letra o el idioma mientras tanto
      if (!res) res = await translateRemote(texts, target);
    } catch (err) {
      if (id === trId) setTrStatus(`No se pudo traducir: ${err.message || err}`, true);
      return;
    }
    if (id !== trId) return;
    // El karaoke lee esta caché para mostrar la traducción sobre el video.
    await chrome.storage.local.set({ [key]: res });
  }

  if (res.same) {
    setTrStatus(`La letra ya está en ${LANGUAGES[target].toLowerCase()}.`);
    return;
  }
  setTrStatus('');
  setEngine(res.engine);
  fillTranslations(res.map);
}

async function translateLocal(texts, target, id) {
  if (!('Translator' in self) || !('LanguageDetector' in self)) return null;
  try {
    const detector = await LanguageDetector.create();
    const [top] = await detector.detect(texts.join('\n'));
    if (!top || top.detectedLanguage === 'und' || top.confidence < 0.4) return null;
    const source = top.detectedLanguage.split('-')[0];
    if (source === target) return { same: true, engine: 'Chrome' };

    const pair = { sourceLanguage: source, targetLanguage: target };
    if ((await Translator.availability(pair)) === 'unavailable') return null;

    const pairKey = `${source}>${target}`;
    let translator = translators.get(pairKey);
    if (!translator) {
      translator = await Translator.create({
        ...pair,
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => {
            if (id === trId) setTrStatus(`Descargando modelo de traducción… ${Math.round(e.loaded * 100)}%`);
          });
        },
      });
      translators.set(pairKey, translator);
    }

    const map = {};
    for (const text of texts) {
      map[text] = await translator.translate(text);
      if (id !== trId) return null;
      fillTranslations(map); // se va mostrando a medida que avanza
    }
    return { same: false, map, engine: 'Chrome (en el equipo)' };
  } catch (err) {
    console.warn('Traductor integrado no disponible, se usa MyMemory:', err);
    return null;
  }
}

async function translateRemote(texts, target) {
  const resp = await ask({ type: 'translate', texts, source: null, target });
  if (!resp?.ok) throw new Error(resp?.error || 'error desconocido');
  const { same, translations } = resp.result;
  if (same) return { same: true, engine: 'MyMemory' };
  const map = {};
  texts.forEach((t, i) => (map[t] = translations[i] || ''));
  return { same: false, map, engine: 'MyMemory' };
}

// ---------- Ajustes (lectura y karaoke) ----------
// Controles declarativos: <div class="seg" data-setting="clave"> con botones
// data-value, y <button class="switch" data-setting="clave">.

function parseValue(key, raw) {
  return typeof YTL.DEFAULT_SETTINGS[key] === 'number' ? Number(raw) : raw;
}

for (const seg of document.querySelectorAll('.seg[data-setting]')) {
  seg.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-value]');
    if (!btn) return;
    settings[seg.dataset.setting] = parseValue(seg.dataset.setting, btn.dataset.value);
    saveSettings();
    applySettings();
  });
}

for (const sw of document.querySelectorAll('.switch[data-setting]')) {
  sw.addEventListener('click', () => {
    settings[sw.dataset.setting] = !settings[sw.dataset.setting];
    saveSettings();
    applySettings();
  });
}

el.karaoke.addEventListener('click', () => {
  settings.overlay = !settings.overlay;
  saveSettings();
  applySettings();
});

const darkQuery = matchMedia('(prefers-color-scheme: dark)');
darkQuery.addEventListener('change', () => applySettings());

function applySettings() {
  // Reflejo en los controles
  for (const seg of document.querySelectorAll('.seg[data-setting]')) {
    const value = String(settings[seg.dataset.setting]);
    for (const btn of seg.querySelectorAll('button[data-value]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.value === value));
    }
  }
  for (const sw of document.querySelectorAll('.switch[data-setting]')) {
    sw.setAttribute('aria-checked', String(Boolean(settings[sw.dataset.setting])));
  }
  el.translate.setAttribute('aria-pressed', String(settings.translate));
  el.karaoke.setAttribute('aria-pressed', String(settings.overlay));
  el.karaoke.title = settings.overlay ? 'Ocultar la letra sobre el video' : 'Mostrar la letra sobre el video (karaoke)';
  el.lang.value = settings.lang;
  el.langWrap.hidden = !settings.translate;
  document.querySelectorAll('.overlay-opt').forEach((n) => n.classList.toggle('disabled', !settings.overlay));

  // Lectura
  const theme = settings.theme === 'auto' ? (darkQuery.matches ? 'dark' : 'light') : settings.theme;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.setProperty('--scale', settings.fontScale);
  el.lyrics.dataset.align = settings.align;

  // Mantiene centrada la línea actual si cambió el tamaño
  const active = lines[activeIdx]?.node;
  if (active) scrollToLine(active, 'instant');
}

// ---------- Utilidades de UI ----------

function setBadge(synced) {
  el.badge.classList.toggle('synced', synced);
  el.badgeText.textContent = synced ? 'Sincronizada' : 'Solo texto';
  el.badge.title = synced
    ? 'La letra avanza con el video. Haz clic en una línea para saltar a ese momento.'
    : 'Esta versión no tiene tiempos: se muestra como texto y no aparece en el karaoke.';
}

function setHeader(title, artist) {
  el.title.textContent = title || 'YT Lyrics';
  el.title.title = title || '';
  el.artist.textContent = title ? artist || '' : 'Sin canción detectada';
}

function showStatus(text) {
  el.status.textContent = text;
  el.status.hidden = false;
  el.lyrics.hidden = true;
  el.toolbar.hidden = true;
  lines = [];
  lineNodes = [];
  current = null;
  trId++;
  setEngine('');
}

function showNoVideo() {
  track = null;
  result = null;
  reqId++;
  clearTimeout(pendingSearch);
  pendingSearch = null;
  setHeader('', '');
  setDrawer(el.settingsPanel.hidden ? null : 'settings');
  el.toggleEdit.hidden = true;
  el.forget.hidden = true;
  showStatus(NO_VIDEO_MSG);
}

el.appVersion.textContent = 'v' + chrome.runtime.getManifest().version;

YTL.loadSettings().then((s) => {
  settings = s;
  applySettings();
  attachToActiveTab();
});
