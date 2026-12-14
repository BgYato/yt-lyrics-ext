// Content script: detecta la canción en YouTube / YouTube Music y envía
// la canción y el tiempo de reproducción al panel lateral mediante un puerto.

(() => {
  const isMusic = location.hostname === 'music.youtube.com';
  const ports = new Set();
  let currentTrack = null;
  let currentKey = '';
  let video = null;

  // ---------- Detección de la canción ----------

  function getRawInfo() {
    const meta = navigator.mediaSession?.metadata;

    if (isMusic) {
      // YouTube Music trae artista y título separados.
      const title =
        meta?.title || document.querySelector('ytmusic-player-bar .title')?.textContent;
      const byline = document.querySelector('ytmusic-player-bar .byline')?.textContent || '';
      const artist = meta?.artist || byline.split('•')[0];
      return { title: (title || '').trim(), artist: (artist || '').trim(), structured: true };
    }

    // YouTube normal: título del video + nombre del canal.
    const title =
      document.querySelector('ytd-watch-metadata h1 yt-formatted-string')?.textContent ||
      meta?.title ||
      document.title.replace(/\s*-\s*YouTube$/, '');
    const channel =
      document.querySelector('ytd-watch-metadata ytd-channel-name a')?.textContent ||
      document.querySelector('#owner ytd-channel-name a')?.textContent ||
      meta?.artist ||
      '';
    return { title: (title || '').trim(), artist: channel.trim(), structured: false };
  }

  const NOISE =
    /official|oficial|video|vídeo|audio|lyric|letra|visuali[sz]er|videoclip|clip|hd|hq|4k|remaster|explicit|m\/v|mv/i;

  function cleanTitle(s) {
    return s
      // Quita (Official Video), [Lyrics], (Audio Oficial), etc.
      .replace(/\s*[([【][^)\]】]*[)\]】]/g, (m) => (NOISE.test(m) ? '' : m))
      // Quita "ft. X" / "feat. X" (paréntesis incluidos)
      .replace(/\s*[([]?\s*(ft\.?|feat\.?|featuring)\s[^)\]]*[)\]]?/i, '')
      // Quita lo que va después de un "|" o "//"
      .replace(/\s*(\||\/\/).*$/, '')
      .replace(/["“”«»]/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function cleanArtist(s) {
    return s
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/\s*VEVO$/i, '')
      .replace(/\s*(Official|Oficial)$/i, '')
      .replace(/\s*(,|&|\bx\b|\bft\.?|\bfeat\.?).*$/i, '') // solo el artista principal
      .trim();
  }

  function parseTrack() {
    // En YouTube normal solo interesan las páginas de video.
    if (!isMusic && location.pathname !== '/watch') return null;
    const raw = getRawInfo();
    if (!raw.title) return null;

    let artist = raw.artist;
    let title = raw.title;

    if (!raw.structured) {
      // "Artista - Canción (Official Video)"
      const parts = raw.title.split(/\s+[-–—]\s+/);
      if (parts.length >= 2) {
        artist = parts[0];
        title = parts.slice(1).join(' - ');
      }
    }

    return {
      artist: cleanArtist(artist),
      title: cleanTitle(title),
      rawTitle: raw.title,
      rawArtist: raw.artist,
      videoId: new URLSearchParams(location.search).get('v') || '',
    };
  }

  // ---------- Video ----------

  function isAd() {
    return Boolean(document.querySelector('#movie_player.ad-showing, .ad-showing'));
  }

  function getVideo() {
    const v =
      document.querySelector('#movie_player video') ||
      document.querySelector('ytmusic-player video') ||
      document.querySelector('video');
    if (v !== video) {
      video?.removeEventListener('timeupdate', onTime);
      video = v;
      video?.addEventListener('timeupdate', onTime);
    }
    return video;
  }

  function onTime() {
    if (!video) return;
    YTLKaraoke.onTime(video.currentTime, isAd());
    if (!ports.size) return;
    broadcast({ type: 'time', time: video.currentTime, ad: isAd(), paused: video.paused });
  }

  function currentDuration() {
    const v = getVideo();
    if (!v || isAd() || !isFinite(v.duration) || v.duration <= 0) return null;
    return v.duration;
  }

  // ---------- Comunicación ----------

  function broadcast(msg) {
    for (const p of ports) {
      try {
        p.postMessage(msg);
      } catch {
        ports.delete(p);
      }
    }
  }

  function check() {
    // Si la extensión se recargó, este script queda huérfano: se detiene.
    if (!chrome.runtime?.id) {
      clearInterval(timer);
      return;
    }
    getVideo();
    const track = parseTrack();
    const key = track ? `${track.videoId}|${track.rawTitle}|${track.rawArtist}` : '';
    if (key !== currentKey) {
      currentKey = key;
      currentTrack = track;
      if (track) track.duration = currentDuration();
      broadcast({ type: 'track', track });
      YTLKaraoke.onTrack(track);
    } else if (currentTrack && !currentTrack.duration) {
      // La duración puede no estar lista al detectar la canción (o había un anuncio).
      const d = currentDuration();
      if (d) {
        currentTrack.duration = d;
        broadcast({ type: 'duration', duration: d });
        YTLKaraoke.onDuration();
      }
    }
  }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'yt-lyrics') return;
    ports.add(port);
    port.onDisconnect.addListener(() => ports.delete(port));
    port.onMessage.addListener((msg) => {
      if (msg.type === 'seek' && getVideo()) {
        video.currentTime = msg.time;
      } else if (msg.type === 'getTrack') {
        check();
        port.postMessage({ type: 'track', track: currentTrack });
      }
    });
  });

  // YouTube es una SPA: no recarga la página al cambiar de video.
  window.addEventListener('yt-navigate-finish', () => setTimeout(check, 300));
  const timer = setInterval(check, 1000);
  check();
})();
