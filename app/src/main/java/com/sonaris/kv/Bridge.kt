package com.sonaris.kv

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Environment
import android.os.Handler
import android.util.Base64
import android.provider.MediaStore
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

    /** Descargas: { wifiOnly, items: [{ name, url, title }] }. */
    @JavascriptInterface
    fun download(json: String) = onMain {
        val request = JSONObject(json)
        val items = request.getJSONArray("items")
        if (items.length() > 0) askNotifications()
        app.downloads.add(
            (0 until items.length()).map { items.getJSONObject(it) }
                .map { Downloads.Item(it.getString("name"), it.getString("url"), it.optString("title")) },
            request.optBoolean("wifiOnly", true),
        )
    }

    @JavascriptInterface
    fun cancelDownloads(json: String) = onMain { app.downloads.cancel(names(json)) }

    @JavascriptInterface
    fun deleteDownloads(json: String) = onMain { app.downloads.delete(names(json)) }

    /** { nombre: bytes } de lo descargado. */
    @JavascriptInterface
    fun downloadedFiles(): String = app.downloads.list()

    /** Dirección file:// de la carpeta de descargas, para el reproductor. */
    @JavascriptInterface
    fun downloadFolder(): String = "file://" + Uri.encode(app.downloads.folder.absolutePath, "/") + "/"

    private fun names(json: String): List<String> {
        val list = JSONArray(json)
        return (0 until list.length()).map { list.getString(it) }
    }

    private var askedNotifications = false

    // Sin el permiso las descargas funcionan igual, pero no se ve su aviso.
    private fun askNotifications() {
        val activity = web.activity ?: return
        val permission = android.Manifest.permission.POST_NOTIFICATIONS
        if (askedNotifications || activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) return
        askedNotifications = true
        activity.requestPermissions(arrayOf(permission), 1)
    }

    @JavascriptInterface
    fun play() = onMain { app.playback.play() }

    @JavascriptInterface
    fun pause() = onMain { app.playback.pause() }

    @JavascriptInterface
    fun connectVolume(level: Double) = onMain {
        if (level.isFinite()) app.playback.player.volume = level.coerceIn(0.0, 1.0).toFloat()
    }

    @JavascriptInterface
    fun seek(positionMs: Double, ack: Int) = onMain { app.playback.seek(positionMs.toLong(), ack) }

    /** Velocidad de reproducción (sin cambiar el tono): Ritmo la usa para alcanzar al anfitrión. */
    @JavascriptInterface
    fun speed(rate: Double) = onMain { app.playback.speed(rate.toFloat()) }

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

    /** Guarda un PNG en Imágenes/Sonaris KV. En Android 16 no hace falta ningún permiso. */
    @JavascriptInterface
    fun saveImage(base64: String, name: String): Boolean = runCatching {
        val bytes = Base64.decode(base64, Base64.DEFAULT)
        val resolver = app.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, safeName(name))
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Sonaris KV")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val uri = checkNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values))
        try {
            checkNotNull(resolver.openOutputStream(uri)).use { it.write(bytes) }
            val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
            resolver.update(uri, done, null, null)
        } catch (error: Exception) {
            resolver.delete(uri, null, null)
            throw error
        }
        true
    }.onFailure { Log.e("SonarisKV", "No se pudo guardar la imagen", it) }.getOrDefault(false)

    private fun safeName(name: String): String =
        name.replace(Regex("[^A-Za-z0-9._-]"), "-").takeLast(60).ifEmpty { "sonaris.png" }

    @JavascriptInterface
    fun shareImage(base64: String, name: String) = onMain {
        val activity = web.activity ?: return@onMain
        val folder = File(app.cacheDir, "share").apply { mkdirs() }
        val file = File(folder, safeName(name))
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
