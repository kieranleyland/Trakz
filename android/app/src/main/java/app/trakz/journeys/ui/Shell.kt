package app.trakz.journeys.ui

import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView


enum class Tab(val label: String, val page: String?, val icon: ImageVector) {
    HOME("Home", "#home", Icons.home),
    PLANNER("Planner", "#route", Icons.planner),
    DEPARTURES("Departures", "#board//dep", Icons.departing),
    ARRIVALS("Arrivals", "#board//arr", Icons.arriving),
    SAVED("Saved", "#trips", Icons.saved),
    MAP("Live map", null, Icons.map),
}

/** Which screen is showing. The website calls in (through MainActivity's bridge) when it moves between pages. */
object Nav {
    var tab by mutableStateOf(Tab.HOME)
    /** Settings, over the tabs. */
    var settings by mutableStateOf(false)
    /** A page from the website shown as it is (one the app has no tab for: a shared journey's link). */
    var webPage by mutableStateOf<String?>(null)
    /** Where Departures or Arrivals should go: a station (#board/CBG/dep), or one of its trains. */
    var want by mutableStateOf<String?>(null)
    /** Date / time or Filter is open: it takes the whole screen, so the menu hides. */
    var sheet by mutableStateOf(false)
    /** A train to show on the live map (uid@date), from a journey's link. */
    var mapFocus by mutableStateOf<String?>(null)
    internal var web: WebView? = null
    private var went = 0L
    val native: Boolean get() = webPage == null
    val atHome: Boolean get() = tab == Tab.HOME && webPage == null && !settings
    /** The home tab: Back from a tab comes here. */
    fun goHome() { settings = false; go(Tab.HOME) }

    fun go(t: Tab) {
        // Departures or Arrivals again, with a train open: back to the board
        if (t == tab && webPage == null) { if (!settings && t.page?.startsWith("#board") == true) want = t.page.replace("//", "/./"); return }
        webPage = null; settings = false; tab = t
        went = android.os.SystemClock.uptimeMillis()
    }
    /** A station's departures or arrivals, or one of its trains by its key (uid@date). */
    fun board(crs: String, arr: Boolean = false, key: String? = null) {
        go(if (arr) Tab.ARRIVALS else Tab.DEPARTURES)
        want = "#board/${crs.uppercase()}/${if (arr) "arr" else "dep"}" + (key?.let { "/" + it.replace("@", "%40") } ?: "")
    }
    /** The website moved to one of its pages: show the matching tab. */
    fun fromWeb(kind: String, arg: String?) {
        val t = when (kind) {
            "home" -> Tab.HOME
            "route" -> Tab.PLANNER
            "boards" -> if (arg == "arr") Tab.ARRIVALS else Tab.DEPARTURES
            "trips" -> Tab.SAVED
            "map" -> Tab.MAP
            "settings" -> { settings = true; return }
            else -> { if (webPage == null) webPage = "#$kind"; return }
        }
        // The site catching up with the menu: you've already moved on
        if (t != tab && android.os.SystemClock.uptimeMillis() - went < 700) return
        if (kind == "map") arg?.takeIf { '@' in it }?.let { mapFocus = it }
        webPage = null; tab = t
        if (t != Tab.HOME) settings = false
    }
}

object NativeShell {
    /** Called by MainActivity: native screens and the menu, with the website (webRoot) for the pages not rebuilt yet. */
    @JvmStatic
    fun install(a: ComponentActivity, webRoot: View, web: WebView) {
        a.enableEdgeToEdge()
        Nav.web = web
        Look.load(a)
        a.setContent { TrakzTheme { App(a, webRoot, web) } }
    }
    @JvmStatic fun fromWeb(kind: String, arg: String?) = Nav.fromWeb(kind, arg)
}

