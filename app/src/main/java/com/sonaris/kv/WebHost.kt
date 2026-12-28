package com.sonaris.kv

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.MutableContextWrapper
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.provider.MediaStore
import android.webkit.ValueCallback
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.media3.common.util.UnstableApi
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.IOException

/**
 * La página con la interfaz. Se sirve desde los assets con el mismo origen que la
 * app de escritorio (http://127.0.0.1:38765), que Sonaris Listen ya admite por
 * defecto. No se abre ningún puerto: las peticiones se interceptan en el WebView.
 */
@UnstableApi
class WebHost(private val app: SonarisApp) {
    private val main = Handler(Looper.getMainLooper())
    private val context = MutableContextWrapper(app)
    private var view: WebView? = null

    var activity: MainActivity? = null
        private set

    /** Márgenes del sistema en píxeles CSS. */
    @Volatile
    var insets: String = JSONObject().put("top", 0).put("bottom", 0).put("left", 0).put("right", 0).toString()
        private set

    var backEnabled = false
        set(value) {
            field = value
            activity?.updateBack()
        }

    private var pendingCamera: PermissionRequest? = null

    fun cancelCamera(owner: MainActivity) {
        if (activity !== owner) return
        pendingCamera?.deny()
        pendingCamera = null
        view?.evaluateJavascript(
            "if(document.querySelector('#code-layer video')) window.SonarisCode.close()", null
        )
    }

    fun cameraResult(owner: MainActivity) {
        val pending = pendingCamera ?: return
        if (activity !== owner) return
        checkScanner(owner, pending, false)
    }

    private fun checkScanner(owner: MainActivity, request: PermissionRequest, ask: Boolean) {
        val current = view ?: return
        current.evaluateJavascript("!!document.querySelector('#code-layer video[data-camera]')") { open ->
            if (pendingCamera !== request) return@evaluateJavascript
            val allowed = open == "true" && activity === owner && current === view &&
                !owner.isFinishing && !owner.isDestroyed && current.url == "$ORIGIN/index.html"
            val granted = owner.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
            if (allowed && ask && !granted) {
                owner.requestPermissions(arrayOf(Manifest.permission.CAMERA), MainActivity.CAMERA_REQUEST)
            } else {
                pendingCamera = null
                if (allowed && granted) request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                else request.deny()
            }
        }
    }

    private var coverResult: ValueCallback<Array<Uri>>? = null

    fun finishCover(owner: MainActivity, uri: Uri?) {
        if (activity !== owner) return
        val callback = coverResult ?: return
        coverResult = null
        val image = uri?.takeIf {
            it.scheme == "content" && view?.url == "$ORIGIN/index.html" &&
                runCatching { owner.contentResolver.getType(it)?.startsWith("image/") }.getOrNull() == true
        }
        callback.onReceiveValue(image?.let { arrayOf(it) })
    }

