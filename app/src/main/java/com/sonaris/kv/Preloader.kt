package com.sonaris.kv

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * Baja por adelantado las próximas canciones de la cola a la caché de la app, para
 * que un bache de la conexión no pare la música. La página decide cuáles; aquí
 * solo se descargan. Se llama siempre desde el hilo principal.
 */
class Preloader(context: Context, private val onReady: (String) -> Unit) {
    data class Item(val key: String, val url: String)

    // Lo que quedase de otra vez no se reutiliza.
    private val folder = File(context.cacheDir, "preload").apply { deleteRecursively(); mkdirs() }
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val ready = HashMap<String, File>()
    private val tooBig = HashSet<String>()
    private var downloading = false
    private var failures = 0

    // Los lee el hilo de descarga para abandonar la que ya no interesa.
    @Volatile private var wanted = emptyList<Item>()
    @Volatile private var pausedUntil = 0L

    private val retry = Runnable { pump() }

    /** items en el orden en que van a sonar; inUse son las que tiene el reproductor. */
    fun sync(items: List<Item>, inUse: Set<String>) {
        wanted = items
        val keep = items.mapTo(HashSet()) { it.key }.apply { addAll(inUse) }
        ready.keys.filter { it !in keep }.forEach { discard(it) }
        pump()
    }

    fun fileFor(key: String): File? = ready[key]?.takeIf { it.exists() }

    fun discard(key: String) {
        ready.remove(key)?.delete()
    }

    /** La canción que suena se está atascando: toda la conexión para ella. */
    fun hold(milliseconds: Long) {
        pausedUntil = SystemClock.elapsedRealtime() + milliseconds
        schedule(milliseconds)
    }

    private fun schedule(milliseconds: Long) {
        main.removeCallbacks(retry)
        main.postDelayed(retry, milliseconds)
    }

    private fun pump() {
        if (downloading || SystemClock.elapsedRealtime() < pausedUntil) return
        if (ready.values.sumOf { it.length() } >= MAX_TOTAL) return
        val item = wanted.firstOrNull { it.key !in ready && it.key !in tooBig } ?: return
        downloading = true
        worker.execute {
            val result = runCatching { download(item) }
            main.post { finished(item, result) }
        }
    }

    private fun finished(item: Item, result: Result<File>) {
        downloading = false
        val stillWanted = wanted.any { it.key == item.key }
        val file = result.getOrNull()
        if (file != null) {
            failures = 0
            if (stillWanted) {
                ready[item.key] = file
                onReady(item.key)
            } else {
                file.delete()
            }
        } else if (result.exceptionOrNull() is TooBig) {
            tooBig.add(item.key)
        } else if (stillWanted && SystemClock.elapsedRealtime() >= pausedUntil) {
            // Sin conexión: se insiste cada vez más despacio.
            val delay = RETRY_MS[failures.coerceAtMost(RETRY_MS.size - 1)]
            failures += 1
            pausedUntil = SystemClock.elapsedRealtime() + delay
            schedule(delay)
        }
        pump()
    }

    private fun download(item: Item): File {
        val name = MessageDigest.getInstance("SHA-1").digest(item.key.toByteArray())
            .joinToString("") { "%02x".format(it) }
        val part = File(folder, "$name.part")
        val connection = URL(item.url).openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 15_000
            connection.readTimeout = 20_000
            connection.setRequestProperty("User-Agent", "SonarisKV-Android")
            if (connection.responseCode != HttpURLConnection.HTTP_OK) throw IOException("HTTP ${connection.responseCode}")
            // Navidrome responde a un error con 200 y un texto: eso no es una canción.
            val type = connection.contentType.orEmpty()
            if (listOf("json", "xml", "text").any { it in type }) throw IOException("Respuesta sin audio")
            val expected = connection.contentLengthLong
            if (expected > MAX_FILE) throw TooBig()
            var total = 0L
            connection.inputStream.use { input ->
                part.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        if (wanted.none { it.key == item.key } || SystemClock.elapsedRealtime() < pausedUntil) {
                            throw IOException("Descarga abandonada")
                        }
                        total += read
                        if (total > MAX_FILE) throw TooBig()
                        output.write(buffer, 0, read)
                    }
                }
            }
            if (total == 0L || (expected > 0 && total != expected)) throw IOException("Canción incompleta")
            val file = File(folder, name)
            if (!part.renameTo(file)) throw IOException("No se pudo guardar")
            return file
        } finally {
            part.delete()
            connection.disconnect()
        }
    }

    private class TooBig : IOException("Demasiado grande para precargarla")

    private companion object {
        const val MAX_FILE = 250L * 1024 * 1024
        const val MAX_TOTAL = 400L * 1024 * 1024
        val RETRY_MS = longArrayOf(5_000, 15_000, 30_000, 60_000)
    }
}
