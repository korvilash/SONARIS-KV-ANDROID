# Sonaris KV para Android

App Android (APK) de [Sonaris KV](https://github.com/korvilash/SONARIS-KV), el cliente de música para
Navidrome (API Subsonic). Parte de la interfaz móvil de
[SONARIS-KV-IPHONE](https://github.com/korvilash/SONARIS-KV-IPHONE) y añade reproducción nativa.

**Requisitos:** Android 16 o posterior y un Navidrome accesible desde el móvil. Sonaris Listen es opcional
(estadísticas, Social, Ritmo y Wrapped).

## Instalar

1. Desde el móvil, descarga `Sonaris-KV-1.0.0.apk` de [Releases](../../releases/latest) (el repositorio es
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
- Gesto «atrás» de Android y compartir las imágenes del Wrapped.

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
