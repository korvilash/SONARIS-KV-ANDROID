package com.sonaris.kv

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.util.BitmapLoader
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.session.CacheBitmapLoader
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaController
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionToken
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONObject

/** Una canción tal como la describe la página (ver describe() en android.js). */
data class Track(
    val seq: Int,
    val url: String,
    val offsetMs: Long,
    val durationMs: Long,
    val title: String,
    val artist: String,
    val album: String,
    val artwork: String,
    val key: String,
) {
    companion object {
        fun from(json: JSONObject) = Track(
            json.getInt("seq"), json.getString("url"), json.optLong("offsetMs"),
            json.optLong("durationMs"), json.optString("title"), json.optString("artist"),
            json.optString("album"), json.optString("artwork"), json.optString("key"),
        )
    }
}

/**
 * ExoPlayer y la sesión de medios. La cola la decide la página: aquí solo hay la
 * canción actual y, cerca del final, la siguiente. Todo se usa en el hilo principal.
 */
@UnstableApi
class Playback(private val app: SonarisApp) {
    private val main = Handler(Looper.getMainLooper())
    private val tracks = HashMap<Int, Track>()
    private var seekAck = 0
    private var service: ListenableFuture<MediaController>? = null
    private val preloader = Preloader(app) { key -> useDownloaded(key) }

    private var player = newPlayer(true)

    private fun newPlayer(focus: Boolean): ExoPlayer = ExoPlayer.Builder(app, DefaultRenderersFactory(app).setEnableAudioFloatOutput(true))
        .setMediaSourceFactory(
            DefaultMediaSourceFactory(
                DefaultDataSource.Factory(
                    app,
                    DefaultHttpDataSource.Factory()
                        .setAllowCrossProtocolRedirects(true)
                        .setUserAgent("SonarisKV-Android"),
                ),
                DefaultExtractorsFactory().setConstantBitrateSeekingEnabled(true),
            )
        )
        // Cede el audio en llamadas y avisos, y pausa al quitar los auriculares.
        .setAudioAttributes(
            AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(),
            focus,
        )
        .setHandleAudioBecomingNoisy(true)
        .setWakeMode(C.WAKE_MODE_NETWORK)
        .build()

    private val sessionPlayer = SessionPlayer()

