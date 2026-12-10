package com.sonaris.kv

import android.app.Application
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi

/**
 * El reproductor y la página viven lo que viva el proceso, no la actividad: así la
 * cola sigue avanzando aunque se cierre la pantalla de la app con la música puesta.
 */
@OptIn(UnstableApi::class)
class SonarisApp : Application() {
    val playback by lazy { Playback(this) }
    val web by lazy { WebHost(this) }
    val downloads by lazy { Downloads(this) }
}
