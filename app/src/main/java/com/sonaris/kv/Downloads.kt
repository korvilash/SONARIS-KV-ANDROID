package com.sonaris.kv

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Canciones y carátulas guardadas para escuchar sin conexión. Qué se descarga lo
 * decide la página (js/downloads.js): aquí solo se bajan, se listan y se borran
 * archivos. Todo se llama desde el hilo principal salvo list() y file().
 */
@OptIn(UnstableApi::class)
class Downloads(private val app: SonarisApp) {
    data class Item(val name: String, val url: String, val title: String)

    private class Job(val item: Item) {
        val abandoned = AtomicBoolean(false)
    }

    private class Rejected(message: String) : IOException(message)

    val folder = File(app.filesDir, "downloads").apply {
        mkdirs()
        // Lo que quedara a medias no sirve.
        listFiles { file -> file.name.endsWith(PART) }?.forEach { it.delete() }
    }

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val queue = LinkedHashMap<String, Item>()
    private val attempts = HashMap<String, Int>()
    private var active: Job? = null
    private var wifiOnly = true
    private var waiting = false
    private var total = 0
    private var finished = 0
    private var serviceRunning = false
    private var service: Service? = null

    private val connectivity = app.getSystemService(ConnectivityManager::class.java)
    private val notifications = app.getSystemService(NotificationManager::class.java).apply {
        createNotificationChannel(NotificationChannel(CHANNEL, "Descargas", NotificationManager.IMPORTANCE_LOW))
    }
    private val awake = app.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SonarisKV:descargas").apply { setReferenceCounted(false) }

    private val retry = Runnable { pump() }

    val busy get() = active != null || queue.isNotEmpty()

    /** El archivo ya descargado, o null. */
    fun file(name: String): File? =
        if (NAME.matches(name)) File(folder, name).takeIf { it.isFile } else null

    /** Nombre y tamaño de todo lo descargado. */
    fun list(): String {
        val result = JSONObject()
        folder.listFiles()?.forEach { if (it.isFile && !it.name.endsWith(PART)) result.put(it.name, it.length()) }
        return result.toString()
    }

    fun add(items: List<Item>, onlyUnmetered: Boolean) {
        wifiOnly = onlyUnmetered
        items.forEach { item ->
            if (!NAME.matches(item.name)) return@forEach
            val existing = file(item.name)
            if (existing != null) {
                send("done") { put("name", item.name).put("size", existing.length()) }
            } else if (!downloading(item.name) && queue.put(item.name, item) == null) {
                attempts.remove(item.name)
                total += 1
            }
        }
        // Un cambio de ajuste puede desbloquear lo que estaba esperando Wi-Fi.
        main.removeCallbacks(retry)
        if (busy) startService()
        pump()
    }

    // La que se está cancelando no cuenta: si se vuelve a pedir, entra otra vez en la cola.
    private fun downloading(name: String) = active?.let { it.item.name == name && !it.abandoned.get() } ?: false

    fun cancel(names: Collection<String>) {
        names.forEach { name ->
            if (queue.remove(name) != null) total -= 1
            val job = active
            if (job != null && job.item.name == name) job.abandoned.set(true)
        }
        if (queue.isEmpty()) main.removeCallbacks(retry)
        pump()
    }

    fun delete(names: Collection<String>) {
        cancel(names)
        names.forEach { file(it)?.delete() }
    }

    /** El botón «Cancelar» de la notificación: la página también tiene que olvidarlo. */
    fun cancelAll() {
        cancel(queue.keys.toList() + listOfNotNull(active?.item?.name))
        send("cancelled")
    }

    private fun pump() {
        if (active != null) return
        val item = queue.values.firstOrNull()
        if (item == null) {
            finishBatch()
            return
        }
        if (!allowed()) {
            if (!waiting) {
                waiting = true
                send("waiting") { put("wifi", wifiOnly) }
                notifyProgress()
            }
            if (awake.isHeld) awake.release()
            main.removeCallbacks(retry)
            main.postDelayed(retry, WAIT_MS)
            return
        }
        waiting = false
        queue.remove(item.name)
        val job = Job(item)
        active = job
        awake.acquire(WAKE_MS)
        notifyProgress()
        send("started") { put("name", item.name) }
        worker.execute {
            val result = runCatching { download(job) }
            main.post { done(job, result) }
        }
    }

    private fun done(job: Job, result: Result<File>) {
        active = null
        val name = job.item.name
        if (job.abandoned.get()) {
            total -= 1
            result.getOrNull()?.delete()
        } else {
            val file = result.getOrNull()
            val error = result.exceptionOrNull()
            if (file != null) {
                finished += 1
                send("done") { put("name", name).put("size", file.length()) }
            } else if (error is Rejected) {
                fail(name, error.message.orEmpty())
            } else if (!allowed()) {
                // Se cortó por cambiar de red: se reintenta cuando vuelva.
                requeue(job.item)
            } else {
                val count = (attempts[name] ?: 0) + 1
                attempts[name] = count
                if (count >= MAX_ATTEMPTS) {
                    fail(name, "No se pudo conectar")
                } else {
                    Log.w("SonarisKV", "Descarga cortada, se reintenta: ${error?.javaClass?.simpleName}")
                    requeue(job.item)
                    main.removeCallbacks(retry)
                    main.postDelayed(retry, RETRY_MS * count)
                    return
                }
            }
        }
        pump()
    }