    val session: MediaLibrarySession = MediaLibrarySession.Builder(app, sessionPlayer, CarLibrary())
        .setSessionActivity(
            PendingIntent.getActivity(
                app, 0, Intent(app, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        )
        .setBitmapLoader(CacheBitmapLoader(CoverLoader()))
        .build()

    private var tv: TvPlayer? = null
    private var tvCover = "" to ""
    private var tvCovers = 0
    private val awake = app.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SonarisKV:tele").apply { setReferenceCounted(false) }

    /** La música suena en la tele: la notificación pasa a representar lo que hay allí. */
    fun remote(json: JSONObject) {
        if (!json.optBoolean("active")) {
            val old = tv ?: return
            tv = null
            session.player = sessionPlayer
            old.release()
            if (awake.isHeld) awake.release()
            return
        }
        val playing = json.optBoolean("playing")
        val remote = tv ?: TvPlayer { name, value -> command(name, value) }.also { tv = it }
        val artwork = json.optString("artwork")
        if (artwork != tvCover.second) tvCover = "r${++tvCovers}" to artwork
        remote.update(
            TvPlayer.Now(
                json.optString("title"), json.optString("artist"), json.optString("album"),
                if (artwork.isEmpty()) null else Uri.parse("$COVER_SCHEME://${tvCover.first}"),
                playing, json.optLong("positionMs"), json.optLong("durationMs"),
            )
        )
        if (session.player !== remote) session.player = remote
        // Con la pantalla apagada hay que seguir atendiendo a la tele mientras suena.
        if (playing) awake.acquire(WAKE_MS) else if (awake.isHeld) awake.release()
        startService()
    }

    // Mantiene la sesión de medios y la cola en el reproductor principal.
    private var outputLevel = 1f
    fun outputVolume(level: Float) {
        outputLevel = level
        if (preview == null || preview?.playWhenReady != true) {
            player.volume = trim()
        } else {
            main.removeCallbacks(blend)
            main.post(blend)
        }
    }

    private var fadeMs = 0L
    private var skipAlbum = false
    private var bands: List<Int>? = null
    private var equalizer: android.media.audiofx.Equalizer? = null
    private var previewEq: android.media.audiofx.Equalizer? = null
    private var preview: ExoPlayer? = null
    private var previewId: String? = null
    private var failedPreview: String? = null

    fun soundSettings(json: JSONObject) {
        val values = json.getJSONArray("bands")
        bands = if (json.optBoolean("enabled")) List(10) { values.getInt(it).coerceIn(-12, 12) } else null
        skipAlbum = json.optBoolean("album")
        fadeMs = json.optLong("seconds").coerceIn(0L, 12L) * 1000
        cancelFade()
        applyEqualizer(player.audioSessionId)
    }

    private fun effect(session: Int): android.media.audiofx.Equalizer? {
        val values = bands ?: return null
        if (session <= 0) return null
        val eq = runCatching { android.media.audiofx.Equalizer(0, session) }.getOrNull() ?: return null
        return runCatching {
            val range = eq.bandLevelRange
            for (index in 0 until eq.numberOfBands.toInt()) {
                val band = index.toShort()
                val hz = eq.getCenterFreq(band) / 1000.0
                val nearest = Math.round(kotlin.math.log2(hz.coerceAtLeast(32.0) / 32.0)).toInt().coerceIn(0, 9)
                eq.setBandLevel(band, (values[nearest] * 100).coerceIn(range[0].toInt(), range[1].toInt()).toShort())
            }
            eq.enabled = true
            eq
        }.getOrElse { eq.release(); null }
    }

    private fun applyEqualizer(session: Int) {
        equalizer?.release()
        equalizer = effect(session)
        player.volume = trim()
    }

    private fun trim(): Float {
        val peak = if (equalizer == null) 0 else bands?.maxOrNull()?.coerceAtLeast(0) ?: 0
        return outputLevel * Math.pow(10.0, -peak / 20.0).toFloat()
    }

    private fun cancelFade() {
        main.removeCallbacks(blend)
        val old = preview
        preview = null
        previewId = null
        previewEq?.release()
        previewEq = null
        old?.release()
        player.volume = trim()
    }

    private fun prepareFade() {
        if (fadeMs == 0L || preview != null || !player.isPlaying || player.duration <= 0) return
        val index = player.currentMediaItemIndex + 1
        if (index >= player.mediaItemCount) return
        val item = player.getMediaItemAt(index)
        val next = tracks[item.mediaId.toIntOrNull()] ?: return
        val now = current() ?: return
        if (item.mediaId == failedPreview || next.key == now.key ||
            (skipAlbum && now.album.isNotBlank() && now.album == next.album)) return
        val left = player.duration - player.currentPosition
        if (left !in 350L..(fadeMs + 3000L)) return
        failedPreview = item.mediaId
        runCatching {
            val other = newPlayer(false)
            preview = other
            previewId = item.mediaId
            other.volume = 0f
            other.addListener(object : Player.Listener {
                override fun onAudioSessionIdChanged(audioSessionId: Int) {
                    if (preview !== other) return
                    previewEq?.release()
                    previewEq = effect(audioSessionId)
                }
                override fun onPlayerError(error: PlaybackException) {
                    main.post { if (preview === other) cancelFade() }
                }
            })
            other.setMediaItem(item)
            other.prepare()
            main.post(blend)
        }.onFailure { cancelFade() }
    }

    // El segundo reproductor ya está sonando. Conservar su decodificador y su posición
    // evita tanto una segunda carga como un salto al adoptar la nueva canción.
    private fun promote(from: Int, position: Long, id: String?): Boolean {
        val next = preview ?: return false
        if (id == null || previewId != id || !next.playWhenReady || next.currentPosition <= 0 ||
            next.playerError != null || next.playbackState == Player.STATE_ENDED) return false
        val old = player
        val overlap = next.currentPosition
        main.removeCallbacks(blend)
        main.removeCallbacks(ticker)
        preview = null
        previewId = null
        old.removeListener(events)
        old.volume = 0f
        old.setAudioAttributes(old.audioAttributes, false)
        player = next
        equalizer?.release()
        equalizer = previewEq
        previewEq = null
        next.volume = trim()
        next.setAudioAttributes(next.audioAttributes, true)
        next.addListener(events)
        sessionPlayer.follow(next)
        send("transition") {
            put("overlap", overlap)
            put("from", from)
            put("position", position)
        }
        sendState()
        if (next.isPlaying) main.postDelayed(ticker, TICK_MS)
        main.post { old.release() }
        return true
    }

    private val blend = object : Runnable {
        override fun run() {
            val other = preview ?: return
            if (!player.playWhenReady || player.currentMediaItem?.mediaId == previewId) return cancelFade()
            if (!player.isPlaying) {
                main.postDelayed(this, 40L)
                return
            }
            val left = (player.duration - player.currentPosition).coerceAtLeast(0L)
            if (left <= 40 && player.hasNextMediaItem()) {
                val id = player.getMediaItemAt(player.currentMediaItemIndex + 1).mediaId
                val from = current()?.seq
                if (from != null && promote(from, player.duration, id)) return
            }
            if (other.playbackState == Player.STATE_READY &&
                left <= minOf(fadeMs, player.duration / 2, other.duration / 2)) {
                if (!other.playWhenReady && left >= 250) other.play()
                val pos = other.currentPosition
                val fraction = pos.toFloat() / (pos + left).coerceAtLeast(1)
                other.volume = trim() * fraction
                player.volume = trim() * (1f - fraction)
            } else if (other.playWhenReady) player.volume = trim()
            main.postDelayed(this, 40L)
        }
    }

    private val ticker = object : Runnable {
        override fun run() {
            prepareFade()
            sendState()
            if (player.isPlaying) main.postDelayed(this, TICK_MS)
        }
    }

    private val events: Player.Listener = object : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) = sendState()

        override fun onAudioSessionIdChanged(audioSessionId: Int) = applyEqualizer(audioSessionId)

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            if (!isPlaying && preview != null && !player.playWhenReady) cancelFade()
            main.removeCallbacks(ticker)
            if (isPlaying) main.postDelayed(ticker, TICK_MS)
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            if (playbackState == Player.STATE_ENDED) {
                send("ended") { put("position", player.currentPosition) }
                // Terminado es pausado: así «reproducir» de la notificación o de los
                // auriculares vuelve a pedirlo a la página.
                player.pause()
            }
        }

