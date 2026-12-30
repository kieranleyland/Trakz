package app.trakz.journeys.ui

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.ui.draw.rotate
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.requiredWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.animation.core.animateFloat
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/*
 * The site's pages (planner, results, journeys, trains, saved journeys) drawn natively: the site lays the page out
 * (route.js paint) and the app draws every box, line of text and icon where the site put it, with the site's colours
 * and fonts. Taps and typing go back to the site, so everything works as it does there.
 */

sealed interface PItem { val x: Float; val y: Float; val w: Float; val h: Float }

data class PFont(val family: String, val size: Float, val weight: Int, val line: Float, val italic: Boolean, val spacing: Float, val tab: Boolean = false)
data class PText(
    override val x: Float, override val y: Float, override val w: Float, override val h: Float,
    val t: String, val lines: Int, val f: PFont, val col: Color, val dec: String?, val al: String, val mw: Float,
) : PItem
data class PIcon(override val x: Float, override val y: Float, override val w: Float, override val h: Float, val v: ImageVector, val stretch: Boolean) : PItem
data class PInput(val type: String, val value: String, val ph: String, val f: PFont, val col: Color, val al: String, val pl: Float, val pr: Float, val on: Boolean, val focus: Boolean, val opts: List<Pair<String, String>>, val disabled: Boolean, val end: String? = null)
data class PBox(
    override val x: Float, override val y: Float, override val w: Float, override val h: Float, val path: List<Int>,
    val bg: Color?, val bgi: String?, val bgs: String?, val bgp: String?, val bd: List<Pair<Float, Color>?>?, val rad: Float, val op: Float, val rot: Float = 0f,
    val click: Boolean, val href: String?, val pos: String?, val pt: Float?, val pb: Float?, val vy: Float,
    val input: PInput?, val sx: Float?, val kids: List<PItem>, val map: Boolean = false, val clip: Boolean = false, val ct: Float? = null, val cb: Float? = null, val spin: Boolean = false,
    val via: Int = 0, val drag: Int = 0,
    /** Corners that differ (top left, top right, bottom right, bottom left). */
    val rads: List<Float>? = null,
    /** A page over the page that scrolls itself: how tall its contents are. */
    val syh: Float? = null,
    /** A title that shrinks: how it looks once the page has scrolled by `sr`. */
    val alt: PBox? = null, val sr: Float = 0f,
    /** A pop-up over the page (Options): the dimmed screen, with its panel inside. */
    val pop: Boolean = false,
    /** A wheel (hours, minutes): where the site has it scrolled to. */
    val wheel: Float? = null,
) : PItem
data class PPage(val bg: Color?, val root: PBox, val h: Float, val w: Float, val sy: Float, val vh: Float, val lay: String, val dark: Boolean = false, val pop: String = "")

private fun color(s: String?): Color? {
    if (s == null || s == "none") return null
    // color-mix() comes back as color(srgb r g b / a), with 0..1 channels
    Regex("color\\(srgb ([^)]*)\\)").find(s)?.let { c ->
        val v = c.groupValues[1].split(Regex("[/\\s]+")).filter { it.isNotEmpty() }.mapNotNull { it.toFloatOrNull() }
        if (v.size >= 3) return Color(v[0].coerceIn(0f, 1f), v[1].coerceIn(0f, 1f), v[2].coerceIn(0f, 1f), if (v.size > 3) v[3].coerceIn(0f, 1f) else 1f)
    }
    val m = Regex("rgba?\\(([^)]*)\\)").find(s) ?: return null
    val v = m.groupValues[1].split(Regex("[,/\\s]+")).filter { it.isNotEmpty() }.mapNotNull { it.toFloatOrNull() }
    if (v.size < 3) return null
    return Color(v[0] / 255f, v[1] / 255f, v[2] / 255f, if (v.size > 3) v[3] else 1f)
}
private fun JSONObject.f(k: String) = optDouble(k, 0.0).toFloat()
private fun font(a: JSONArray?): PFont = if (a == null) PFont("Inter", 16f, 400, 0f, false, 0f)
else PFont(a.optString(0), a.optDouble(1).toFloat(), a.optInt(2, 400), a.optDouble(3).toFloat(), a.optInt(4) == 1, a.optDouble(5).toFloat(), a.optInt(6) == 1)

