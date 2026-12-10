package com.sonaris.kv

import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi

/** Mantiene vivas las descargas con la app en segundo plano y muestra su progreso. */
@OptIn(UnstableApi::class)
class DownloadService : Service() {
    private val downloads get() = (application as SonarisApp).downloads

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Hay que ponerse en primer plano antes de cualquier otra cosa.
        startForeground(
            Downloads.NOTIFICATION_ID, downloads.notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
        )
        downloads.serviceStarted(this)
        if (intent?.action == CANCEL) downloads.cancelAll()
        if (!downloads.busy) {
            downloads.serviceStopped()
            stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        downloads.serviceStopped()
        stopSelf()
    }

    companion object {
        const val CANCEL = "com.sonaris.kv.CANCELAR_DESCARGAS"
    }
}