        override fun onPositionDiscontinuity(
            oldPosition: Player.PositionInfo,
            newPosition: Player.PositionInfo,
            reason: Int,
        ) {
            if (reason != Player.DISCONTINUITY_REASON_AUTO_TRANSITION) {
                if (preview != null) cancelFade()
                return
            }
            val from = oldPosition.mediaItem?.mediaId?.toIntOrNull() ?: return
            if (promote(from, oldPosition.positionMs, newPosition.mediaItem?.mediaId)) return
            if (preview != null) cancelFade()
            send("transition") {
                put("from", from)
                put("position", oldPosition.positionMs)
            }
            val owner = player
            main.post { if (owner === player && owner.currentMediaItemIndex > 0) owner.removeMediaItems(0, owner.currentMediaItemIndex) }
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            val bySystem = reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS ||
                reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY ||
                reason == Player.PLAY_WHEN_READY_CHANGE_REASON_SUPPRESSED_TOO_LONG
            if (!playWhenReady && bySystem) send("interrupted")
        }

        override fun onPlayerError(error: PlaybackException) {
            var code = mediaErrorCode(error)
            val uri = this@Playback.player.currentMediaItem?.localConfiguration?.uri
            if (uri?.scheme == "file") {
                if (uri.path.orEmpty().startsWith(app.downloads.folder.absolutePath)) {
                    // La descarga no se puede reproducir: la página pasa al servidor.
                    code = 4
                } else {
                    // La copia precargada no sirve: se borra y la página vuelve a pedirla al servidor.
                    current()?.let { preloader.discard(it.key) }
                    code = 2
                }
            }
            send("error") { put("code", code) }
        }

