package app.trakz.journeys.ui

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

const val SITE = "https://trakz.pages.dev"

data class Station(val crs: String, val name: String, val lat: Double = Double.NaN, val lon: Double = Double.NaN)

private fun get(path: String): String {
    val c = URL(SITE + path).openConnection() as HttpURLConnection
    c.connectTimeout = 10_000; c.readTimeout = 15_000
    c.setRequestProperty("accept", "application/json")
    try {
        if (c.responseCode !in 200..299) throw IllegalStateException("HTTP ${c.responseCode}")
        return c.inputStream.bufferedReader().use { it.readText() }
    } finally { c.disconnect() }
}

object Api {
    @Volatile private var stations: List<Station>? = null
    /** Every station (name and code), kept on the phone after the first download. */
    suspend fun stations(ctx: Context): List<Station> = stations ?: withContext(Dispatchers.IO) {
        val f = File(ctx.filesDir, "stations.json")
        val text = runCatching { get("/data/stations.json").also { f.writeText(it) } }.getOrElse { if (f.exists()) f.readText() else "[]" }
        val a = JSONArray(text)
        (0 until a.length()).map { a.getJSONObject(it) }.map { Station(it.optString("c"), it.optString("n"), it.optDouble("la"), it.optDouble("lo")) }
            .filter { it.crs.length == 3 }.sortedBy { it.name }.also { stations = it }
    }
}

/** Stations you looked at, newest first (kept on the phone). */
object Recents {
    private const val KEY = "recentStations"
    fun get(ctx: Context): List<String> = ctx.getSharedPreferences("native", Context.MODE_PRIVATE).getString(KEY, "")!!.split(',').filter { it.length == 3 }
    fun add(ctx: Context, crs: String) {
        val list = (listOf(crs) + get(ctx).filter { it != crs }).take(8)
        ctx.getSharedPreferences("native", Context.MODE_PRIVATE).edit().putString(KEY, list.joinToString(",")).apply()
    }
}
