# Sonaris KV para Android

App Android (APK) de [Sonaris KV](https://github.com/korvilash/SONARIS-KV), el cliente de música para
Navidrome (API Subsonic). Parte de la interfaz móvil de
[SONARIS-KV-IPHONE](https://github.com/korvilash/SONARIS-KV-IPHONE) y añade reproducción nativa.

**Requisitos:** Android 16 o posterior y un Navidrome accesible desde el móvil. Sonaris Listen es opcional
(estadísticas, Social, Ritmo y Wrapped).

## Instalar

1. Desde el móvil, descarga `Sonaris-KV-x.y.z.apk` de [Releases](../../releases/latest) (el repositorio es
   privado: inicia sesión en GitHub).
2. Ábrelo y permite «instalar apps desconocidas» para el navegador o gestor de archivos que uses.
3. Escribe la dirección de Navidrome, tu usuario y contraseña. Con «Mantener la sesión en este móvil» no
   tendrás que volver a escribirlos.

Las versiones nuevas se instalan encima, sin perder la sesión.

## Qué hace de más por ser nativa

- Sigue sonando con la pantalla apagada, con otras apps abiertas o al cerrarla desde recientes.
- Controles en la notificación, pantalla de bloqueo, auriculares, Bluetooth, coche y reloj.
- Encadena las canciones sin silencios.
- Pausa en las llamadas y al desconectar los auriculares.
- Calidad automática real: original con Wi-Fi, AAC con datos móviles.
- Sesión cifrada con el almacén de claves de Android.
- La cola se ordena manteniendo pulsada la carátula o el nombre de una canción.
- Gesto «atrás» de Android y compartir las imágenes del Wrapped.

## Descargas para escuchar sin conexión

- **Descargar**: botón «Descargar» en cada álbum y playlist; para una canción suelta, menú **⋯** (o el del
  reproductor). Lo descargado lleva una flecha ↓ junto al título.
- **Ver y borrar**: **Biblioteca → Descargas**. La papelera quita un álbum o playlist, «Borrar todo» lo
  vacía, y en la propia ficha el botón pasa a quitar la descarga.
- Siguen en segundo plano, con un aviso que permite cancelarlas. Por defecto solo con Wi-Fi. En
  **Ajustes → Descargas** se elige entre calidad original o AAC 256 kbps.
- Una playlist descargada se pone al día al abrirla con conexión.
- Sin conexión, la app abre en Descargas y lo escuchado se apunta en Navidrome al volver la red. Hace falta
  haber iniciado sesión con «Mantener la sesión en este móvil».
- Cada cuenta tiene sus descargas, y se conservan al cerrar sesión. Desinstalar la app las borra.

Solo se ha probado en emulador.

## Escuchar en la tele

Con una tele Samsung y [Sonaris-KV para Tizen](https://github.com/korvilash/SONARIS-KV-TIZEN) 0.1.65 o
posterior, en la misma Wi-Fi:

1. En la tele, abre Sonaris-KV y pulsa **Conectar móvil** (no hace falta iniciar sesión).
2. En el móvil, **Más → Tele** (o el icono de la tele del reproductor) y elige la tuya.

La música suena en la tele y el móvil sigue mandando: cola, letra, temporizador y notificación. Las escuchas
se apuntan solo en el móvil. Al desconectar, la música queda en pausa en el móvil, en el mismo punto.

La tele tiene que poder abrir la misma dirección de Navidrome que el móvil. El volumen se cambia con el
mando de la tele.

## Precarga de la cola

Mientras suena una canción se descargan a la caché de la app las **3 siguientes** de la cola. Si la Wi-Fi o los
datos fallan un rato, siguen sonando. Gasta datos aunque luego las saltes; se desactiva en Ajustes → «Precargar
las 3 siguientes». No ayuda con la canción que ya está sonando a medias ni con una que acabas de elegir, y al
enviar la música a una tele no se usa. Aún no se ha probado en un móvil real.

## Sonaris Listen

La app usa el mismo origen que la de escritorio (`http://127.0.0.1:38765`), que Listen admite por defecto:
**no hay que cambiar nada**. Solo si definiste `SONARIS_LISTEN_CORS_ORIGINS` (por ejemplo para la PWA del
iPhone), comprueba que ese origen sigue en la lista.

## Compilar

Necesita JDK 17, Node.js (solo para las pruebas) y el SDK de Android (`platforms;android-37.0`,
`build-tools;37.0.0`). Indica la ruta del SDK en `local.properties` (`sdk.dir=...`).

```sh
node --test                  # pruebas de la interfaz y del puente
./gradlew assembleDebug      # APK de desarrollo
./gradlew assembleRelease    # APK firmada
```

La firma se lee de `~/.android/sonaris-kv/keystore.properties` (o de la ruta en
`SONARIS_KEYSTORE_PROPERTIES`), con `storeFile`, `storePassword`, `keyAlias` y `keyPassword`.
**Guarda una copia de esa carpeta:** sin la misma clave, Android no deja actualizar la app instalada.

Si el proyecto está en una carpeta sincronizada (OneDrive), define `SONARIS_BUILD_DIR` con una ruta fuera
de ella para evitar bloqueos al compilar.

Para probar sin tu servidor: `node tools/mock-server.js CARPETA_MUSICA` (necesita ffmpeg) y, desde un
emulador, conecta a `http://10.0.2.2:4533` con `admin` / `prueba123`.

Más detalle en [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) y [docs/PRUEBAS.md](docs/PRUEBAS.md).

## Compartir un fragmento de letra
En el reproductor, menú «⋯» › «Compartir fragmento de letra»: se eligen hasta 8 versos seguidos y se crea
una tarjeta con la portada, la canción y el artista, en cuatro estilos y tres formatos (historia 9:16,
publicación 4:5 y cuadrada). Usa la letra que ya está cargada en el reproductor.
«Compartir» abre el menú de Android y «Guardar imagen» la deja en Imágenes › Sonaris KV.

### Publicar desde GitHub Actions

El flujo «APK de Sonaris» se ejecuta manualmente en `main`. Por defecto solo ejecuta
las pruebas, lint y la compilación. Para publicar, prepara un borrador con el tag
`vX.Y.Z`, título, notas y el SHA completo de la punta de `main` como destino, sin
adjuntos ni tag creado. Ejecuta `gh workflow run android-release.yml --ref main -f publish=true`.
Si falla la subida, revisa el borrador antes de repetir. No se reemplazan adjuntos.

La firma se hace en un trabajo separado, sin checkout, en el entorno
`android-release` restringido a la rama `main`. Sus secretos son
`SONARIS_P12_BASE64` (PKCS12 con el alias sonaris) y `SONARIS_P12_PASSWORD`
(contraseña de esa copia). El certificado debe coincidir con la APK 1.8.3.
Conserva la clave original fuera de GitHub. Limita la escritura en main y revisa
los cambios en los flujos antes de integrarlos, pues podrían acceder a la firma.
