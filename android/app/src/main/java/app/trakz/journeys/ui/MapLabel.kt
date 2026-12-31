package app.trakz.journeys.ui

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.abs
import kotlin.math.max

/** A train's label on the live map: "1S08 KGX–EDB", then "York 10:16 · Pl. 9" (its next station) and " · 7 late". */
data class MapLabel(val ends: String, val next: String = "", val late: String = "")

/** The website's labels (public/js/maplabel.js), worked out the same way. */
object MapLabels {
    private val files = ConcurrentHashMap<String, JSONObject>() // "date/XX" -> { uid: [from, to, [code, minutes, platform, ...], split] }
    private val index = ConcurrentHashMap<String, JSONObject>() // date -> { headcode: [[uid, start, end], ...] }

    private fun key(uid: String, date: String) = "$date/${uid.take(2)}"
    fun day(w: Long): String = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.UK).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.format(java.util.Date(w))
    private fun base(date: String): Long = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.UK).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.parse(date)?.time ?: 0L

    /** The file, {} when the site has none, or null when it couldn't be fetched (asked for again next time). */
    private fun fetch(path: String): JSONObject? = runCatching {
        val c = URL(SITE + path).openConnection() as HttpURLConnection
        c.connectTimeout = 10_000; c.readTimeout = 15_000
        try {
            if (c.responseCode == 404) JSONObject()
            else if (c.responseCode !in 200..299) null
            else c.inputStream.bufferedReader().use { it.readText() }.let { runCatching { JSONObject(it) }.getOrDefault(JSONObject()) }
        } finally { c.disconnect() }
    }.getOrNull()

    /**
     * Trains the feed hasn't linked to the timetable: by headcode, when exactly one timetabled train with that
     * headcode is running now. Several, or none: just the headcode, rather than a guess.
     */
    private fun link(t: LiveTrain, now: Long): Pair<String, String>? {
        if (t.uid != null && t.runDate != null) return t.uid to t.runDate
        if (t.uid != null) return null
        val hits = mutableListOf<Pair<String, String>>()
        for (d in listOf(day(now - 86_400_000), day(now))) {
            val a = index[d]?.optJSONArray(t.descr) ?: continue
            for (i in 0 until a.length()) {
                val r = a.optJSONArray(i) ?: continue
                if (r.isNull(1) || r.isNull(2)) continue
                if (now >= base(d) + (r.optLong(1) - 10) * 60_000 && now <= base(d) + (r.optLong(2) + 15) * 60_000) hits += r.optString(0) to d
            }
        }
        return hits.singleOrNull()
    }

    /** Fetch what these trains' labels need. True if anything new came. */
    suspend fun load(trains: List<LiveTrain>, now: Long): Boolean = withContext(Dispatchers.IO) {
        coroutineScope {
            var got = false
            if (trains.any { it.uid == null }) listOf(day(now - 86_400_000), day(now)).filter { !index.containsKey(it) }
                .map { d -> async { fetch("/tt/$d/hc.json")?.let { index[d] = it; true } ?: false } }.awaitAll().forEach { got = got || it }
            trains.mapNotNull { link(it, now) }.map { (u, d) -> key(u, d) }.distinct().filter { !files.containsKey(it) }.chunked(6).forEach { some ->
                some.map { k -> async { fetch("/tt/${k.replace("/", "/map/")}.json")?.let { files[k] = it; true } ?: false } }.awaitAll().forEach { got = got || it }
            }
            got
        }
    }

    fun of(t: LiveTrain, now: Long, nameOf: (String) -> String): MapLabel {
        val l = link(t, now)
        val e = l?.let { (u, d) -> files[key(u, d)]?.optJSONArray(u) }
        return label(t, e, l?.let { base(it.second) } ?: 0L, now, nameOf)
    }

    /** Which stop a train is heading for (-1 once it has finished): by its times and lateness, corrected by where the signalling has it. */
    internal fun nextStop(flat: JSONArray, t: LiveTrain, base: Long, now: Long, nameOf: (String) -> String): Int {
        val n = flat.length() / 3
        val late = max(0, t.variation ?: 0)
        var i = 0
        while (i < n && base + (flat.optLong(i * 3 + 1) + late) * 60_000 < now) i++
        val at = (t.location ?: "").split(" – ").map { name ->
            if (name.isEmpty()) -1
            else (0 until n).filter { nameOf(flat.optString(it * 3)).equals(name, ignoreCase = true) }.minByOrNull { abs(it - i) } ?: -1
        }
        if (at.size == 1 && at[0] >= 0 && (t.precision == "berth" || t.precision == "signal")) i = i.coerceIn(at[0], at[0] + 1)
        else if (at.size == 2 && at.all { it >= 0 } && abs(at[0] - at[1]) == 1) i = at.max()
        return if (i < n) i else -1
    }

    internal fun label(t: LiveTrain, e: JSONArray?, base: Long, now: Long, nameOf: (String) -> String): MapLabel {
        val gone = if (t.cancelled) "Cancelled" else ""
        val flat = e?.optJSONArray(2) ?: return MapLabel(t.descr, gone)
        val late = max(0, t.variation ?: 0)
        val split = e.optJSONArray(3)
        val whole = split != null && now < base + (split.optLong(0) + late) * 60_000
        val to = listOf(e.optString(1)) + if (whole) (1 until split!!.length()).map { split.optString(it) } else emptyList()
        val ends = "${t.descr} ${e.optString(0)}–${to.joinToString("/")}"
        if (t.cancelled) return MapLabel(ends, gone)
        val i = nextStop(flat, t, base, now, nameOf)
        if (i < 0) return MapLabel(ends)
        val m = Math.floorMod(flat.optInt(i * 3 + 1), 1440)
        val plat = flat.optString(i * 3 + 2)
        return MapLabel(ends, "${nameOf(flat.optString(i * 3))} %02d:%02d".format(java.util.Locale.UK, m / 60, m % 60) + (if (plat.isNotEmpty()) " · Pl. $plat" else ""),
            if (late > 0) " · $late late" else "")
    }
}