        override fun onTracksChanged(tracks: Tracks) {
            // Sin decodificador ExoPlayer «reproduce» en silencio: se avisa para probar otro formato.
            if (tracks.containsType(C.TRACK_TYPE_AUDIO) && !tracks.isTypeSupported(C.TRACK_TYPE_AUDIO)) {
                send("error") { put("code", 3) }
                player.stop()
            }
        }
    }

    init {
        player.addListener(events)
    }

    fun load(track: Track, startMs: Long, autoplay: Boolean, ack: Int) {
        if (preview != null) cancelFade()
        failedPreview = null
        seekAck = ack
        tracks.clear()
        tracks[track.seq] = track
        player.setMediaItem(mediaItem(track), startMs)
        player.playWhenReady = autoplay
        player.prepare()
        if (autoplay) startService()
    }

    fun setNext(track: Track?) {
        if (preview != null) cancelFade()
        failedPreview = null
        if (player.mediaItemCount == 0) return
        val after = player.currentMediaItemIndex + 1
        if (player.mediaItemCount > after) player.removeMediaItems(after, player.mediaItemCount)
        if (track != null) {
            tracks[track.seq] = track
            player.addMediaItem(mediaItem(track))
        }
    }

    /** Las próximas canciones que la página quiere tener descargadas. */
    fun preload(items: List<Preloader.Item>) {
        val inUse = (0 until player.mediaItemCount)
            .mapNotNull { tracks[player.getMediaItemAt(it).mediaId.toIntOrNull()]?.key }
            .toSet()
        preloader.sync(items, inUse)
    }

    fun holdPreload(milliseconds: Long) = preloader.hold(milliseconds)

    /** Si la que ya estaba encadenada se acaba de descargar, pasa a sonar desde el archivo. */
    private fun useDownloaded(key: String) {
        val after = player.currentMediaItemIndex + 1
        if (after >= player.mediaItemCount) return
        val track = tracks[player.getMediaItemAt(after).mediaId.toIntOrNull()] ?: return
        if (track.key == key) player.replaceMediaItem(after, mediaItem(track))
    }

    fun play() {
        if (player.playbackState == Player.STATE_IDLE) player.prepare()
        player.play()
        startService()
    }

    fun pause() = player.pause()

    fun seek(positionMs: Long, ack: Int) {
        seekAck = ack
        player.seekTo(positionMs)
        sendState()
    }

    /** Solo pequeños ajustes: un invitado de Ritmo acelera o frena un poco para alcanzar al anfitrión. */
    fun speed(rate: Float) {
        player.setPlaybackSpeed(rate.coerceIn(0.9f, 1.1f))
    }

    fun unload() {
        if (preview != null) cancelFade()
        failedPreview = null
        player.setPlaybackSpeed(1f)
        player.stop()
        player.clearMediaItems()
        tracks.clear()
    }

    private fun current(): Track? = player.currentMediaItem?.mediaId?.toIntOrNull()?.let { tracks[it] }

    /** Al enlazar el servicio, Media3 muestra la notificación y mantiene vivo el proceso. */
    private fun startService() {
        if (service != null) return
        val token = SessionToken(app, ComponentName(app, PlaybackService::class.java))
        service = MediaController.Builder(app, token).buildAsync()
    }

    private fun mediaItem(track: Track): MediaItem {
        val metadata = MediaMetadata.Builder()
            .setTitle(track.title)
            .setArtist(track.artist)
            .setAlbumTitle(track.album)
        // La dirección real lleva las credenciales de Navidrome: a otras apps solo
        // se les enseña un alias que resuelve CoverLoader.
        if (track.artwork.isNotEmpty()) metadata.setArtworkUri(Uri.parse("$COVER_SCHEME://${track.seq}"))
        return MediaItem.Builder()
            .setMediaId(track.seq.toString())
            // El archivo descargado empieza en el segundo 0: no vale para una petición con timeOffset.
            .setUri(
                preloader.fileFor(track.key)?.takeIf { track.offsetMs == 0L }?.let { Uri.fromFile(it) }
                    ?: Uri.parse(track.url)
            )
            .setMediaMetadata(metadata.build())
            .build()
    }

    private inline fun send(type: String, extra: JSONObject.() -> Unit = {}) {
        val seq = player.currentMediaItem?.mediaId?.toIntOrNull() ?: return
        app.web.emit(JSONObject().put("type", type).put("seq", seq).apply(extra))
    }

    private fun sendState() {
        val state = player.playbackState
        if (state != Player.STATE_READY && state != Player.STATE_BUFFERING) return
        send("state") {
            put("position", player.currentPosition)
            put("duration", player.duration.takeIf { it != C.TIME_UNSET } ?: 0L)
            put("ready", state == Player.STATE_READY)
            put("buffering", state == Player.STATE_BUFFERING)
            put("playing", player.isPlaying)
            put("playWhenReady", player.playWhenReady)
            put("seekable", player.isCurrentMediaItemSeekable)
            put("seekAck", seekAck)
        }
    }

    private fun command(name: String, value: Double? = null) {
        app.web.emit(JSONObject().put("type", "command").put("name", name).apply { value?.let { put("value", it) } })
    }

    /** MediaError de HTML: 2 red, 3 decodificación, 4 formato o respuesta no válidos. */
    private fun mediaErrorCode(error: PlaybackException): Int = when (error.errorCode) {
        PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
        PlaybackException.ERROR_CODE_TIMEOUT -> 2
        in 4000..5999 -> 3
        else -> 4
    }

    /**
     * Lo que ven la notificación, la pantalla de bloqueo, los auriculares o el coche.
     * Sus botones van a la página, que es quien conoce la cola.
     */
    private inner class SessionPlayer : ForwardingSimpleBasePlayer(player) {
        fun follow(next: Player) = setPlayer(next)

        override fun getState(): State {
            val state = super.getState()
            // Otras apps pueden controlar la reproducción, pero no cargar contenido: pedir
            // una canción llega a CarLibrary.onSetMediaItems, que nunca carga nada.
            val commands = state.availableCommands.buildUpon()
                .add(Player.COMMAND_SET_MEDIA_ITEM)
                .remove(Player.COMMAND_CHANGE_MEDIA_ITEMS)
            if (player.mediaItemCount > 0) {
                commands.addAll(
                    Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                    Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
                    Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
                )
            }
            val builder = state.buildUpon().setAvailableCommands(commands.build())
            // En una transcodificación ExoPlayer no puede navegar y, pedida desde un punto
            // (timeOffset), tampoco sabe dónde empieza: valen los datos de Navidrome.
            val track = current()
            if (track != null && track.durationMs > 0 &&
                (track.offsetMs > 0 || player.duration == C.TIME_UNSET || player.isCurrentMediaItemLive ||
                    !player.isCurrentMediaItemSeekable)
            ) {
                val index = state.currentMediaItemIndex.coerceAtLeast(0)
                val playlist = state.playlist.mapIndexed { position, item ->
                    if (position != index) item
                    // Sin esto Android trata el flujo como un directo y oculta la barra.
                    else item.buildUpon().setDurationUs(track.durationMs * 1000).setIsSeekable(true)
                        .setIsDynamic(false).setLiveConfiguration(null).build()
                }
                builder.setPlaylist(playlist)
                builder.setContentPositionMs { track.offsetMs + player.currentPosition }
            }
            return builder.build()
        }

        override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
            command(if (playWhenReady) "play" else "pause")
            return Futures.immediateVoidFuture()
        }

        // «Detener» (asistente, coche) es una pausa: la página debe enterarse.
        override fun handleStop(): ListenableFuture<*> {
            command("pause")
            return Futures.immediateVoidFuture()
        }

        override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
            when (seekCommand) {
                // Media3 «vuelve al principio» antes de reproducir algo ya terminado.
                Player.COMMAND_SEEK_TO_DEFAULT_POSITION -> Unit
                Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> command("next")
                Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> command("previous")
                else -> if (positionMs != C.TIME_UNSET) command("seek", positionMs / 1000.0)
            }
            return Futures.immediateVoidFuture()
        }
    }

    /**
     * Lo mínimo que pide el coche para mostrar la app: una sola entrada con lo que
     * suena. La biblioteca y la cola siguen en la página; aquí no se navega.
     */
    private inner class CarLibrary : MediaLibrarySession.Callback {
        override fun onGetLibraryRoot(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            params: LibraryParams?,
        ): ListenableFuture<LibraryResult<MediaItem>> =
            Futures.immediateFuture(LibraryResult.ofItem(entry(ROOT_ID, app.getString(R.string.app_name), "", true), params))

        override fun onGetChildren(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            parentId: String,
            page: Int,
            pageSize: Int,
            params: LibraryParams?,
        ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
            val track = current()
            val now = if (track == null) entry(NOW_ID, app.getString(R.string.car_idle), "", false)
            else entry(NOW_ID, track.title, track.artist, false)
            val items = if (parentId == ROOT_ID && page == 0) ImmutableList.of(now) else ImmutableList.of<MediaItem>()
            return Futures.immediateFuture(LibraryResult.ofItemList(items, params))
        }

        /** Tocar esa entrada sigue la música; no carga nada que venga de fuera. */
        override fun onSetMediaItems(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            mediaItems: List<MediaItem>,
            startIndex: Int,
            startPositionMs: Long,
        ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
            if (mediaItems.any { it.mediaId == NOW_ID }) command("play")
            return Futures.immediateFailedFuture(UnsupportedOperationException("Solo lo que ya suena"))
        }

        private fun entry(id: String, title: String, artist: String, folder: Boolean) = MediaItem.Builder()
            .setMediaId(id)
            .setMediaMetadata(
                MediaMetadata.Builder().setTitle(title).setArtist(artist)
                    .setIsBrowsable(folder).setIsPlayable(!folder).build()
            )
            .build()
    }

    private inner class CoverLoader : BitmapLoader {
        private val loader = DataSourceBitmapLoader.Builder(app).build()

        override fun supportsMimeType(mimeType: String) = loader.supportsMimeType(mimeType)

        override fun decodeBitmap(data: ByteArray): ListenableFuture<Bitmap> = loader.decodeBitmap(data)

        override fun loadBitmap(uri: Uri): ListenableFuture<Bitmap> {
            // Solo los alias propios: nunca se descarga una dirección que traiga otra app.
            val alias = uri.takeIf { it.scheme == COVER_SCHEME }?.host
            val address = (if (alias == tvCover.first) tvCover.second else alias?.toIntOrNull()?.let { tracks[it]?.artwork })
                ?.takeIf { it.isNotEmpty() }
                ?: return Futures.immediateFailedFuture(IllegalArgumentException("Carátula desconocida"))
            // Las descargadas llevan la dirección de la página, donde no escucha ningún puerto.
            if (address.startsWith(OFFLINE_COVER)) {
                val file = app.downloads.file(address.removePrefix(OFFLINE_COVER))
                    ?: return Futures.immediateFailedFuture(IllegalArgumentException("Carátula borrada"))
                return loader.loadBitmap(Uri.fromFile(file))
            }
            return loader.loadBitmap(Uri.parse(address))
        }
    }

    private companion object {
        const val TICK_MS = 500L
        const val WAKE_MS = 10 * 60 * 1000L
        const val COVER_SCHEME = "sonaris-cover"
        const val OFFLINE_COVER = "http://127.0.0.1:38765/offline/"
        const val ROOT_ID = "coche"
        const val NOW_ID = "ahora"
    }
}