/** `dim`: how see-through what it's in is (a departed train), which the site's parts share. */
private fun item(o: JSONObject, dim: Float = 1f): PItem? {
    if (o.has("t") && !o.has("p")) return PText(o.f("x"), o.f("y"), o.f("w"), o.f("h"), o.optString("t"), o.optInt("l", 1), font(o.optJSONArray("f")), (color(o.optString("col")) ?: Color.Black).let { it.copy(alpha = it.alpha * dim) },
        o.optString("dec").takeIf { it.isNotEmpty() && it != "null" && !o.isNull("dec") }, o.optString("al"), o.f("mw"))
    if (o.has("svg")) {
        val ps = o.getJSONArray("svg")
        val vb = o.optString("v", "0 0 24 24").split(Regex("[\\s,]+")).mapNotNull { it.toFloatOrNull() }.let { if (it.size == 4) it else listOf(0f, 0f, 24f, 24f) }
        val w = o.f("w"); val h = o.f("h")
        if (w <= 0f || h <= 0f) return null
        val v = ImageVector.Builder("i", w.dp, h.dp, vb[2], vb[3]).apply {
            for (i in 0 until ps.length()) {
                val p = ps.getJSONObject(i)
                val nodes = runCatching { PathParser().parsePathString(p.optString("d")).toNodes() }.getOrNull() ?: continue
                val fill = color(p.optString("f")); val stroke = color(p.optString("s"))
                val a = p.optDouble("o", 1.0).toFloat() * dim
                addPath(nodes, fill = fill?.let { SolidColor(it) }, fillAlpha = a, stroke = stroke?.let { SolidColor(it) }, strokeAlpha = a,
                    strokeLineWidth = p.optDouble("w", 1.0).toFloat(), strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
            }
        }.build()
        return PIcon(o.f("x"), o.f("y"), w, h, v, o.optString("par") == "none")
    }
    val pathA = o.optJSONArray("p")
    val path = if (pathA == null) emptyList() else (0 until pathA.length()).map { pathA.getInt(it) }
    val bdA = o.optJSONArray("bd")
    val inp = o.optJSONObject("in")?.let { i ->
        val opts = i.optJSONArray("opts")
        PInput(i.optString("t"), i.optString("v"), i.optString("ph"), font(i.optJSONArray("f")), color(i.optString("col")) ?: Color.Black, i.optString("al"),
            i.f("pl"), i.f("pr"), i.optBoolean("on"), i.optBoolean("foc"),
            if (opts == null) emptyList() else (0 until opts.length()).map { opts.getJSONArray(it).let { a -> a.optString(0) to a.optString(1) } }, i.optInt("dis") == 1, i.optString("end").takeIf { it.isNotEmpty() })
    }
    val k = o.optJSONArray("k")
    val op = o.optDouble("op", 1.0).toFloat() * dim
    return PBox(
        o.f("x"), o.f("y"), o.f("w"), o.f("h"), path, color(o.optString("bg")), o.optString("bgi").takeIf { it.isNotEmpty() },
        o.optString("bgs").takeIf { it.isNotEmpty() }, o.optString("bgp").takeIf { it.isNotEmpty() },
        if (bdA == null) null else (0 until bdA.length()).map { i -> bdA.optJSONArray(i)?.let { a -> a.optDouble(0).toFloat() to (color(a.optString(1)) ?: Color.Transparent) } },
        o.f("rad"), op, o.f("rot"), o.optInt("c") == 1, o.optString("hr").takeIf { it.isNotEmpty() },
        o.optString("pos").takeIf { it.isNotEmpty() }, if (o.has("pt") && !o.isNull("pt")) o.f("pt") else null, if (o.has("pb") && !o.isNull("pb")) o.f("pb") else null, o.f("vy"),
        inp, if (o.has("sx")) o.f("sx") else null, if (k == null) emptyList() else (0 until k.length()).mapNotNull { k.optJSONObject(it)?.let { c -> item(c, op) } }, o.optInt("map") == 1, o.optInt("clip") == 1,
        if (o.has("ct")) o.f("ct") else null, if (o.has("cb")) o.f("cb") else null, o.optInt("spin") == 1,
        o.optInt("via"), o.optInt("drag"),
        o.optJSONArray("rads")?.let { a -> (0 until 4).map { a.optDouble(it, 0.0).toFloat() } }, if (o.has("syh")) o.f("syh") else null,
        o.optJSONObject("alt")?.let { item(it) } as? PBox, o.f("sr"), o.optInt("pop") == 1, if (o.has("whl")) o.f("whl") else null,
    )
}

fun parsePage(json: String?): PPage? {
    if (json.isNullOrBlank() || json == "null") return null
    return runCatching {
        val o = JSONObject(json)
        if (o.has("error")) return null
        PPage(color(o.optString("bg")), item(o.getJSONObject("root")) as PBox, o.f("h"), o.f("w"), o.f("sy"), o.f("vh"), o.optString("lay"), o.optBoolean("dark"), o.optString("pop"))
    }.getOrNull()
}

/** The site's page `hash` (#route, #trips), drawn natively and kept up to date. */
@Composable
fun PageView(hash: String, onLeave: (() -> Unit)? = null) {
    val p = P
    val board = hash.startsWith("#board")
    val ctx = LocalContext.current
    val dark = androidx.compose.runtime.rememberUpdatedState(p.dark).value
    val scope = rememberCoroutineScope()
    var page by remember { mutableStateOf<PPage?>(PageCache.pages[hash]) }
    var seen by remember { mutableStateOf(false) }
    suspend fun took(json: String?) {
        val pg = withContext(Dispatchers.Default) { parsePage(json) } ?: return
        // The site may still be on the page you came from
        if (board != pg.lay.startsWith("#board")) return
        if (onLeave == null && !board && !pg.lay.startsWith(hash)) return
        if (board && !pg.lay.substringBefore('|').endsWith(hash.takeLast(4).replace('/', ':'))) return
        // A page shown on its own (Settings) closes when the site leaves it (its back button)
        if (onLeave != null) { if (!pg.lay.startsWith(hash)) { if (seen) onLeave(); return }; seen = true }
        page = pg; PageCache.pages[hash] = pg
        if (pg.dark != dark) Look.set(ctx, if (pg.dark) "dark" else "light")
    }
    LaunchedEffect(hash, Nav.want, Nav.settings) {
        // Under Settings: waits, and comes back to its own page after
        if (onLeave == null && Nav.settings) return@LaunchedEffect
        val want = Nav.want?.takeIf { board && it.contains(hash.takeLast(4)) }
        if (want != null && "/./" !in want) { PageCache.pages.remove(hash); page = null }
        took(runCatching { WebCalls.call("pageGo", want ?: hash, timeoutMs = 10_000) }.getOrNull())
        if (want != null && Nav.want == want) Nav.want = null
        var last = -1
        while (true) {
            val v = runCatching { WebCalls.call("pageVersion", timeoutMs = 5_000) }.getOrNull()?.toIntOrNull() ?: -2
            if (v != last) { last = v; took(runCatching { WebCalls.call("page", timeoutMs = 10_000) }.getOrNull()) }
            delay(200)
        }
    }
    val act: (String, Array<Any?>) -> Unit = { fn, args -> scope.launch { took(runCatching { WebCalls.call(fn, *args) }.getOrNull()) } }
    // Back closes what the site has open (a journey, a train, Options); else home
    if (onLeave != null) BackHandler { onLeave() }
    BackHandler(enabled = onLeave == null && (page?.pop?.isNotEmpty() == true || page?.lay?.split('|')?.drop(1)?.any { it.isNotEmpty() && it != "0" && it != "journey" } == true)) {
        scope.launch { if (runCatching { WebCalls.call("pageBack") }.getOrNull() != "true") Nav.goHome() }
    }
    // Date / time and Filter take the whole screen, the menu too
    val sheet = page?.lay?.split('|')?.getOrNull(4) == "sheet"
    // A pop-up covers the menu
    val covers = sheet || page?.pop?.isNotEmpty() == true
    LaunchedEffect(covers) { Nav.sheet = covers }
    androidx.compose.runtime.DisposableEffect(Unit) { onDispose { Nav.sheet = false } }
    var pulling by remember { mutableStateOf(false) }
    Refreshing(board && !sheet, pulling, { pulling = true; scope.launch { took(runCatching { WebCalls.call("pageRefresh", timeoutMs = 20_000) }.getOrNull()); pulling = false } }) {
        val pg = page ?: return@Refreshing
        AnimatedContent(
            targetState = pg, contentKey = { it.lay },
            transitionSpec = {
                // Deeper into a journey slides in from the right, back slides in from the left (as the train page); else a fade
                val d = depth(targetState.lay) - depth(initialState.lay)
                val tw = tween<IntOffset>(300, easing = FastOutSlowInEasing)
                when {
                    d > 0 -> (androidx.compose.animation.slideInHorizontally(tw) { it } + fadeIn(tween(180))) togetherWith (androidx.compose.animation.slideOutHorizontally(tw) { -it / 4 } + fadeOut(tween(180)))
                    d < 0 -> (androidx.compose.animation.slideInHorizontally(tw) { -it / 4 } + fadeIn(tween(180))) togetherWith (androidx.compose.animation.slideOutHorizontally(tw) { it } + fadeOut(tween(180)))
                    else -> fadeIn(tween(180, easing = FastOutSlowInEasing)) togetherWith fadeOut(tween(140))
                }
            }, label = "page",
        ) { cur ->
            PageBody(cur, act)
        }
        PopUp(pg, act)
        StationAsk.path?.let { at ->
            androidx.activity.compose.BackHandler { StationAsk.path = null }
            StationSearch(onPick = { code -> StationAsk.path = null; act("pagePick", arrayOf(JSONArray(at), code)) }, onClose = { StationAsk.path = null }, placeholder = StationAsk.ph.ifEmpty { "Station name" }.substringBefore(", headcode"))
        }
    }
}

/** One laid-out page: scrolls, with its fixed parts on top. */
@Composable
fun PageBody(cur: PPage, act: (String, Array<Any?>) -> Unit) {
    val density = LocalDensity.current
    // Back on a page you came from: where you left it. A new page: where the site has it
    val scroll = remember(cur.lay) {
        val back = depth(cur.lay) < PageCache.depth
        PageCache.depth = depth(cur.lay)
        androidx.compose.foundation.ScrollState(PageCache.scroll[cur.lay]?.takeIf { back } ?: (cur.sy * density.density).roundToInt())
    }
    LaunchedEffect(cur.lay) { androidx.compose.runtime.snapshotFlow { scroll.value }.collect { PageCache.scroll[cur.lay] = it } }
    val scrollPx = { scroll.value / density.density }
    var seenH by remember { mutableStateOf(cur.vh) }
    // Only what's on or near the screen is drawn (a big station's board has hundreds of trains)
    val near = remember(scroll) { androidx.compose.runtime.derivedStateOf { (scroll.value / density.density / 400f).toInt() } }
    val shown: (PItem) -> Boolean = { k -> val top = near.value * 400f - 900f; k.h <= 0f || (k.y + k.h > top && k.y < top + seenH + 2200f) }
    // Swapped stopovers stay where they were dropped until the page comes back in the new order
    LaunchedEffect(cur) { if (StopDrag.dropped) StopDrag.clear() }
    Box(Modifier.fillMaxSize().background(cur.bg ?: P.bg).onSizeChanged { seenH = it.height / density.density }) {
        Box(Modifier.fillMaxSize().verticalScroll(scroll)) {
            Box(Modifier.requiredSize(cur.w.dp, max(cur.h, cur.vh).dp)) {
                Draw(cur.root, 0f, { 0f }, act, scrolled = scrollPx, shown = shown) { b -> stickyY(b, scrollPx(), seenH) }
            }
        }
        // Fixed parts (dialogs, bars) stay put on the screen
        fixedOf(cur.root).forEach { b -> key(b.path) { Box(Modifier.zIndex(2f)) { Draw(b, 0f, { b.vy - b.y }, act, fixedRoot = true) { null } } } }
    }
}

/** Dragging a row past the others (two stopovers, Customise home's list): how far each has moved (CSS px). Past halfway, they make room. */
object StopDrag {
    var on by mutableStateOf(0); private set
    private var off by mutableStateOf(0f)
    var dropped = false; private set
    val tops = HashMap<Int, Float>()
    /** The rows of the list being dragged in (stopovers 1 and 2; the home list from 101), from the top. */
    private fun rows() = tops.keys.filter { it / 100 == on / 100 }.sorted()
    private fun top(n: Int) = tops[n] ?: 0f
    fun start(n: Int) { on = n; off = 0f; dropped = false }
    fun move(d: Float) { val r = rows(); if (r.isNotEmpty()) off = (off + d).coerceIn(min(top(r.first()) - top(on), 0f), max(top(r.last()) - top(on), 0f)) }
    private fun passed(n: Int, r: List<Int>): Boolean {
        val i = r.indexOf(n)
        return if (n > on) off > (top(n) + top(r[i - 1])) / 2 - top(on) else n < on && off < (top(n) + top(r[i + 1])) / 2 - top(on)
    }
    /** The row whose place it would take now. */
    private fun target(): Int { val r = rows(); return (if (off > 0f) r.lastOrNull { it > on && passed(it, r) } else r.firstOrNull { it < on && passed(it, r) }) ?: on }
    /** That place in the list, from 0. */
    fun place() = rows().indexOf(target())
    fun past() = on > 0 && target() != on
    fun drop() { off = top(target()) - top(on); dropped = true }
    fun clear() { on = 0; off = 0f; dropped = false }
    fun shift(n: Int): Float {
        if (on == 0 || n / 100 != on / 100) return 0f
        if (n == on) return off
        val r = rows(); val i = r.indexOf(n)
        return if (i < 0 || !(if (dropped) { val t = target(); if (n > on) n <= t else n >= t } else passed(n, r))) 0f else top(r[if (n > on) i - 1 else i + 1]) - top(n)
    }
}

/** The site's pop-up over the page: the screen dims and its panel slides up from the bottom, and back down when it closes. */
@Composable
fun BoxScope.PopUp(cur: PPage, act: (String, Array<Any?>) -> Unit) {
    val now = cur.root.kids.firstOrNull { it is PBox && it.pop } as? PBox
    var last by remember { mutableStateOf<PBox?>(null) }
    if (now != null) last = now
    val still = LocalInspectionMode.current // a still picture: already up
    val up = remember { androidx.compose.animation.core.Animatable(if (still) 1f else 0f) }
    LaunchedEffect(now != null) {
        if (now != null) up.animateTo(1f, tween(300, easing = FastOutSlowInEasing))
        else if (last != null) { up.animateTo(0f, tween(220, easing = FastOutSlowInEasing)); last = null }
    }
    val b = last ?: return
    val panel = b.kids.filterIsInstance<PBox>().firstOrNull() ?: return
    // Going away: taps no longer count
    val tap: (String, Array<Any?>) -> Unit = { fn, a -> if (now != null) act(fn, a) }
    val quiet = remember { androidx.compose.foundation.interaction.MutableInteractionSource() }
    val base = b.vy - b.y
    Box(Modifier.matchParentSize().zIndex(5f)) {
        // The whole screen dims, under the status bar and the system buttons too
        Box(Modifier.matchParentSize().drawBehind {
            val more = 200f * density
            drawRect(b.bg ?: Color.Black.copy(alpha = .5f), Offset(0f, -more), Size(size.width, size.height + 2 * more), alpha = up.value)
        }.clickable(quiet, null) { tap("pageTap", arrayOf(JSONArray(b.path))) })
        val dy = { base + (1f - up.value) * panel.h }
        // The panel's own colour carries on below it, and a tap on it isn't a tap beside it
        Box(Modifier.offset { IntOffset((panel.x * density).roundToInt(), ((panel.y + dy()) * density).roundToInt()) }.requiredSize(panel.w.dp, panel.h.dp)
            .drawBehind { panel.bg?.let { drawRect(it, Offset(0f, size.height - 1f), Size(size.width, 200f * density)) } }.clickable(quiet, null) {})
        key(cur.pop.ifEmpty { "pop" }) { Draw(panel, 0f, dy, tap, sticky = { null }) }
        // What the pop-up itself opens (Length of stay)
        fixedOf(panel).forEach { f -> key(f.path) { Box(Modifier.zIndex(6f)) { Draw(f, 0f, { f.vy - f.y }, tap, fixedRoot = true) { null } } } }
    }
}

object PageCache { val pages = HashMap<String, PPage>(); val scroll = HashMap<String, Int>(); var depth = 0 }

/** Which station box asked for the station search (its page path), while the search is open. */
object StationAsk { var path by mutableStateOf<List<Int>?>(null); var ph = "" }


private fun fixedOf(b: PBox): List<PBox> = b.kids.filterIsInstance<PBox>().flatMap { if (it.pop) emptyList() else if (it.pos == "fixed") listOf(it) else fixedOf(it) }

/** Where a sticky part is drawn as the page scrolls (in CSS px from the page's top), or null to leave it. */
private fun stickyY(b: PBox, scrollPx: Float, vh: Float): Float? = when {
    b.pos != "sticky" -> null
    // As the browser: stuck while its place is off screen, but never outside its parent
    b.pt != null -> min((b.cb ?: Float.MAX_VALUE) - b.h, max(b.y, scrollPx + b.pt))
    b.pb != null -> max(b.ct ?: -Float.MAX_VALUE, min(b.y, scrollPx + vh - b.pb - b.h))
    else -> null
}

/** One box and what's in it, at its place (dx, dy move it: sticky and fixed parts). */
@Composable
private fun BoxScope.Draw(b: PBox, dx: Float, dy: () -> Float, act: (String, Array<Any?>) -> Unit, fixedRoot: Boolean = false, zi: Float = 0f, scrolled: () -> Float = { 0f }, shown: ((PItem) -> Boolean)? = null, sticky: (PBox) -> Float?) {
    if (b.pos == "fixed" && !fixedRoot) return
    val isSticky = b.pos == "sticky"
    val ddy: () -> Float = if (isSticky) ({ (sticky(b) ?: b.y) - b.y }) else if (b.via > 0) ({ dy() + StopDrag.shift(b.via) }) else dy
    if (b.via > 0) { androidx.compose.runtime.SideEffect { StopDrag.tops[b.via] = b.y }; androidx.compose.runtime.DisposableEffect(b.via) { onDispose { StopDrag.tops.remove(b.via) } } }
    val ctx = LocalContext.current
    // Floating parts (the station list) sit over everything, the sticky header included
    val zz = if (b.path.firstOrNull() == -1 && b.path.size == 2) 3f else if (isSticky) max(zi, 1f) else if (b.via > 0 && StopDrag.on == b.via) max(zi, 0.5f) else zi
    val z = if (zz > 0f) Modifier.zIndex(zz) else Modifier
    if (b.alt != null) { Shrinking(b, b.alt, ddy, scrolled, act, z); return }
    val shape = when { b.rads != null -> RoundedCornerShape(b.rads[0].dp, b.rads[1].dp, b.rads[2].dp, b.rads[3].dp); b.rad < 0f -> CircleShape; b.rad > 0f -> RoundedCornerShape(b.rad.dp); else -> null }
    val gy = glide(b.y); val gh = glide(b.h)
    var m: Modifier = z.offset { IntOffset(((b.x + dx) * density).roundToInt(), ((gy + ddy()) * density).roundToInt()) }.requiredSize(b.w.dp, gh.dp)
    if (b.spin) {
        // The site's loading ring turns as it does there (a CSS animation the page paint can't carry)
        val turn by androidx.compose.animation.core.rememberInfiniteTransition(label = "spin").animateFloat(
            0f, 360f, androidx.compose.animation.core.infiniteRepeatable(androidx.compose.animation.core.tween(800, easing = androidx.compose.animation.core.LinearEasing)), label = "turn",
        )
        val track = b.bd?.getOrNull(1)?.second ?: Color.Gray.copy(alpha = 0.15f)
        val head = b.bd?.getOrNull(0)?.second ?: P.ink
        val wdt = b.bd?.getOrNull(0)?.first ?: 4f
        Box(z.offset { IntOffset(((b.x + dx) * density).roundToInt(), ((b.y + ddy()) * density).roundToInt()) }.requiredSize(b.w.dp, b.h.dp).drawBehind {
            val sw = wdt * density
            val st = androidx.compose.ui.graphics.drawscope.Stroke(sw)
            val inset = Offset(sw / 2, sw / 2); val sz = Size(size.width - sw, size.height - sw)
            drawArc(track, 0f, 360f, false, inset, sz, style = st)
            drawArc(head, turn - 135f, 90f, false, inset, sz, style = st)
        })
        return
    }
    if (b.rot != 0f) m = m.rotate(b.rot)
    if (b.op < 1f) m = m.alpha(b.op)
    if (shape != null) m = m.clip(shape)
    if (b.bg != null) m = m.background(b.bg)
    if (b.bgi != null) m = m.drawBehind { gradient(b.bgi, b.bgs, b.bgp, size) }
    val bd = b.bd
    val even = bd != null && bd.all { it != null && it == bd[0] }
    if (bd != null && shape != null && even) m = m.border(bd[0]!!.first.dp, bd[0]!!.second, shape)
    else if (bd != null) m = m.drawBehind { borders(bd, size, density) }
    if (b.click && b.input == null) m = m.clickable {
        val h = b.href
        if (h != null && (h.startsWith("http") || h.startsWith("mailto:"))) runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(h))) }
        else act("pageTap", arrayOf(JSONArray(b.path)))
    }
    if (b.drag > 0) m = m.pointerInput(b.drag, b.path) {
        detectVerticalDragGestures(
            onDragStart = { StopDrag.start(b.drag) },
            onDragCancel = { StopDrag.clear() },
            onDragEnd = { if (StopDrag.past()) { val to = StopDrag.place(); StopDrag.drop(); if (b.drag > 100) act("pageDrop", arrayOf(JSONArray(b.path), to)) else act("pageTap", arrayOf(JSONArray(b.path))) } else StopDrag.clear() },
        ) { ch, d -> ch.consume(); StopDrag.move(d / density) }
    }
    if (b.w > 0f && b.h > 0f && (b.bg != null || b.bgi != null || b.bd != null || b.click)) Box(m)
    b.input?.let { Input(b, dx, ddy, act, z) }
    if (b.map && !LocalInspectionMode.current) { PageMap(b.path.joinToString(), z.offset { IntOffset(((b.x + dx) * density).roundToInt(), ((b.y + ddy()) * density).roundToInt()) }.requiredSize(b.w.dp, b.h.dp)); return }
    if (b.sx != null) {
        // A sideways list: its own scroll, its contents placed from its left edge
        val hs = rememberScrollState()
        Box(z.offset { IntOffset(((b.x + dx) * density).roundToInt(), ((b.y + ddy()) * density).roundToInt()) }.requiredSize(b.w.dp, b.h.dp).horizontalScroll(hs)) {
            Box(Modifier.requiredSize(b.sx.dp, b.h.dp)) { b.kids.forEach { k -> Item(k, 0f, { 0f }, act, zz, sticky) } }
        }
        return
    }
    if (b.syh != null && b.wheel != null) {
        Wheel(b, b.syh, z.offset { IntOffset(((b.x + dx) * density).roundToInt(), ((b.y + ddy()) * density).roundToInt()) }, act)
        return
    }
    if (b.syh != null) {
        // A page over the page, taller than the screen
        Box(z.offset { IntOffset(((b.x + dx) * density).roundToInt(), ((gy + ddy()) * density).roundToInt()) }.requiredSize(b.w.dp, gh.dp).then(if (shape != null) Modifier.clip(shape) else Modifier).verticalScroll(rememberScrollState())) {
            Box(Modifier.requiredSize(b.w.dp, b.syh.dp)) { b.kids.forEach { k -> Item(k, 0f, { 0f }, act, zz, { null }) } }
        }
        return
    }
    if (b.clip && !isSticky) {
        // A part that cuts off what overflows it (leg bars): its contents drawn inside its own bounds
        Box(z.offset { IntOffset(((b.x + dx) * density).roundToInt(), ((gy + ddy()) * density).roundToInt()) }.requiredSize(b.w.dp, gh.dp).then(if (shape != null) Modifier.clip(shape) else Modifier.clipToBounds())) {
            // Inside, places are from this box's own corner (the box itself already moved with sticky parts)
            b.kids.forEach { k -> Item(k, -b.x, { -gy }, act, zz, sticky) }
        }
        return
    }
    val some = shown != null && b.h > 1500f
    b.kids.forEach { k -> if (!some || shown!!(k)) Item(k, dx, ddy, act, zz, sticky, scrolled, shown) }
}

