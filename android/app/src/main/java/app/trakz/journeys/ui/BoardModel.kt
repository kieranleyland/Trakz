package app.trakz.journeys.ui

import org.json.JSONArray
import org.json.JSONObject

/** The website's departures board as data (board.js boardApp): the app draws it, the site works it out. */
data class BoardBand(val kind: String, val text: String, val warn: Boolean, val beta: Boolean, val more: String?)
data class BoardRow(
    val key: String, val mode: String, val time: String, val struck: Boolean, val liveText: String?, val liveCls: String?,
    val icon: String, val op: String, val hc: String, val tag: String?, val tag2: String?, val dest: List<String>, val destCut: String?,
    val split: String?, val toDest: String?, val toCut: String?, val busy: Int, val busyWord: String, val endsHere: Boolean,
    val plat: String, val platChanged: Boolean, val coaches: Int, val past: Boolean, val x: Boolean, val ends: Boolean,
    val bands: List<BoardBand>, val other: Boolean = false,
)
data class BoardNotice(val text: String, val bold: String?, val kind: String)
data class BoardModel(
    val crs: String?, val name: String, val view: String, val live: Boolean, val at: Long?, val whenText: String, val filter: String,
    val day: String, val updated: String, val loading: Boolean, val empty: String?, val notices: List<BoardNotice>, val rows: List<BoardRow>,
)
data class FilterOpt(val key: String, val name: String, val on: Boolean)
data class FilterState(
    val dir: String, val station: String?, val stationName: String, val help: String, val op: String?,
    val ops: List<Pair<String, String>>, val modes: List<FilterOpt>, val show: List<FilterOpt>,
)

private fun JSONObject.str(k: String): String? = if (isNull(k)) null else optString(k).takeIf { it.isNotEmpty() }
private fun <T> JSONArray?.list(f: (JSONObject) -> T): List<T> = if (this == null) emptyList() else (0 until length()).map { f(getJSONObject(it)) }
private fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).map { getString(it) }

fun parseBoard(json: String): BoardModel? {
    val o = runCatching { JSONObject(json) }.getOrNull() ?: return null
    return BoardModel(
        crs = o.str("crs"), name = o.optString("name"), view = o.optString("view", "dep"), live = o.optBoolean("live"),
        at = if (o.isNull("at")) null else o.optLong("at"), whenText = o.optString("when"), filter = o.optString("filter"),
        day = o.optString("day"), updated = o.optString("updated"), loading = o.optBoolean("loading"), empty = o.str("empty"),
        notices = o.optJSONArray("notices").list { BoardNotice(it.optString("text"), it.str("bold"), it.optString("kind")) },
        rows = o.optJSONArray("rows").list { r ->
            val live = r.optJSONObject("live")
            val to = r.optJSONObject("to")
            BoardRow(
                key = r.optString("key"), mode = r.optString("mode"), time = r.optString("time"), struck = r.optBoolean("struck"),
                liveText = live?.str("text"), liveCls = live?.str("cls"), icon = r.optString("icon", "train"), op = r.optString("op"),
                hc = r.optString("hc"), tag = r.str("tag"), tag2 = r.str("tag2"), dest = r.optJSONArray("dest").strings(),
                destCut = r.str("destCut"), split = r.str("split"), toDest = to?.str("dest"), toCut = to?.str("cut"),
                busy = r.optInt("busy"), busyWord = r.optString("busyWord"), endsHere = r.optBoolean("endsHere"),
                plat = r.optString("plat"), platChanged = r.optBoolean("platChanged"), coaches = r.optInt("coaches"),
                past = r.optBoolean("past"), x = r.optBoolean("x"), ends = r.optBoolean("ends"),
                bands = r.optJSONArray("bands").list { BoardBand(it.optString("kind"), it.optString("text"), it.optBoolean("warn"), it.optBoolean("beta"), it.str("more")) },
                other = r.optBoolean("other"),
            )
        },
    )
}

fun parseFilter(json: String): FilterState? {
    val o = runCatching { JSONObject(json) }.getOrNull() ?: return null
    return FilterState(
        dir = o.optString("dir"), station = o.str("station"), stationName = o.optString("stationName"), help = o.optString("help"),
        op = o.str("op"), ops = o.optJSONArray("ops").list { it.optString("code") to it.optString("name") },
        modes = o.optJSONArray("modes").list { FilterOpt(it.optString("key"), it.optString("name"), it.optBoolean("on")) },
        show = o.optJSONArray("show").list { FilterOpt(it.optString("key"), it.optString("name"), it.optBoolean("on")) },
    )
}
