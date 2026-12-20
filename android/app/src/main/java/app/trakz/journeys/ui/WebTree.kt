package app.trakz.journeys.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp
import org.json.JSONArray
import org.json.JSONObject

/** A page of the website as data (route.js domTree): elements, text and icons, drawn natively. */
sealed interface WNode
data class WText(val text: String) : WNode
data class WSvg(val cls: String, val viewBox: String, val paths: List<WPath>) : WNode
data class WPath(val d: String, val fill: String?, val stroke: String?, val width: String?)
data class WEl(
    val tag: String, val cls: Set<String>, val href: String?, val data: Map<String, String>, val label: String?,
    val selected: Boolean?, val style: String?, val kids: List<WNode>,
) : WNode {
    fun has(c: String) = c in cls
    val els: List<WEl> get() = kids.filterIsInstance<WEl>()
    fun first(pred: (WEl) -> Boolean): WEl? { for (k in els) { if (pred(k)) return k; k.first(pred)?.let { return it } }; return null }
    fun all(pred: (WEl) -> Boolean): List<WEl> = els.flatMap { (if (pred(it)) listOf(it) else emptyList()) + it.all(pred) }
    fun byClass(c: String) = first { it.has(c) }
    fun child(c: String) = els.firstOrNull { it.has(c) }
    fun tagged(t: String) = els.firstOrNull { it.tag == t }
    val svg: WSvg? get() = kids.firstNotNullOfOrNull { it as? WSvg } ?: els.firstNotNullOfOrNull { it.svg }
    /** The text inside, as the page shows it. */
    val text: String get() = kids.joinToString("") { when (it) { is WText -> it.text; is WEl -> it.text; else -> "" } }.replace(Regex("\\s+"), " ").trim()
    /** A CSS custom property from the inline style (--v:40%). */
    fun prop(name: String): String? = style?.split(';')?.map { it.trim() }?.firstOrNull { it.startsWith("$name:") }?.substringAfter(':')?.trim()
}

fun parseTree(json: String?): WEl? {
    if (json.isNullOrBlank() || json == "null") return null
    return runCatching { node(JSONObject(json)) as? WEl }.getOrNull()
}

private fun node(o: Any?): WNode? = when (o) {
    is String -> WText(o)
    is JSONObject -> if (o.optString("t") == "svg") {
        val ps = o.optJSONArray("p") ?: JSONArray()
        WSvg(o.optString("c"), o.optString("v", "0 0 24 24"), (0 until ps.length()).map { i ->
            val p = ps.getJSONObject(i)
            fun s(k: String) = if (p.isNull(k)) null else p.optString(k).takeIf { it.isNotEmpty() }
            WPath(p.optString("d"), s("f"), s("s"), s("w"))
        })
    } else {
        val d = o.optJSONObject("d")
        val k = o.optJSONArray("k") ?: JSONArray()
        WEl(
            tag = o.optString("t"), cls = o.optString("c").split(' ').filter { it.isNotEmpty() }.toSet(),
            href = if (o.has("h")) o.optString("h") else null,
            data = d?.keys()?.asSequence()?.associateWith { d.optString(it) } ?: emptyMap(),
            label = if (o.has("l")) o.optString("l") else null, selected = if (o.has("sel")) o.optBoolean("sel") else null,
            style = if (o.has("s")) o.optString("s") else null, kids = (0 until k.length()).mapNotNull { node(k.get(it)) },
        )
    }
    else -> null
}

private val iconCache = HashMap<String, ImageVector>()

/**
 * The site's icon as a vector. Its paths are drawn as the site's CSS draws them: outlines (2 wide) unless the
 * path says it is filled, or [filled] (icons the CSS fills, such as the busyness people).
 */
fun WSvg.vector(filled: Boolean = false): ImageVector {
    val key = "$filled|$viewBox|" + paths.joinToString("|") { "${it.d}/${it.fill}/${it.stroke}/${it.width}" }
    return iconCache.getOrPut(key) {
        val vb = viewBox.split(Regex("[\\s,]+")).mapNotNull { it.toFloatOrNull() }.let { if (it.size == 4) it else listOf(0f, 0f, 24f, 24f) }
        ImageVector.Builder("i", 24.dp, 24.dp * (vb[3] / vb[2]), vb[2], vb[3]).apply {
            for (p in paths) {
                val nodes = runCatching { PathParser().parsePathString(p.d).toNodes() }.getOrNull() ?: continue
                val fillOn = when { p.fill == null -> filled; p.fill == "none" -> false; else -> true }
                val strokeOn = when { p.stroke == "none" -> false; p.stroke != null -> true; else -> !filled && !(p.fill != null && p.fill != "none") }
                addPath(
                    nodes, fill = if (fillOn) SolidColor(Color.Black) else null,
                    stroke = if (strokeOn) SolidColor(Color.Black) else null, strokeLineWidth = p.width?.toFloatOrNull() ?: 2f,
                    strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round,
                )
            }
        }.build()
    }
}