/** A wheel (hours, minutes): turns by hand, stops with a number in the middle, and tells the site which. */
@Composable
private fun Wheel(b: PBox, tall: Float, at: Modifier, act: (String, Array<Any?>) -> Unit) {
    val d = LocalDensity.current.density
    val row = 48f * d
    val s = remember(b.path) { androidx.compose.foundation.ScrollState(((b.wheel ?: 0f) * d).roundToInt()) }
    LaunchedEffect(s) {
        var told = s.value
        androidx.compose.runtime.snapshotFlow { s.isScrollInProgress }.collect { on ->
            if (on || s.value == told) return@collect
            // Let go: it may roll on a little first
            delay(60)
            if (s.isScrollInProgress) return@collect
            val n = (s.value / row).roundToInt()
            // Caught again while settling: that turn's end counts instead
            try { s.animateScrollTo((n * row).roundToInt()) } catch (e: kotlinx.coroutines.CancellationException) { currentCoroutineContext().ensureActive(); return@collect }
            told = s.value
            act("pageScroll", arrayOf(JSONArray(b.path), n * 48))
        }
    }
    // Numbers fade out above and below the middle, as on the site
    Box(at.requiredSize(b.w.dp, b.h.dp).graphicsLayer { compositingStrategy = androidx.compose.ui.graphics.CompositingStrategy.Offscreen }.drawWithContent {
        drawContent()
        drawRect(androidx.compose.ui.graphics.Brush.verticalGradient(0f to Color.Transparent, .3f to Color.Black, .7f to Color.Black, 1f to Color.Transparent), blendMode = androidx.compose.ui.graphics.BlendMode.DstIn)
    }.clipToBounds().verticalScroll(s)) {
        Box(Modifier.requiredSize(b.w.dp, tall.dp)) { b.kids.forEach { k -> Item(k, 0f, { 0f }, act, 0f, { null }) } }
    }
}

