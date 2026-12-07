package com.sonaris.kv

import androidx.media3.common.util.UnstableApi
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

/** Servicio en primer plano que permite seguir sonando en segundo plano. */
@UnstableApi
class PlaybackService : MediaSessionService() {
    private val session get() = (application as SonarisApp).playback.session

    override fun onCreate() {
        super.onCreate()
        setMediaNotificationProvider(
            DefaultMediaNotificationProvider.Builder(this).build()
                .apply { setSmallIcon(R.drawable.ic_notification) }
        )
        addSession(session)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo) = session
}