    private inner class CameraClient(private val web: WebView) : WebChromeClient() {
        @Suppress("DEPRECATION")
        override fun onShowFileChooser(
            webView: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams
        ): Boolean {
            val owner = activity ?: return false
            if (webView !== view || webView.url != "$ORIGIN/index.html" || coverResult != null ||
                params.mode != FileChooserParams.MODE_OPEN || "image/*" !in params.acceptTypes) return false
            coverResult = callback
            try {
                owner.startActivityForResult(Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*"), MainActivity.COVER_REQUEST)
            } catch (_: android.content.ActivityNotFoundException) {
                finishCover(owner, null)
            }
            return true
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            val owner = activity
            if (owner == null || web !== view || pendingCamera != null ||
                request.origin.toString().removeSuffix("/") != ORIGIN ||
                request.resources.singleOrNull() != PermissionRequest.RESOURCE_VIDEO_CAPTURE
            ) {
                request.deny()
                return
            }
            pendingCamera = request
            checkScanner(owner, request, true)
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            if (pendingCamera === request) pendingCamera = null
        }
    }

    private val connectivity = app.getSystemService(ConnectivityManager::class.java)

    init {
        connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) =
                sendNetwork(describe(capabilities))

            override fun onLost(network: Network) = sendNetwork("none")
        }, main)
    }

    fun network(): String {
        val capabilities = connectivity.getNetworkCapabilities(connectivity.activeNetwork) ?: return "none"
        return describe(capabilities)
    }

    private fun describe(capabilities: NetworkCapabilities) =
        if (capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) ||
            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_TEMPORARILY_NOT_METERED)
        ) "unmetered" else "metered"

    private fun sendNetwork(value: String) = emit(JSONObject().put("type", "network").put("value", value))

    fun attach(owner: MainActivity, container: ViewGroup) {
        activity = owner
        context.baseContext = owner
        val web = view ?: create()
        (web.parent as? ViewGroup)?.removeView(web)
        container.addView(web, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        web.settings.textZoom = (owner.resources.configuration.fontScale * 100).toInt().coerceIn(85, 130)
        owner.updateBack()
    }

    fun detach(owner: MainActivity) {
        finishCover(owner, null)
        if (activity !== owner) return
        cancelCamera(owner)
        (view?.parent as? ViewGroup)?.removeView(view)
        activity = null
        context.baseContext = app
    }

    fun emit(event: JSONObject) {
        val script = "window.SonarisAndroid&&SonarisAndroid.receive&&SonarisAndroid.receive($event)"
        if (Looper.myLooper() == main.looper) view?.evaluateJavascript(script, null)
        else main.post { view?.evaluateJavascript(script, null) }
    }

    fun setInsets(top: Int, bottom: Int, left: Int, right: Int) {
        val next = JSONObject().put("top", top).put("bottom", bottom).put("left", left).put("right", right)
        insets = next.toString()
        emit(JSONObject(insets).put("type", "insets"))
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun create(): WebView {
        WebView.setWebContentsDebuggingEnabled(app.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0)
        val web = WebView(context)
        web.setBackgroundColor(Color.parseColor("#0c0b0a"))
        web.overScrollMode = WebView.OVER_SCROLL_NEVER
        web.isVerticalScrollBarEnabled = false
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            // La banda sonora del Wrapped arranca sola.
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
        }
        web.addJavascriptInterface(Bridge(app, this, main), "SonarisBridge")
        web.webChromeClient = CameraClient(web)
        web.webViewClient = Client()
        web.loadUrl("$ORIGIN/index.html")
        view = web
        return web
    }

    private inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url
            if (url.scheme != "http" || url.host != HOST || url.port != PORT) return null
            val path = url.path.orEmpty().trimStart('/').ifEmpty { "index.html" }
            // Carátulas descargadas, para verlas sin conexión.
            if (path.startsWith(OFFLINE)) {
                val file = app.downloads.file(path.removePrefix(OFFLINE))
                    ?: return missing()
                return WebResourceResponse("image/jpeg", null, file.inputStream())
            }
            val type = TYPES[path.substringAfterLast('.', "")]
            return try {
                if (type == null) throw IOException("Tipo no servido")
                WebResourceResponse(type, "utf-8", app.assets.open(path))
            } catch (error: IOException) {
                missing()
            }
        }

        private fun missing() =
            WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))

        // La app no navega fuera de sí misma: un enlace externo se abre en el navegador.
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url
            if (url.host == HOST && url.port == PORT) return false
            if (url.scheme == "http" || url.scheme == "https") {
                runCatching { app.startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            }
            return true
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            Log.w("SonarisKV", "El WebView se cerró; se vuelve a crear")
            app.playback.unload()
            val container = view.parent as? ViewGroup
            container?.removeView(view)
            pendingCamera = null
            view.destroy()
            this@WebHost.view = null
            val owner = activity
            if (owner != null && container != null) attach(owner, container)
            return true
        }
    }

    private companion object {
        const val HOST = "127.0.0.1"
        const val PORT = 38765
        const val ORIGIN = "http://$HOST:$PORT"
        const val OFFLINE = "offline/"
        val TYPES = mapOf(
            "html" to "text/html", "js" to "text/javascript", "css" to "text/css",
            "json" to "application/json", "svg" to "image/svg+xml", "png" to "image/png",
            "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "webp" to "image/webp",
        )
    }
}
