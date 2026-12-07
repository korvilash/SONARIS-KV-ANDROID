# Normas del proyecto

- App solo para Android 16+ (`minSdk 36`). Interfaz y documentación en español.
- `web/js` sin framework ni dependencias (`var`, funciones, promesas); el orden de los scripts importa y
  `android.js` va primero.
- La cola y la lógica de reproducción viven en `web/js/player.js`; Kotlin solo reproduce y expone.
- Todo método nuevo del puente va en `Bridge.kt` y `js/android.js`, y en sus pruebas.
- No cambiar el origen `http://127.0.0.1:38765`: Listen lo admite y de él depende lo guardado.
- La contraseña nunca se guarda ni se envía a Listen o a servicios de letras.
- Nunca versionar claves de firma, tokens, direcciones privadas ni bases de datos.
- Los repositorios SONARIS-KV y SONARIS-KV-IPHONE son de referencia: no se modifican desde aquí.
- No presentar como verificado en un móvil lo que solo se ha probado en emulador.
- Antes de entregar: `node --test` y `./gradlew lintDebug assembleRelease`.
- Al publicar: subir `versionCode` y `versionName` en `app/build.gradle.kts` y adjuntar la APK a la release.