/** A train's title: Map and Save below it, moving beside it as it shrinks with the scroll. Both ends come from the site. */
@Composable
private fun Shrinking(a: PBox, b: PBox, dy: () -> Float, scrolled: () -> Float, act: (String, Array<Any?>) -> Unit, z: Modifier) {
    val at = { if (a.sr <= 0f) 0f else (scrolled() / a.sr).coerceIn(0f, 1f) }
    fun mix(x: Float, y: Float) = x + (y - x) * at()
    // Placed and sized as it scrolls, without drawing the page again
    fun Modifier.between(p: PItem, q: PItem) = layout { m, _ ->
        val d = density
        val pl = m.measure(androidx.compose.ui.unit.Constraints.fixed(max(0, (mix(p.w, q.w) * d).roundToInt()), max(0, (mix(p.h, q.h) * d).roundToInt())))
        layout(0, 0) { pl.place((mix(p.x, q.x) * d).roundToInt(), ((mix(p.y, q.y) + dy()) * d).roundToInt()) }
    }
    @Composable fun pair(p: PItem, q: PItem, op: () -> Float) {
        when {
            p is PBox && q is PBox -> {
                val o = { op() * mix(p.op, q.op) }
                val round = when { p.rad < 0f -> CircleShape; p.rad > 0f -> RoundedCornerShape(p.rad.dp); else -> androidx.compose.ui.graphics.RectangleShape }
                if (p.bg != null || p.click) Box(z.between(p, q).graphicsLayer { alpha = o() }.clip(round).then(if (p.bg != null) Modifier.background(p.bg) else Modifier)
                    .then(if (p.click) Modifier.clickable { act("pageTap", arrayOf(JSONArray(p.path))) } else Modifier))
                p.kids.zip(q.kids).forEach { (k, l) -> pair(k, l, o) }
            }
            p is PText && q is PText -> {
                val lift = if (p.f.line > p.h) (p.f.line - p.h) / 2f else 0f
                val lift2 = if (q.f.line > q.h) (q.f.line - q.h) / 2f else 0f
                Text(p.t, style = style(p.f, p.col), softWrap = false, maxLines = 1, overflow = TextOverflow.Visible, modifier = z.layout { m, _ ->
                    val pl = m.measure(androidx.compose.ui.unit.Constraints())
                    layout(0, 0) {
                        // Scaled about its left middle, so both ends sit where the site has them
                        val y = mix(p.y - lift + p.f.line / 2, q.y - lift2 + q.f.line / 2) * density - pl.height / 2f
                        pl.placeWithLayer((mix(p.x, q.x) * density).roundToInt(), (y + dy() * density).roundToInt()) {
                            transformOrigin = androidx.compose.ui.graphics.TransformOrigin(0f, .5f)
                            val s = mix(1f, q.f.size / p.f.size); scaleX = s; scaleY = s; alpha = op()
                        }
                    }
                })
            }
            p is PIcon && q is PIcon -> Image(p.v, null, contentScale = if (p.stretch) ContentScale.FillBounds else ContentScale.Fit, modifier = z.between(p, q).graphicsLayer { alpha = op() })
        }
    }
    pair(a, b) { 1f }
}

