// Utilidades compartidas entre el service worker (importScripts), el content
// script (se carga antes que content.js) y el panel lateral (<script>).

// eslint-disable-next-line no-var
var YTL = (() => {
  const LANGS = ['es', 'en', 'pt', 'fr', 'it', 'de', 'ja', 'ko'];
  const navLang = (self.navigator?.language || 'es').split('-')[0];

  const DEFAULT_SETTINGS = {
    // Traducción
    translate: false,
    lang: LANGS.includes(navLang) ? navLang : 'es',
    // Lectura en el panel
    fontScale: 1, // 0.85 | 1 | 1.2 | 1.4
    align: 'left', // left | center
    theme: 'dark', // dark | light | auto
    // Karaoke sobre el video
    overlay: false,
    overlaySize: 'm', // s | m | l
    overlayPos: 'bottom', // bottom | top
    overlayNext: true, // mostrar la línea siguiente
  };

  // Clave de almacenamiento con las preferencias de un video
  // (corrección manual, versión elegida y desfase).
  function videoKey(t) {
    return 'vid:' + (t.videoId || `${t.rawArtist}|${t.rawTitle}`.toLowerCase());
  }

  // Clave de la traducción en caché de una letra.
  function translationKey(lyricsId, lang) {
    return `tr:${lyricsId}:${lang}`;
  }

  async function loadSettings() {
    const { settings } = await chrome.storage.local.get('settings');
    return { ...DEFAULT_SETTINGS, ...settings };
  }

  // "[01:23.45] texto" → [{ t: 83.45, text: 'texto' }], ordenado por tiempo.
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

  // Índice de la última línea cuyo tiempo ya pasó (búsqueda binaria), o -1.
  function lineIndexAt(lines, t) {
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
    return idx;
  }

  return { LANGS, DEFAULT_SETTINGS, videoKey, translationKey, loadSettings, parseLRC, lineIndexAt };
})();
