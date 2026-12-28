package com.sonaris.kv

import android.app.Activity
import android.media.AudioManager
import android.os.Bundle
import android.view.WindowInsets
import android.widget.FrameLayout
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.media3.common.util.UnstableApi
import org.json.JSONObject
import kotlin.math.roundToInt

@UnstableApi
class MainActivity : Activity() {
    private val web get() = (application as SonarisApp).web
    private var keyboardOpen = false
    private var backRegistered = false
    private val back = OnBackInvokedCallback { web.emit(JSONObject().put("type", "back")) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        volumeControlStream = AudioManager.STREAM_MUSIC
        val container = FrameLayout(this)
        // Android 16 dibuja siempre de borde a borde: las barras se pasan a la página
        // como márgenes CSS y el teclado encoge el WebView.
        container.setOnApplyWindowInsetsListener { view, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom
            val open = insets.isVisible(WindowInsets.Type.ime())
            view.setPadding(0, 0, 0, if (open) keyboard else 0)
            val density = resources.displayMetrics.density
            fun css(pixels: Int) = (pixels / density).roundToInt()
            web.setInsets(css(bars.top), if (open) 0 else css(bars.bottom), css(bars.left), css(bars.right))
            if (open != keyboardOpen) {
                keyboardOpen = open
                web.emit(JSONObject().put("type", "keyboard").put("open", open))
            }
            WindowInsets.CONSUMED
        }
        setContentView(container)
        web.attach(this, container)
    }

    /** Solo se intercepta «atrás» si la página tiene algo que cerrar. */
    fun updateBack() {
        if (web.backEnabled == backRegistered) return
        backRegistered = web.backEnabled
        if (backRegistered) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, back)
        } else {
            onBackInvokedDispatcher.unregisterOnBackInvokedCallback(back)
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int, permissions: Array<out String>, grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == CAMERA_REQUEST) web.cameraResult(this)
    }

    @Deprecated("Activity result API")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?) {
        if (requestCode == COVER_REQUEST) {
            web.finishCover(this, if (resultCode == RESULT_OK) data?.data else null)
        } else {
            super.onActivityResult(requestCode, resultCode, data)
        }
    }

    override fun onStop() {
        web.cancelCamera(this)
        super.onStop()
    }

    companion object {
        const val CAMERA_REQUEST = 2
        const val COVER_REQUEST = 3
    }

    override fun onDestroy() {
        web.detach(this)
        super.onDestroy()
    }
}
