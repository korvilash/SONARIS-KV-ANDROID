# Pruebas de la 1.1.0

## Automáticas

`node --test`: 175 pruebas de la interfaz y del puente de audio (con la parte nativa simulada).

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

## Pendiente: solo se puede comprobar en tu móvil

- [ ] Contra tu Navidrome real, con tus formatos (en especial ALAC y audio de alta resolución).
- [ ] Transcodificación AAC de tu Navidrome.
- [ ] Varias horas sonando con la pantalla apagada (ahorro de batería del fabricante). Si se corta, pon la
      app en «Sin restricciones» en Ajustes → Apps → Sonaris KV → Batería.
- [ ] Auriculares Bluetooth, coche y desconexión de auriculares.
- [ ] Ritmo con dos personas y Social con amigos.

## Límites conocidos

- No hay descargas para escuchar sin conexión.
- Si Android cierra la app, la cola vuelve en pausa y los botones de los auriculares no responden hasta
  tocar reproducir en la app.
- No hay aviso de versión nueva dentro de la app.
