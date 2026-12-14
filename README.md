# YT Lyrics

Extensión de navegador (Manifest V3) que muestra en el panel lateral la letra de la canción que suena en **YouTube** o **YouTube Music**. Si existe la versión sincronizada, la letra avanza con el video como en un karaoke.

Las letras salen de [LRCLIB](https://lrclib.net), que es gratis y no necesita API key.

## Instalación (modo desarrollo)

1. Abre `chrome://extensions` (o `edge://extensions` o `brave://extensions`).
2. Activa el **Modo de desarrollador**.
3. Pulsa **Cargar extensión sin empaquetar** y elige esta carpeta.
4. Abre un video musical y haz clic en el ícono de la extensión para abrir el panel.

> Las pestañas de YouTube que ya estaban abiertas hay que recargarlas una vez.

## Uso

- **Clic en una línea**: el video salta a ese momento.
- **✎**: corrige el artista o la canción si la detección automática falló.
- **− / +**: ajusta el desfase de la letra sincronizada en pasos de 0,5 s.
- Si haces scroll a mano, el auto-scroll se pausa unos segundos.

## Estructura

| Archivo | Función |
|---|---|
| `manifest.json` | Permisos: `sidePanel`, `storage` y acceso a `lrclib.net` |
| `content.js` | Detecta la canción (título y canal o `mediaSession`), limpia el título, envía el tiempo del video y maneja la navegación SPA de YouTube |
| `background.js` | Consulta LRCLIB (`/get` → `/search` por campos → búsqueda libre), elige la versión por duración y guarda una caché en `chrome.storage` |
| `sidepanel.*` | Interfaz: interpreta el formato LRC, resalta la línea actual y ofrece búsqueda manual y desfase |
| `icons/` | Íconos PNG |

## Cómo se identifica la canción

- **YouTube Music**: usa `navigator.mediaSession.metadata` (artista y título ya vienen separados).
- **YouTube**: toma el título del video con la forma `Artista - Canción (Official Video)`, lo separa por el guion y quita ruido como `(Official Video)`, `[Lyrics]`, `ft. X` o `| 2017`. Si el título no tiene guion, usa el nombre del canal como artista, quitándole sufijos como `VEVO` o `- Topic`.
- La duración del video ayuda a elegir la versión correcta. Durante los anuncios no se tiene en cuenta.
