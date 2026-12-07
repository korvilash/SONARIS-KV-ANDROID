package com.sonaris.kv

import android.net.Uri
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.SimpleBasePlayer
import androidx.media3.common.util.UnstableApi
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/**
 * «Reproductor» que representa lo que suena en la tele, para que la notificación y
 * la pantalla de bloqueo sigan funcionando. No reproduce nada: sus botones van a la
 * página, que se los pasa a la tele.
 */
@UnstableApi
class TvPlayer(private val command: (String, Double?) -> Unit) : SimpleBasePlayer(Looper.getMainLooper()) {

    data class Now(
        val title: String,
        val artist: String,
        val album: String,
        val artwork: Uri?,
        val playing: Boolean,
        val positionMs: Long,
        val durationMs: Long,
    )

    private var now = Now("", "", "", null, false, 0, 0)
    private var updatedAt = 0L

    fun update(value: Now) {
        now = value
        updatedAt = SystemClock.elapsedRealtime()
        invalidateState()
    }

    override fun getState(): State {
        val snapshot = now
        val since = updatedAt
        val metadata = MediaMetadata.Builder()
            .setTitle(snapshot.title).setArtist(snapshot.artist).setAlbumTitle(snapshot.album)
            .setArtworkUri(snapshot.artwork).build()
        val item = MediaItemData.Builder("tele:${snapshot.title}:${snapshot.artist}")
            .setMediaItem(MediaItem.Builder().setMediaId("tele").setMediaMetadata(metadata).build())
            .setDurationUs(if (snapshot.durationMs > 0) snapshot.durationMs * 1000 else C.TIME_UNSET)
            .setIsSeekable(true)
            .build()
        return State.Builder()
            .setAvailableCommands(COMMANDS)
            .setPlaylist(listOf(item))
            .setPlaybackState(Player.STATE_READY)
            .setPlayWhenReady(snapshot.playing, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
            .setContentPositionMs {
                snapshot.positionMs + if (snapshot.playing) SystemClock.elapsedRealtime() - since else 0
            }
            .build()
    }

    override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> =
        done { command(if (playWhenReady) "play" else "pause", null) }

    override fun handleStop(): ListenableFuture<*> = done { command("pause", null) }

    override fun handleRelease(): ListenableFuture<*> = done {}

    override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> = done {
        when (seekCommand) {
            Player.COMMAND_SEEK_TO_DEFAULT_POSITION -> Unit
            Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> command("next", null)
            Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> command("previous", null)
            else -> if (positionMs != C.TIME_UNSET) command("seek", positionMs / 1000.0)
        }
    }

    private fun done(action: () -> Unit): ListenableFuture<*> {
        action()
        return Futures.immediateVoidFuture()
    }

    private companion object {
        val COMMANDS: Player.Commands = Player.Commands.Builder().addAll(
            Player.COMMAND_PLAY_PAUSE, Player.COMMAND_STOP, Player.COMMAND_RELEASE,
            Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
            Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
            Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
            Player.COMMAND_GET_CURRENT_MEDIA_ITEM, Player.COMMAND_GET_TIMELINE, Player.COMMAND_GET_METADATA,
        ).build()
    }
}