    private fun requeue(item: Item) {
        // Vuelve a ser la primera de la cola.
        val rest = queue.values.toList()
        queue.clear()
        queue[item.name] = item
        rest.forEach { queue[it.name] = it }
    }

    private fun fail(name: String, message: String) {
        total -= 1
        send("failed") { put("name", name).put("error", message) }
    }

    private fun finishBatch() {
        total = 0
        finished = 0
        waiting = false
        attempts.clear()
        if (awake.isHeld) awake.release()
        // Si aún no ha llegado a arrancar, se parará solo: pararlo antes de que muestre
        // su aviso haría que Android cerrase la app.
        service?.let {
            it.stopSelf()
            serviceStopped()
        }
        send("idle")
    }

    private fun allowed(): Boolean {
        val capabilities = connectivity.getNetworkCapabilities(connectivity.activeNetwork) ?: return false
        if (!wifiOnly) return true
        return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) ||
            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_TEMPORARILY_NOT_METERED)
    }

    /** En el hilo de descarga. */
    private fun download(job: Job): File {
        val item = job.item
        val part = File(folder, item.name + PART)
        val connection = URL(item.url).openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            connection.setRequestProperty("User-Agent", "SonarisKV-Android")
            val code = connection.responseCode
            if (code in 400..499) throw Rejected("El servidor respondió $code")
            if (code != HttpURLConnection.HTTP_OK) throw IOException("HTTP $code")
            // Navidrome responde a un error con 200 y un texto: eso no es una canción.
            val type = connection.contentType.orEmpty()
            if (listOf("json", "xml", "text").any { it in type }) throw Rejected("El servidor no devolvió el archivo")
            val expected = connection.contentLengthLong
            if (expected > 0 && expected > folder.usableSpace - MARGIN) throw Rejected("No queda espacio")
            var total = 0L
            var checked = 0L
            connection.inputStream.use { input ->
                part.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        if (job.abandoned.get()) throw IOException("Cancelada")
                        total += read
                        if (total - checked > CHECK_EVERY) {
                            checked = total
                            if (folder.usableSpace < MARGIN) throw Rejected("No queda espacio")
                            if (!allowed()) throw IOException("Ya no hay red permitida")
                        }
                        output.write(buffer, 0, read)
                    }
                }
            }
            if (total == 0L || (expected > 0 && total != expected)) throw IOException("Archivo incompleto")
            val file = File(folder, item.name)
            if (job.abandoned.get() || !part.renameTo(file)) throw IOException("No se pudo guardar")
            return file
        } finally {
            part.delete()
            connection.disconnect()
        }
    }

    private fun startService() {
        if (serviceRunning) return
        // Desde segundo plano Android puede negarlo: se descarga igual mientras viva la app.
        serviceRunning = runCatching { app.startForegroundService(Intent(app, DownloadService::class.java)) }
            .isSuccess
    }

    fun serviceStarted(started: Service) {
        service = started
        serviceRunning = true
    }

    /** Se ha parado: al terminar o por el límite diario de Android. */
    fun serviceStopped() {
        service = null
        serviceRunning = false
    }

    fun notification(): Notification {
        val open = PendingIntent.getActivity(
            app, 0, Intent(app, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        val cancel = PendingIntent.getForegroundService(
            app, 1, Intent(app, DownloadService::class.java).setAction(DownloadService.CANCEL),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val text = when {
            waiting && wifiOnly -> "Esperando Wi-Fi"
            waiting -> "Esperando conexión"
            else -> active?.item?.title.orEmpty()
        }
        return Notification.Builder(app, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Descargando ${(finished + 1).coerceAtMost(total.coerceAtLeast(1))} de $total")
            .setContentText(text)
            .setProgress(total, finished, false)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(Notification.Action.Builder(null, "Cancelar", cancel).build())
            .build()
    }

    private fun notifyProgress() {
        if (serviceRunning && total > 0) notifications.notify(NOTIFICATION_ID, notification())
    }

    private inline fun send(state: String, extra: JSONObject.() -> Unit = {}) {
        app.web.emit(JSONObject().put("type", "download").put("state", state).apply(extra))
    }

    companion object {
        const val NOTIFICATION_ID = 7
        private const val CHANNEL = "descargas"
        private const val PART = ".part"
        private val NAME = Regex("[A-Za-z0-9_-]{1,200}")
        private const val MARGIN = 200L * 1024 * 1024
        private const val CHECK_EVERY = 1024L * 1024
        private const val MAX_ATTEMPTS = 4
        private const val RETRY_MS = 5_000L
        private const val WAIT_MS = 5_000L
        private const val WAKE_MS = 30 * 60 * 1000L
    }
}