/** Pull down to fetch again (Departures and Arrivals). */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
private fun Refreshing(on: Boolean, now: Boolean, go: () -> Unit, content: @Composable BoxScope.() -> Unit) {
    if (on) androidx.compose.material3.pulltorefresh.PullToRefreshBox(now, go, Modifier.fillMaxSize().background(P.bg), content = content)
    else Box(Modifier.fillMaxSize().background(P.bg), content = content)
}

@Composable
private fun BoxScope.Item(k: PItem, dx: Float, dy: () -> Float, act: (String, Array<Any?>) -> Unit, zi: Float, sticky: (PBox) -> Float?, scrolled: () -> Float = { 0f }, shown: ((PItem) -> Boolean)? = null) {
    val z = if (zi > 0f) Modifier.zIndex(zi) else Modifier
    when (k) {
        is PBox -> key(k.path) { Draw(k, dx, dy, act, zi = zi, scrolled = scrolled, shown = shown, sticky = sticky) }
        is PText -> TextAt(k, dx, dy, z)
        is PIcon -> { val ky = glide(k.y); Image(
            k.v, null, contentScale = if (k.stretch) ContentScale.FillBounds else ContentScale.Fit,
            modifier = z.offset { IntOffset(((k.x + dx) * density).roundToInt(), ((ky + dy()) * density).roundToInt()) }.requiredSize(k.w.dp, k.h.dp),
        ) }
    }
}

