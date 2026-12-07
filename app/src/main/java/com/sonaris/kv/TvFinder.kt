package com.sonaris.kv

import android.content.Context
import android.net.ConnectivityManager
import android.text.Html
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * Busca teles Samsung en la Wi-Fi: pregunta a cada dirección de la red local por su
 * servicio Smart View (http://IP:8001/api/v2/). Con una IP escrita a mano, solo a esa.
 */
object TvFinder {
    private val IPV4 = Regex("""(\d{1,3}\.){3}\d{1,3}""")

    fun search(context: Context, address: String, done: (JSONObject) -> Unit) {
        val own = ownAddress(context)
        val targets = when {
            IPV4.matches(address) -> listOf(address)
            own != null -> own.substringBeforeLast('.').let { base -> (1..254).map { "$base.$it" } }
            else -> emptyList()
        }
        thread {
            val found = JSONArray()
            val pool = Executors.newFixedThreadPool(48)
            targets.forEach { ip ->
                pool.execute { ask(ip)?.let { tv -> synchronized(found) { found.put(tv) } } }
            }
            pool.shutdown()
            pool.awaitTermination(30, TimeUnit.SECONDS)
            done(JSONObject().put("type", "tvs").put("own", own.orEmpty()).put("list", found))
        }
    }

    private fun ownAddress(context: Context): String? {
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        val link = connectivity.getLinkProperties(connectivity.activeNetwork) ?: return null
        return link.linkAddresses.map { it.address }
            .firstOrNull { it is Inet4Address && it.isSiteLocalAddress }?.hostAddress
    }

    private fun ask(ip: String): JSONObject? = runCatching {
        val connection = URL("http://$ip:8001/api/v2/").openConnection() as HttpURLConnection
        connection.connectTimeout = 900
        connection.readTimeout = 2000
        try {
            val device = JSONObject(connection.inputStream.bufferedReader().readText()).getJSONObject("device")
            // La tele envía el nombre con entidades HTML (65&quot; QLED).
            val name = Html.fromHtml(device.optString("name"), Html.FROM_HTML_MODE_LEGACY).toString()
            JSONObject().put("ip", ip).put("name", name)
                .put("model", device.optString("modelName"))
        } finally {
            connection.disconnect()
        }
    }.getOrNull()
}