@Composable
private fun App(a: ComponentActivity, webRoot: View, web: WebView) {
    val p = P
    val native = Nav.native
    // Back on the website's pages: the site closes what's on top; a page over a tab goes back to the tab
    BackHandler(enabled = !native) {
        if (Nav.atHome) { a.finish(); return@BackHandler }
        if (Nav.webPage != null) { Nav.goHome(); return@BackHandler }
        web.evaluateJavascript("window.trakzBack ? window.trakzBack() : null") { v ->
            if (v == "true") return@evaluateJavascript
            if (v == "null" && web.canGoBack()) web.goBack() else Nav.goHome()
        }
    }
    // Back on a native tab goes home, as each page's back button
    BackHandler(enabled = native) { if (Nav.atHome) a.finish() else Nav.goHome() }
    val typing = androidx.compose.foundation.layout.WindowInsets.ime.getBottom(androidx.compose.ui.platform.LocalDensity.current) > 0
    Box(Modifier.fillMaxSize().background(p.bg).imePadding().navigationBarsPadding()) {
        Box(Modifier.fillMaxSize().statusBarsPadding().background(p.bg)) {
            AndroidView(factory = { (webRoot.parent as? ViewGroup)?.removeView(webRoot); webRoot }, modifier = Modifier.fillMaxSize())
            androidx.compose.animation.AnimatedVisibility(
                visible = native,
                enter = fadeIn(tween(220)) + scaleIn(tween(260, easing = FastOutSlowInEasing), initialScale = .96f),
                exit = fadeOut(tween(180)) + scaleOut(tween(200), targetScale = .98f),
            ) {
                // Between tabs: a quick cross-fade over the page colour, so the website underneath never shows
                androidx.compose.animation.AnimatedContent(
                    targetState = Nav.tab,
                    modifier = Modifier.fillMaxSize().background(p.bg),
                    transitionSpec = { fadeIn(tween(180)) togetherWith fadeOut(tween(180)) },
                    label = "tab",
                ) { t ->
                    when (t) {
                        Tab.MAP -> LiveMap()
                        else -> PageView(t.page!!)
                    }
                }
            }
            androidx.compose.animation.AnimatedVisibility(
                visible = native && Nav.settings,
                enter = androidx.compose.animation.slideInHorizontally(tween(300, easing = FastOutSlowInEasing)) { it } + fadeIn(tween(200)),
                exit = androidx.compose.animation.slideOutHorizontally(tween(260, easing = FastOutSlowInEasing)) { it } + fadeOut(tween(200)),
            ) { PageView("#settings", onLeave = { Nav.settings = false }) }
        }
        androidx.compose.animation.AnimatedVisibility(
            visible = !typing && !Nav.sheet && StationAsk.path == null, modifier = Modifier.align(Alignment.BottomCenter),
            enter = fadeIn(tween(180)), exit = fadeOut(tween(120)),
        ) { BottomBar() }
        UpdateSheet()
    }
}

/** The menu, as the website's: a rounded bar over the page, with the page you're on in a pill. The home page has none on. */
private val MENU = Tab.entries - Tab.HOME

@Composable
internal fun BottomBar() {
    val p = P
    val haptic = LocalHapticFeedback.current
    val label = text(11, 600, 14)
    val measure = androidx.compose.ui.text.rememberTextMeasurer()
    val bar = androidx.compose.foundation.shape.RoundedCornerShape(36.dp)
    Box(Modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp, bottom = 14.dp).widthIn(max = 520.dp).height(72.dp).shadow(14.dp, bar, ambientColor = Color(0x660F1513), spotColor = Color(0x660F1513)).background(p.card, bar)) {
        BoxWithConstraints(Modifier.fillMaxSize().padding(7.dp)) {
            // Each button as wide as its word, and an equal share of what's left; the page you're on a little wider
            val density = androidx.compose.ui.platform.LocalDensity.current
            val words = remember(density) { MENU.map { with(density) { measure.measure(it.label, label, softWrap = false, maxLines = 1).size.width.toDp() } } }
            val at = MENU.indexOf(Nav.tab)
            val own = words.mapIndexed { i, w -> w + if (i == at) 26.dp else 14.dp }
            val spare = ((maxWidth - own.fold(0.dp) { a, b -> a + b }) / MENU.size).coerceAtLeast(0.dp)
            val widths = own.map { it + spare }
            val slide = tween<androidx.compose.ui.unit.Dp>(280, easing = FastOutSlowInEasing)
            var last by remember { mutableStateOf(0) }
            if (at >= 0) last = at
            val x by animateDpAsState(widths.take(last).fold(0.dp) { a, b -> a + b }, slide, label = "x")
            val w by animateDpAsState(widths[last], slide, label = "w")
            val seen by androidx.compose.animation.core.animateFloatAsState(if (at >= 0) 1f else 0f, tween(200), label = "on")
            Box(Modifier.offset(x = x).width(w).fillMaxHeight().alpha(seen).background(p.ink, androidx.compose.foundation.shape.RoundedCornerShape(24.dp)))
            Row(Modifier.fillMaxSize()) {
                MENU.forEachIndexed { i, t ->
                    val on = i == at
                    val c by animateColorAsState(if (on) p.card else p.sub, tween(200), label = "c")
                    val wide by animateDpAsState(widths[i], slide, label = "wide")
                    Column(
                        Modifier.width(wide).fillMaxHeight().selectable(
                            selected = on, role = Role.Tab, interactionSource = remember { MutableInteractionSource() },
                            indication = ripple(bounded = false, radius = 36.dp),
                        ) { haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove); Nav.go(t) },
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = androidx.compose.foundation.layout.Arrangement.Center,
                    ) {
                        Icon(t.icon, contentDescription = null, tint = c, modifier = Modifier.size(22.dp))
                        Text(t.label, style = label, color = c, maxLines = 1, softWrap = false, modifier = Modifier.padding(top = 4.dp))
                    }
                }
            }
        }
    }
}