private fun family(f: PFont): FontFamily = when {
    f.family.contains("Georgia", true) || f.family.contains("serif", true) && !f.family.contains("sans", true) -> FontFamily.Serif
    f.size >= 20f -> InterHead
    else -> InterText
}

@Composable
private fun style(f: PFont, col: Color): TextStyle {
    val d = LocalDensity.current
    // CSS px are dp: sizes don't follow the phone's font scale, so the text fits where the site put it
    val sz = with(d) { f.size.dp.toSp() }
    val lh = if (f.line > 0f) with(d) { f.line.dp.toSp() } else sz * 1.25f
    return TextStyle(
        color = col, fontFamily = family(f), fontSize = sz, fontWeight = FontWeight(f.weight), lineHeight = lh,
        fontStyle = if (f.italic) FontStyle.Italic else FontStyle.Normal, letterSpacing = if (f.spacing != 0f) with(d) { f.spacing.dp.toSp() } else 0.sp,
        fontFeatureSettings = if (f.tab) "tnum" else null,
        platformStyle = PlatformTextStyle(includeFontPadding = false),
        lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None),
    )
}

@Composable
private fun TextAt(t: PText, dx: Float, dy: () -> Float, z: Modifier = Modifier) {
    val one = t.lines <= 1
    // A single line is measured by its glyphs; the site centres them in the full line height
    val lift = if (one && t.f.line > t.h) (t.f.line - t.h) / 2f else 0f
    val w = if (t.mw > 0f) t.mw else t.w + if (one) 4f else 1.5f
    val ty = glide(t.y)
    Text(
        t.t,
        style = style(t.f, t.col).copy(
            textDecoration = when { t.dec?.contains("line-through") == true -> TextDecoration.LineThrough; t.dec?.contains("underline") == true -> TextDecoration.Underline; else -> null },
            textAlign = when { one -> TextAlign.Start; t.al == "center" -> TextAlign.Center; t.al == "right" || t.al == "end" -> TextAlign.End; else -> TextAlign.Start },
        ),
        softWrap = !one, maxLines = if (one) 1 else Int.MAX_VALUE, overflow = if (t.mw > 0f) TextOverflow.Ellipsis else TextOverflow.Visible,
        modifier = z.offset { IntOffset(((t.x + dx) * density).roundToInt(), ((ty - lift + dy()) * density).roundToInt()) }.requiredWidth(w.dp),
    )
}

