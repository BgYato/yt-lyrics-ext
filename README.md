# YT Lyrics

Extensión de navegador (Manifest V3) que muestra en el panel lateral la letra de la canción que suena en **YouTube** o **YouTube Music**. Si existe la versión sincronizada, la letra avanza con el video como en un karaoke.

Las letras salen de [LRCLIB](https://lrclib.net), que es gratis y no necesita API key. La traducción usa el traductor integrado de Chrome cuando está disponible y, si no, [MyMemory](https://mymemory.translated.net).

## Instalación (modo desarrollo)

1. Abre `chrome://extensions` (o `edge://extensions` o `brave://extensions`).
2. Activa el **Modo de desarrollador**.
3. Pulsa **Cargar extensión sin empaquetar** y elige esta carpeta.
4. Abre un video musical y haz clic en el ícono de la extensión para abrir el panel.

> Las pestañas de YouTube que ya estaban abiertas hay que recargarlas una vez.

## Uso

- **Clic en una línea**: el video salta a ese momento.
- **✎**: corrige el artista o la canción. La corrección **se recuerda para ese video**; con *Olvidar corrección* vuelve a la detección automática.
- **Selector de versión**: LRCLIB suele tener varias versiones de la misma canción (álbum, en vivo, otra duración). La que elijas **se recuerda para ese video**.
- **− / +**: ajusta el desfase de la letra sincronizada en pasos de 0,5 s. El desfase **se guarda para ese video y esa versión de la letra**.
- **Traducir**: muestra la traducción debajo de cada línea en el idioma elegido. Si la letra ya está en ese idioma, lo indica. Las traducciones quedan en caché.
- **Karaoke** (ícono de pantalla): muestra la línea actual, su traducción y la siguiente **encima del video**, también en pantalla completa. Sigue funcionando aunque cierres el panel. Solo aparece con letras sincronizadas y se oculta durante los anuncios.
- **Copiar** (ícono de copiar): copia la letra al portapapeles con título y artista, y con la traducción si está activa.
- **Ajustes** (ícono de controles):
  - *Lectura*: tamaño de letra, alineación (izquierda o centro) y tema (oscuro, claro o el del sistema).
  - *Karaoke*: activarlo, tamaño, posición (abajo o arriba) y si se muestra la línea siguiente.
- Si haces scroll a mano, el auto-scroll se pausa unos segundos.

### Sobre la traducción

El karaoke usa la traducción que ya hizo el panel, así que no gasta cuota del traductor. Si activas la traducción con el panel cerrado, aparecerá sobre el video la próxima vez que abras el panel en esa canción.

1. **Traductor integrado de Chrome** (Chrome 138 o superior): funciona en el equipo y no tiene límites. La primera vez puede descargar el modelo de cada par de idiomas.
2. **MyMemory** (respaldo para otros navegadores, o si el anterior no está disponible): es gratis, pero tiene una cuota diaria de unos 5.000 caracteres, lo que alcanza para varias canciones al día.

## Estructura

| Archivo | Función |
|---|---|
| `manifest.json` | Permisos: `sidePanel`, `storage` y acceso a `lrclib.net` y `api.mymemory.translated.net` |
| `shared.js` | Utilidades comunes: ajustes por defecto, claves de almacenamiento y lectura del formato LRC |
| `karaoke.js` | Letra sobre el reproductor (shadow DOM), sincronizada con el video y con las preferencias guardadas |
| `content.js` | Detecta la canción (título y canal o `mediaSession`), limpia el título, envía el tiempo del video y maneja la navegación SPA de YouTube |
| `background.js` | Aplica las preferencias de cada video (`resolve`), consulta LRCLIB (`/get` → `/search` por campos → búsqueda libre), elige la versión por duración, guarda una caché en `chrome.storage` y traduce con MyMemory como respaldo |
| `sidepanel.*` | Interfaz: interpreta el formato LRC, resalta la línea actual, guarda las preferencias de cada video (corrección, versión, desfase) y muestra la traducción |
| `icons/` | Íconos PNG |

## Cómo se identifica la canción

- **YouTube Music**: usa `navigator.mediaSession.metadata` (artista y título ya vienen separados).
- **YouTube**: toma el título del video con la forma `Artista - Canción (Official Video)`, lo separa por el guion y quita ruido como `(Official Video)`, `[Lyrics]`, `ft. X` o `| 2017`. Si el título no tiene guion, usa el nombre del canal como artista, quitándole sufijos como `VEVO` o `- Topic`.
- La duración del video ayuda a elegir la versión correcta. Durante los anuncios no se tiene en cuenta.
