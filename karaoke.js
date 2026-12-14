// Karaoke sobre el video: muestra la línea actual (y la siguiente) encima del
// reproductor de YouTube. Funciona aunque el panel lateral esté cerrado: pide
// la letra al service worker y se entera de los cambios de preferencias
// (versión, desfase, traducción, ajustes) a través de chrome.storage.
// content.js le avisa los cambios de canción, duración y tiempo.

// eslint-disable-next-line no-var
var YTLKaraoke = (() => {
  const SIZE_FACTOR = { s: 0.8, m: 1, l: 1.25 };

  let settings = { ...YTL.DEFAULT_SETTINGS };
  let track = null;
  let lines = []; // [{ t, text }]
  let offset = 0;
  let lyricsId = null;
  let trMap = null;
  let prefSig = '';
  let reqId = 0;
  let waitTimer = null;
  let lastTime = 0;
  let lastIdx = -2;
  let inAd = false;

  let host = null; // contenedor dentro del reproductor (con shadow DOM)
  let ui = null;
  let player = null;
  const resizeObs = new ResizeObserver(() => applyStyle());

  // ---------- Datos ----------

  YTL.loadSettings().then((s) => {
    settings = s;
    refresh();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;

    if (changes.settings) {
      const prev = settings;
      settings = { ...YTL.DEFAULT_SETTINGS, ...changes.settings.newValue };
      if (prev.overlay !== settings.overlay) {
        refresh();
        return;
      }
      if (prev.translate !== settings.translate || prev.lang !== settings.lang) loadTranslation();
      applyStyle();
      render(true);
    }

    if (track) {
      const k = YTL.videoKey(track);
      if (changes[k]) onPrefChange(changes[k].newValue || {});
    }

    if (lyricsId && changes[YTL.translationKey(lyricsId, settings.lang)]) loadTranslation();
  });

  function signature(pref) {
    return JSON.stringify([pref.artist || '', pref.title || '', pref.lyricsId || null]);
  }

  function onPrefChange(pref) {
    if (signature(pref) !== prefSig) {
      // Cambió la corrección manual o la versión: hay que volver a buscar.
      refresh();
    } else {
      // Solo cambió el desfase.
      offset = pref.offsetLyricsId === lyricsId ? pref.offset || 0 : 0;
      render(true);
    }
  }

  function clearLyrics() {
    reqId++;
    clearTimeout(waitTimer);
    waitTimer = null;
    lines = [];
    lyricsId = null;
    trMap = null;
    render(true);
  }

  function refresh() {
    clearLyrics();
    if (!settings.overlay || !track) return;
    // Igual que el panel: espera la duración (ayuda a elegir la versión).
    if (track.duration) load();
    else waitTimer = setTimeout(load, 1500);
  }

  async function load() {
    clearTimeout(waitTimer);
    waitTimer = null;
    const id = ++reqId;
    let resp;
    try {
      resp = await chrome.runtime.sendMessage({ type: 'resolve', track });
    } catch {
      return; // extensión recargada o service worker no disponible
    }
    if (id !== reqId || !resp?.ok) return;

    const { chosen } = resp.result;
    if (!chosen?.synced) return; // sin tiempos no hay karaoke

    const key = YTL.videoKey(track);
    const pref = (await chrome.storage.local.get(key))[key] || {};
    if (id !== reqId) return;

    prefSig = signature(pref);
    lines = YTL.parseLRC(chosen.synced);
    lyricsId = chosen.id;
    offset = resp.result.offset;
    await loadTranslation();
    render(true);
  }

  // Usa la traducción que el panel dejó en caché (no gasta cuota del traductor).
  async function loadTranslation() {
    trMap = null;
    if (settings.translate && lyricsId) {
      const key = YTL.translationKey(lyricsId, settings.lang);
      const cached = (await chrome.storage.local.get(key))[key];
      if (cached && !cached.same) trMap = cached.map;
    }
    render(true);
  }

  // ---------- Interfaz ----------

  const CSS = `
    :host { all: initial; }
    .wrap {
      position: absolute;
      left: 0;
      right: 0;
      display: flex;
      justify-content: center;
      padding: 0 5%;
      pointer-events: none;
    }
    .wrap[data-pos="bottom"] { bottom: 16%; }
    .wrap[data-pos="top"] { top: 9%; }
    .box {
      max-width: 90%;
      padding: .35em .9em .4em;
      border-radius: .45em;
      background: rgba(8, 8, 8, .62);
      backdrop-filter: blur(3px);
      color: #fff;
      text-align: center;
      font-family: "YouTube Sans", Roboto, system-ui, sans-serif;
      font-size: var(--size, 24px);
      text-shadow: 0 1px 3px rgba(0, 0, 0, .7);
      opacity: 0;
      transform: translateY(.3em);
      transition: opacity .25s, transform .25s;
    }
    .box.show { opacity: 1; transform: none; }
    .cur { font-weight: 700; line-height: 1.25; }
    .cur.enter { animation: enter .3s ease-out; }
    .tr {
      margin-top: .2em;
      font-size: .62em;
      font-style: italic;
      color: rgba(255, 255, 255, .85);
    }
    .next {
      margin-top: .35em;
      font-size: .6em;
      color: rgba(255, 255, 255, .5);
    }
    .tr:empty, .next:empty, .cur:empty { display: none; }
    @keyframes enter {
      from { opacity: .25; transform: translateY(.2em); }
      to { opacity: 1; transform: none; }
    }
  `;

  function findPlayer() {
    return (
      document.querySelector('#movie_player') ||
      document.querySelector('ytmusic-player') ||
      document.querySelector('video')?.parentElement?.parentElement ||
      null
    );
  }

  function ensureOverlay() {
    const p = findPlayer();
    if (!p) return false;
    if (host?.isConnected && player === p) return true;

    host?.remove();
    if (player) resizeObs.unobserve(player);

    host = document.createElement('div');
    host.id = 'ytl-karaoke';
    host.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:45;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style>
      <div class="wrap"><div class="box">
        <div class="cur"></div><div class="tr"></div><div class="next"></div>
      </div></div>`;
    ui = {
      wrap: root.querySelector('.wrap'),
      box: root.querySelector('.box'),
      cur: root.querySelector('.cur'),
      tr: root.querySelector('.tr'),
      next: root.querySelector('.next'),
    };
    p.append(host);
    player = p;
    resizeObs.observe(p);
    applyStyle();
    return true;
  }

  function applyStyle() {
    if (!host || !player) return;
    // El tamaño sigue al ancho del reproductor (también en pantalla completa).
    const base = Math.max(14, Math.min(46, player.clientWidth * 0.03));
    host.style.setProperty('--size', `${(base * (SIZE_FACTOR[settings.overlaySize] || 1)).toFixed(1)}px`);
    ui.wrap.dataset.pos = settings.overlayPos;
  }

  function hide() {
    ui?.box.classList.remove('show');
  }

  function render(force = false) {
    if (!settings.overlay || !lines.length || inAd) {
      hide();
      lastIdx = -2;
      return;
    }
    if (!ensureOverlay()) return;

    const idx = YTL.lineIndexAt(lines, lastTime + offset);
    if (idx === lastIdx && !force) return;
    const changed = idx !== lastIdx;
    lastIdx = idx;

    // Antes de la primera línea se muestra solo la siguiente, como aviso.
    const cur = idx >= 0 ? lines[idx].text || '♪' : '';
    const next = settings.overlayNext ? lines[idx + 1]?.text || '' : '';
    const tr = idx >= 0 && trMap ? trMap[lines[idx].text] || '' : '';

    ui.cur.textContent = cur;
    ui.tr.textContent = tr && tr.toLowerCase() !== cur.toLowerCase() ? tr : '';
    ui.next.textContent = next;
    ui.box.classList.toggle('show', Boolean(cur || next));

    if (changed && cur) {
      ui.cur.classList.remove('enter');
      void ui.cur.offsetWidth; // reinicia la animación
      ui.cur.classList.add('enter');
    }
  }

  // ---------- API para content.js ----------

  return {
    onTrack(t) {
      track = t;
      prefSig = '';
      refresh();
    },
    onDuration() {
      if (waitTimer) load();
    },
    onTime(time, ad) {
      lastTime = time;
      inAd = ad;
      render();
    },
  };
})();