/** A text box, list or date on the site's page, as a native field over it. */
@Composable
private fun BoxScope.Input(b: PBox, dx: Float, dy: () -> Float, act: (String, Array<Any?>) -> Unit, z: Modifier = Modifier) {
    val i = b.input ?: return
    if (i.type == "checkbox" || i.type == "radio" || i.type == "hidden" || b.w < 2f || b.h < 2f) return
    val ctx = LocalContext.current
    val at = z.offset { IntOffset(((b.x + dx) * density).roundToInt(), ((b.y + dy()) * density).roundToInt()) }.requiredSize(b.w.dp, b.h.dp)
    val path = JSONArray(b.path)
    if (i.end != null) {
        // From / To / Via: the app's own station search, as on Departures
        Box(at.clickable { StationAsk.path = b.path; StationAsk.ph = i.ph }.padding(start = i.pl.dp, end = i.pr.dp)) {
            Text(i.value.ifEmpty { i.ph }, style = style(i.f, if (i.value.isEmpty()) i.col.copy(alpha = 0.55f) else i.col), maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis, modifier = Modifier.align(androidx.compose.ui.Alignment.CenterStart))
        }
        return
    }
    when (i.type) {
        "select" -> {
            var open by remember { mutableStateOf(false) }
            Box(at.clickable { open = true }.padding(start = i.pl.dp, end = i.pr.dp)) {
                Text(i.opts.firstOrNull { it.first == i.value }?.second ?: i.value, style = style(i.f, i.col), maxLines = 1, modifier = Modifier.align(androidx.compose.ui.Alignment.CenterStart))
                DropdownMenu(open, onDismissRequest = { open = false }) {
                    i.opts.forEach { (v, label) -> DropdownMenuItem(text = { Text(label) }, onClick = { open = false; act("pageChange", arrayOf(path, v)) }) }
                }
            }
        }
        "date", "time" -> Box(at.clickable {
            if (i.type == "date") {
                val c = java.util.Calendar.getInstance()
                Regex("(\\d{4})-(\\d{2})-(\\d{2})").find(i.value)?.destructured?.let { (y, mo, d) -> c.set(y.toInt(), mo.toInt() - 1, d.toInt()) }
                android.app.DatePickerDialog(ctx, { _, y, mo, d -> act("pageChange", arrayOf(path, "%04d-%02d-%02d".format(y, mo + 1, d))) }, c.get(java.util.Calendar.YEAR), c.get(java.util.Calendar.MONTH), c.get(java.util.Calendar.DAY_OF_MONTH)).show()
            } else {
                val (h, mi) = i.value.split(':').let { (it.getOrNull(0)?.toIntOrNull() ?: 12) to (it.getOrNull(1)?.toIntOrNull() ?: 0) }
                android.app.TimePickerDialog(ctx, { _, hh, mm -> act("pageChange", arrayOf(path, "%02d:%02d".format(hh, mm))) }, h, mi, true).show()
            }
        }.padding(start = i.pl.dp, end = i.pr.dp)) {
            Text(i.value, style = style(i.f, i.col), maxLines = 1, modifier = Modifier.align(androidx.compose.ui.Alignment.CenterStart))
        }
        else -> {
            var text by remember(b.path.toString()) { mutableStateOf(i.value) }
            var focused by remember { mutableStateOf(false) }
            LaunchedEffect(i.value) { if (!focused) text = i.value }
            val fr = remember { FocusRequester() }
            val fm = LocalFocusManager.current
            LaunchedEffect(i.focus) { if (i.focus && !focused) runCatching { fr.requestFocus() } }
            BasicTextField(
                value = text, onValueChange = { text = it; act("pageInput", arrayOf(path, it)) }, singleLine = true, enabled = !i.disabled,
                textStyle = style(i.f, i.col), cursorBrush = SolidColor(P.accent),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { act("pageKey", arrayOf(path, "Enter")); fm.clearFocus() }),
                modifier = at.focusRequester(fr).onFocusChanged {
                    if (it.isFocused && !focused) act("pageInput", arrayOf(path, text))
                    if (!it.isFocused && focused) act("pageBlur", emptyArray())
                    focused = it.isFocused
                }.padding(start = i.pl.dp, end = i.pr.dp),
                decorationBox = { inner ->
                    Box(Modifier.fillMaxSize(), contentAlignment = androidx.compose.ui.Alignment.CenterStart) {
                        if (text.isEmpty()) Text(i.ph, style = style(i.f, P.sub), maxLines = 1)
                        inner()
                    }
                },
            )
        }
    }
}

