# Pruebas de la 1.2.0

## Automáticas

`node --test`: 181 pruebas de la interfaz y del puente de audio (con la parte nativa simulada).

## Emulador Android 16 (API 36)

Contra un Navidrome **simulado** (`tools/mock-server.js`) y el Sonaris Listen **real** del repositorio de
escritorio.

- Inicio de sesión, sesión cifrada y restauración de la cola tras cerrar el proceso.
- Reproducción FLAC y AAC transcodificado; saltar dentro de una transcodificación.
- Pantalla apagada: encadenado de canciones y órdenes de reproducir, pausa, anterior y siguiente.
- Cierre desde recientes mientras suena.
- Notificación con carátula y barra de progreso.
- Llamada entrante (pausa y reanuda), temporizador de apagado, cambio Wi-Fi/datos y corte de red.
- Letras, gesto «atrás», teclado, Estadísticas, Wrapped (historias y compartir), Ritmo y ordenar playlists.
- APK de release (minimizada): sesión, reproducción en segundo plano, controles y cierre de sesión.
- Búsquedas recientes (1.1.0): guardar canción, álbum y artista, abrirlos, quitarlos, conservarlos tras
  cerrar la app y actualizar encima de la 1.0.0 sin perder la sesión.

## Enviar a la tele (1.2.0)

- En una tele Samsung real (65" QLED) y un móvil real: **solo la conexión** (encontrarla y hablarse), con
  una versión de prueba anterior.
- Con la app de la tele en un navegador del PC, Smart View simulado y el móvil en el emulador: reproducir,
  letra, encadenar con el móvil bloqueado, controles de la notificación y del mando, saltar, desconectar
  desde cada lado, reconectar y escuchas registradas solo por el móvil.
- [ ] **Falta oírlo en la tele real** y una sesión larga con el móvil bloqueado.

## Precarga de la cola (1.3.0)

- `node --test`: la página pide las 3 siguientes y ninguna a la tele.
- `Preloader.kt` ejecutado en el PC con sustitutos de `Handler` y `Context` contra un servidor local: orden,
  cortes a medias, respuestas de error, archivos enormes, cambios de cola y atascos.
- [ ] **Sin probar en emulador ni en móvil**: reproducir desde el archivo descargado, cortar la red con la
  pantalla apagada y adelantar dentro de una transcodificación precargada.

## Descargas (1.6.0)

Emulador Android 16, contra el Navidrome simulado:

- Álbum, playlist, canción suelta y pistas de 15 minutos; calidad original, AAC y `.wv` convertido.
- Borrar por álbum, canción, «Borrar todo» y mientras suena.
- Datos móviles con «solo Wi-Fi», cancelar desde el aviso, cerrar la app a medias, pantalla apagada, caída
  del servidor, cerrar sesión y volver a entrar.
- Sin red: abrir la app, reproducir con la pantalla apagada y enviar las escuchas al reconectar.

## Pendiente: solo se puede comprobar en tu móvil

- [ ] Descargas: un álbum grande real, ahorro de batería del fabricante y poco espacio libre.

- [ ] Contra tu Navidrome real, con tus formatos (en especial ALAC y audio de alta resolución).
- [ ] Transcodificación AAC de tu Navidrome.
- [ ] Varias horas sonando con la pantalla apagada (ahorro de batería del fabricante). Si se corta, pon la
      app en «Sin restricciones» en Ajustes → Apps → Sonaris KV → Batería.
- [ ] Auriculares Bluetooth, coche y desconexión de auriculares.
- [ ] Ritmo con dos personas y Social con amigos.

## Límites conocidos

- Sin conexión solo hay Descargas: Inicio, Descubrir, Buscar y la biblioteca del servidor no se consultan.
- Las letras sin conexión solo salen si ya se habían visto.
- Una descarga a medias vuelve a empezar desde cero para esa canción.
- Con la app cerrada del todo las descargas se paran y siguen al abrirla.
- Una canción que Navidrome no puede entregar detiene la cola con un aviso; no salta a la siguiente.
- Durante una llamada el audio se pausa, pero el botón de la app sigue marcando «reproduciendo».
- Si Android cierra la app, la cola vuelve en pausa y los botones de los auriculares no responden hasta
  tocar reproducir en la app.
- No hay aviso de versión nueva dentro de la app.

## Compartir fragmento de letra
En Chromium emulando un Pixel 7 y en el emulador de Android, con letra simulada: selección, tarjeta,
guardado en Imágenes › Sonaris KV, apertura del menú nativo, gesto «atrás» y que la música siga.
Por probar en el móvil: compartir de verdad en Instagram y WhatsApp.
