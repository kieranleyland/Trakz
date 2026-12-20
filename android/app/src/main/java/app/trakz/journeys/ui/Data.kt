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

/** A stop in a train's journey: scheduled, expected and actual times (HH:MM or words such as "On time"). */
data class Call(val crs: String?, val name: String, val st: String?, val et: String?, val at: String?, val cancelled: Boolean, val coaches: Int?)

/** One coach from the live formation: its number, class (S, F or M), how full it is (%), and its toilet. */
data class Coach(val number: String?, val cls: String, val loading: Int?, val toilet: String?, val toiletStatus: String?)

/** A train on the departure board (Darwin, via the site's /api/ldb). */
data class Service(
    val id: String, val std: String?, val etd: String?, val atd: String?, val plat: String?, val cancelled: Boolean,
    val reason: String?, val origin: String, val dest: String, val op: String?, val coaches: Int?, val reversed: Boolean,
    val avgLoading: Int?, val loadingCat: String?, val alerts: List<String>, val formation: List<Coach>,
    val later: List<Call>, val earlier: List<Call>,
)

data class Board(val at: String?, val messages: List<String>, val services: List<Service>)

data class Station(val crs: String, val name: String, val lat: Double = Double.NaN, val lon: Double = Double.NaN)

val OPERATORS = mapOf(
    "AW" to "Transport for Wales", "CC" to "c2c", "CH" to "Chiltern Railways", "CS" to "Caledonian Sleeper", "EM" to "East Midlands Railway",
    "ES" to "Eurostar", "GC" to "Grand Central", "GN" to "Great Northern", "GR" to "LNER", "GW" to "Great Western Railway", "GX" to "Gatwick Express",
    "HT" to "Hull Trains", "HX" to "Heathrow Express", "IL" to "Island Line", "LD" to "Lumo", "LE" to "Greater Anglia", "LM" to "West Midlands Trains",
    "LO" to "London Overground", "LT" to "London Underground", "ME" to "Merseyrail", "NT" to "Northern", "SE" to "Southeastern", "SJ" to "South Yorkshire Supertram",
    "SN" to "Southern", "SR" to "ScotRail", "SW" to "South Western Railway", "TL" to "Thameslink", "TP" to "TransPennine Express", "TW" to "Tyne & Wear Metro",
    "VT" to "Avanti West Coast", "XC" to "CrossCountry", "XR" to "Elizabeth line", "ZZ" to "Other operator",
)
fun operatorName(code: String?) = code?.let { OPERATORS[it] ?: it } ?: ""

private fun JSONObject.str(k: String): String? = if (isNull(k)) null else optString(k).takeIf { it.isNotEmpty() }
private fun JSONObject.int(k: String): Int? = if (isNull(k) || !has(k)) null else optDouble(k).takeIf { !it.isNaN() }?.toInt()
private fun JSONArray.strs(): List<String> = (0 until length()).mapNotNull { optString(it).takeIf { s -> s.isNotEmpty() } }
private fun JSONArray?.calls(): List<Call> = if (this == null) emptyList() else (0 until length()).mapNotNull { i ->
    val r = optJSONArray(i) ?: return@mapNotNull null
    fun s(j: Int) = if (r.isNull(j)) null else r.optString(j).takeIf { it.isNotEmpty() }
    Call(s(0), s(1) ?: "", s(2), s(3), s(4), r.optInt(5) == 1, if (r.isNull(6)) null else r.optInt(6))
}

private fun parseBoard(j: JSONObject) = Board(
    at = j.str("at"),
    messages = j.optJSONArray("msgs")?.strs() ?: emptyList(),
    services = j.optJSONArray("s")?.let { a ->
        (0 until a.length()).map { i ->
            val s = a.getJSONObject(i)
            Service(
                id = s.optString("id"), std = s.str("std"), etd = s.str("etd"), atd = s.str("atd"), plat = s.str("plat"),
                cancelled = s.optBoolean("x"), reason = s.str("r"), origin = s.optString("o"), dest = s.optString("d"),
                op = s.str("op"), coaches = s.int("n"), reversed = s.optInt("rf") == 1,
                avgLoading = s.int("al"), loadingCat = s.str("lc"), alerts = s.optJSONArray("aa")?.strs() ?: emptyList(),
                formation = s.optJSONArray("fm")?.let { f ->
                    (0 until f.length()).mapNotNull { k ->
                        val c = f.optJSONArray(k) ?: return@mapNotNull null
                        Coach(if (c.isNull(0)) null else c.optString(0), c.optString(1, "S"), if (c.isNull(2)) null else c.optInt(2),
                            if (c.isNull(3)) null else c.optString(3), if (c.isNull(4)) null else c.optString(4))
                    }
                } ?: emptyList(),
                later = s.optJSONArray("cp").calls(), earlier = s.optJSONArray("pc").calls(),
            )
        }
    } ?: emptyList(),
)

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
    suspend fun board(crs: String, arr: Boolean = false): Board = withContext(Dispatchers.IO) { parseBoard(JSONObject(get("/api/ldb/$crs" + if (arr) "?type=arr" else ""))) }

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