private fun androidx.compose.ui.graphics.drawscope.DrawScope.borders(bd: List<Pair<Float, Color>?>, s: Size, d: Float) {
    bd.getOrNull(0)?.let { (w, c) -> drawRect(c, Offset.Zero, Size(s.width, w * d)) }
    bd.getOrNull(1)?.let { (w, c) -> drawRect(c, Offset(s.width - w * d, 0f), Size(w * d, s.height)) }
    bd.getOrNull(2)?.let { (w, c) -> drawRect(c, Offset(0f, s.height - w * d), Size(s.width, w * d)) }
    bd.getOrNull(3)?.let { (w, c) -> drawRect(c, Offset.Zero, Size(w * d, s.height)) }
}

/** The site's background gradients that draw things: load bars, striped gaps, divider lines. */
private fun androidx.compose.ui.graphics.drawscope.DrawScope.gradient(bgi: String, bgs: String?, bgp: String?, s: Size) {
    val raw = Regex("(rgba?\\([^)]*\\))\\s*([-\\d.]+(?:px|%))?").findAll(bgi).map { m -> (color(m.groupValues[1]) ?: Color.Transparent) to m.groupValues[2] }.toList()
    if (raw.isEmpty()) return
    if (bgi.startsWith("radial")) {
        // A row of dots (the gap between two trains)
        val r = raw[0].second.removeSuffix("px").toFloatOrNull()?.times(density) ?: return
        val step = bgs?.substringBefore(' ')?.removeSuffix("px")?.toFloatOrNull()?.times(density) ?: return
        var x = s.width / 2; while (x - step > -r) x -= step
        while (x < s.width + r) { drawCircle(raw[0].first, r, Offset(x, s.height / 2)); x += step }
        return
    }
    val horizontal = bgi.contains("90deg") || bgi.contains("to right")
    val total = if (horizontal) s.width else s.height
    fun len(v: String, t: Float): Float? = when {
        v.endsWith("%") -> v.removeSuffix("%").toFloatOrNull()?.let { it / 100f * t }
        v.endsWith("px") -> v.removeSuffix("px").toFloatOrNull()?.let { it * density }
        else -> null
    }
    // A solid line drawn with a gradient, sized and placed (dividers inset from the left)
    if (!horizontal && raw.map { it.first }.distinct().size == 1) {
        val sz = bgs?.split(' ')?.filter { it.isNotEmpty() }
        fun dim(v: String?, t: Float): Float = when {
            v == null || v == "auto" -> t
            v.startsWith("calc(100% - ") -> t - ((v.removePrefix("calc(100% - ").removeSuffix(")").removeSuffix("px").toFloatOrNull() ?: 0f) * density)
            else -> len(v, t) ?: t
        }
        val w = dim(sz?.getOrNull(0), s.width); val h = dim(sz?.getOrNull(1), s.height)
        val pos = bgp?.split(' ')?.filter { it.isNotEmpty() }
        val x = pos?.getOrNull(0)?.let { len(it, s.width - w) } ?: 0f
        val y = pos?.getOrNull(1)?.let { len(it, s.height - h) } ?: 0f
        drawRect(raw[0].first, Offset(x, y), Size(w, h))
        return
    }
    if (!horizontal) {
        // A fade from top to bottom (or up, "0deg")
        val up = bgi.contains("(0deg") || bgi.contains("to top")
        val c = raw.map { it.first }.let { l -> l.mapIndexed { i, x -> if (x.alpha == 0f) (l.getOrNull(i + 1) ?: l.getOrNull(i - 1) ?: x).copy(alpha = 0f) else x } }
        drawRect(androidx.compose.ui.graphics.Brush.verticalGradient(if (up) c.reversed() else c))
        return
    }
    // Colour stops left to right; positions not given are spread evenly, and never go back
    val pos = FloatArray(raw.size)
    var last = 0f
    raw.forEachIndexed { i, (_, p) -> val v = len(p, total) ?: if (i == 0) 0f else if (i == raw.lastIndex) total else last; last = max(v, last); pos[i] = last }
    val period = if (bgi.startsWith("repeating")) pos.last().takeIf { it > 0f } ?: return else total
    var start = 0f
    while (start < s.width) {
        if (pos[0] > 0f && start == 0f) drawRect(raw[0].first, Offset(0f, 0f), Size(pos[0], s.height))
        for (i in 0 until raw.lastIndex) {
            val a = start + pos[i]; val b = min(start + pos[i + 1], s.width)
            if (b <= a) continue
            val c1 = raw[i].first; val c2 = raw[i + 1].first
            if (c1 == c2) { if (c1.alpha > 0f) drawRect(c1, Offset(a, 0f), Size(b - a, s.height)) }
            else drawRect(androidx.compose.ui.graphics.Brush.horizontalGradient(listOf(c1, c2), a, b), Offset(a, 0f), Size(b - a, s.height))
        }
        if (!bgi.startsWith("repeating")) { if (pos.last() < s.width) drawRect(raw.last().first, Offset(pos.last(), 0f), Size(s.width - pos.last(), s.height)); break }
        start += period
    }
}

/** A page part's place, gliding to where the site moves it (a list opening, a row appearing) instead of jumping. */
@Composable
private fun glide(v: Float): Float = androidx.compose.animation.core.animateFloatAsState(v, androidx.compose.animation.core.tween(240, easing = FastOutSlowInEasing), label = "glide").value

/** How far into the site a page is, for which way it slides. */
private fun depth(lay: String): Int {
    // The layout key is hash|journey|leg|view|sheet|...: an open journey, then one of its legs, then a sheet each go one deeper
    val p = lay.split('|')
    return p[0].count { it == '/' } + listOf(1, 2, 4).count { p.getOrNull(it)?.isNotEmpty() == true }
}
