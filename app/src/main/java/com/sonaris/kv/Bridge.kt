package com.sonaris.kv

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.os.Handler
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import androidx.media3.common.util.UnstableApi
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Lo que la página puede pedir a Android (window.SonarisBridge). Las llamadas
 * llegan en un hilo aparte: las que tocan el reproductor o la pantalla se pasan
 * en orden al hilo principal.
 */
@UnstableApi
class Bridge(private val app: SonarisApp, private val web: WebHost, private val main: Handler) {

    private fun onMain(action: () -> Unit) {
        main.post { runCatching(action).onFailure { Log.e("SonarisKV", "Fallo del puente", it) } }
    }

    @JavascriptInterface
    fun load(json: String) = onMain {
        val item = JSONObject(json)
        app.playback.load(
            Track.from(item), item.optLong("startMs"), item.optBoolean("autoplay"), item.optInt("seekAck"),
        )
    }

    @JavascriptInterface
    fun setNext(json: String) = onMain {
        app.playback.setNext(if (json.isEmpty()) null else Track.from(JSONObject(json)))
    }

    @JavascriptInterface
    fun preload(json: String) = onMain {
        val list = JSONArray(json)
        app.playback.preload(
            (0 until list.length()).map { list.getJSONObject(it) }
                .map { Preloader.Item(it.getString("key"), it.getString("url")) }
        )
    }

    @JavascriptInterface
    fun holdPreload(milliseconds: Int) = onMain { app.playback.holdPreload(milliseconds.toLong()) }

    @JavascriptInterface
    fun play() = onMain { app.playback.play() }

    @JavascriptInterface
    fun pause() = onMain { app.playback.pause() }

    @JavascriptInterface
    fun seek(positionMs: Double, ack: Int) = onMain { app.playback.seek(positionMs.toLong(), ack) }

    @JavascriptInterface
    fun unload() = onMain { app.playback.unload() }

    /** Busca teles en la Wi-Fi; la respuesta llega como aviso "tvs". */
    @JavascriptInterface
    fun findTvs(address: String) = onMain {
        TvFinder.search(app, address.trim()) { result -> main.post { web.emit(result) } }
    }

    /** Lo que suena en la tele, para la notificación; con active=false vuelve ExoPlayer. */
    @JavascriptInterface
    fun remote(json: String) = onMain { app.playback.remote(JSONObject(json)) }

    @JavascriptInterface
    fun insets(): String = web.insets

    @JavascriptInterface
    fun network(): String = web.network()

    @JavascriptInterface
    fun version(): String = app.packageManager.getPackageInfo(app.packageName, 0).versionName.orEmpty()

    @JavascriptInterface
    fun encrypt(text: String): String = runCatching { Secrets.encrypt(text) }.getOrDefault("")

    @JavascriptInterface
    fun decrypt(data: String): String = runCatching { Secrets.decrypt(data) }.getOrDefault("")

    @JavascriptInterface
    fun setBackEnabled(enabled: Boolean) = onMain { web.backEnabled = enabled }

    @JavascriptInterface
    fun copy(text: String) = onMain {
        app.getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText("Sonaris KV", text))
    }

    @JavascriptInterface
    fun shareImage(base64: String, name: String) = onMain {
        val activity = web.activity ?: return@onMain
        val folder = File(app.cacheDir, "share").apply { mkdirs() }
        val file = File(folder, name.replace(Regex("[^A-Za-z0-9._-]"), "-").takeLast(60).ifEmpty { "sonaris.png" })
        file.writeBytes(Base64.decode(base64, Base64.DEFAULT))
        val uri = FileProvider.getUriForFile(app, "${app.packageName}.files", file)
        val send = Intent(Intent.ACTION_SEND)
            .setType("image/png")
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        send.clipData = ClipData.newRawUri("", uri)
        activity.startActivity(Intent.createChooser(send, null))
    }
}
