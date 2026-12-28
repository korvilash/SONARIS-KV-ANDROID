# Arquitectura

## De dónde viene

| Repositorio | Qué aporta |
| --- | --- |
| `SONARIS-KV` | Cliente de escritorio (Electron) y `listen-server` (Python + SQLite) |
| `SONARIS-KV-IPHONE` | Interfaz móvil (PWA) con toda la funcionalidad: base de `web/` |
| `SONARIS-KV-ANDROID` | Esa interfaz dentro de una app nativa con su propio reproductor |

## Reparto

```
web/ (HTML, CSS, JavaScript)          app/ (Kotlin)
  interfaz, cola, letras,               WebHost      sirve web/ y guarda el WebView
  escuchas, Listen, Wrapped             Playback     ExoPlayer + sesión de medios
        │                               PlaybackService  segundo plano y notificación
  js/android.js  ◄── puente ──►         Bridge       lo que la página puede pedir
                                        Secrets      cifrado con Android Keystore
                                        MainActivity márgenes, teclado y «atrás»
```

**La página decide qué suena; Android lo hace sonar.** `js/android.js` ofrece un objeto con la forma de un
`<audio>` sobre ExoPlayer, así que `player.js` conserva la lógica probada de la PWA.

- Cada carga lleva un número (`seq`); los avisos de cargas anteriores se ignoran.
- Unos 30 s antes del final, la página entrega a ExoPlayer la canción siguiente. ExoPlayer la encadena y
  avisa; la página avanza su cola sin volver a cargarla. Si la cola cambia, se sustituye.
- Los botones de la notificación y de los auriculares van a la página, que conoce la cola.
- El WebView pertenece a la aplicación, no a la actividad: sigue vivo al cerrar la pantalla de la app
  mientras suena música.

## Descargas

- `js/downloads.js` decide qué se guarda y lleva, por cuenta, la lista de canciones, álbumes y playlists en
  `localStorage`. `js/downloads-view.js` pinta los botones y la sección.
- `Downloads.kt` baja los archivos de uno en uno a `filesDir/downloads`, con reintentos, bajo el servicio en
  primer plano `DownloadService` (`dataSync`). No guarda direcciones, que llevan credenciales: tras cerrarse
  la app, la página vuelve a pedir lo que falta.
- Al reproducir, la fuente local va antes que las del servidor; si falla, se pasa al servidor.
- Las carátulas se sirven en `/offline/<nombre>`.

## Enviar a la tele

Sonaris Connect permite controlar Tizen con la misma cuenta de Listen. La TV obtiene las letras y el audio con su sesión. Android usa TvPlayer para los controles remotos de la notificación.

## Origen de la página

`http://127.0.0.1:38765`, interceptado dentro del WebView (no se abre ningún puerto). Es el origen de la
app de escritorio, que Sonaris Listen admite por defecto.

## Seguridad

- La página solo ejecuta sus propios scripts (CSP) y no navega fuera de sí misma.
- La contraseña nunca se guarda. El token de sesión de Subsonic se guarda cifrado (AES-GCM). El token de
  Sonaris Listen, si se pide recordarlo, se guarda como en las demás versiones: sin cifrar, en el
  almacenamiento privado de la app.
- Se admite HTTP y certificados instalados por el usuario, para servidores en la red de casa. Fuera de
  ella, usa HTTPS.
- El servicio de medios permite a otras apps controlar la reproducción (lo necesitan el coche o el reloj),
  pero no cargar contenido ni ver la dirección de las carátulas, que lleva credenciales.
- No hay copia de seguridad de los datos de la app.

## Diferencias con la PWA de iPhone

| Cambio | Motivo |
| --- | --- |
| Audio con ExoPlayer, encadenado nativo | Fiable en segundo plano; sin el «relevo» anticipado de iOS |
| Calidad automática por tipo de red | Android sí lo sabe; desaparecen las «redes de confianza» por IP |
| Sesión cifrada | Android Keystore |
| Sin service worker, manifiesto ni pantallas de arranque de iOS | La interfaz va dentro de la APK |
| Sin gesto de borde propio | Lo da el sistema |
