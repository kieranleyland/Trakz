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
import androidx.compose.foundation.layout.fillMaxWidth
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView

const val HOME = "#home"

enum class Tab(val label: String, val hash: String?, val icon: ImageVector) {
    HOME("Home", null, Icons.home),
    PLANNER("Planner", null, Icons.planner),
    SAVED("Saved", null, Icons.saved),
    DEPARTURES("Departures", null, Icons.departures),
    MAP("Live map", null, Icons.map),
}

/** Which screen is showing. The website calls in (through MainActivity's bridge) when it moves between pages. */
object Nav {
    var tab by mutableStateOf(Tab.HOME)
    /** Departures' station (CRS), shown natively. */
    var crs by mutableStateOf<String?>(null)
    /** Departures shows arrivals instead. */
    var arr by mutableStateOf(false)
    /** The native Settings screen, over the tabs. */
    var settings by mutableStateOf(false)
    /** A page from the website shown over the current tab (arrivals, settings: not native yet). */
    var webPage by mutableStateOf<String?>(null)
    /** A train to open by its key on Departures (a train's other section). */
    var trainKey by mutableStateOf<String?>(null)
    /** The train open on Departures (its key), and where Back goes from it: the train it was opened from, or a journey's tab. */
    var openTrain: String? = null
    class TrainBack(val crs: String?, val key: String?, val tab: Tab?)
    val trainBack = ArrayList<TrainBack>()
    /** Open a train's own page on Departures at a station. */
    fun showTrain(c: String, key: String) { crs = c.uppercase(); arr = false; trainKey = key; go(Tab.DEPARTURES) }
    /** A train to open once the board loads: its departure time here (HH:MM). */
    var wantStd: String? = null
    /** A journey to open on the Planner (a link from the website to "#route/FROM/TO"). */
    var wantRoute by mutableStateOf<Pair<String, String>?>(null)
    /** A train to show on the live map (uid@date), from a journey's link. */
    var mapFocus by mutableStateOf<String?>(null)
    internal var web: WebView? = null
    private var lastTab = Tab.PLANNER
    val native: Boolean get() = tab.hash == null && webPage == null
    val atHome: Boolean get() = tab == Tab.HOME && webPage == null && !settings
    /** The home tab (drawn natively from the site's home page): Back from a tab comes here. */
    fun goHome() { settings = false; go(Tab.HOME) }

    fun go(t: Tab) {
        if (t == tab && webPage == null) return
        webPage = null; settings = false
        if (tab != Tab.DEPARTURES) lastTab = tab
        tab = t
        if (t.hash != null) web?.evaluateJavascript("location.hash=${q(t.hash)}", null)
    }
    /** A page of the website over the current tab, with Back to return. */
    fun openWeb(hash: String) { webPage = hash; web?.evaluateJavascript("location.hash=${q(hash)}", null) }
    /** The website moved to one of its pages: show the matching tab (natively where it's been rebuilt). */
    fun fromWeb(kind: String, arg: String?) {
        when (kind) {
            "board" -> {
                val c = arg?.substringBefore('@')
                // One train (a journey's train that divides: its other section), by its key: Back returns to the journey
                val key = arg?.substringAfter('@', "")?.takeIf { '@' in it }
                if (c != null && c.length == 3 && key != null) {
                    if (tab == Tab.PLANNER || tab == Tab.SAVED) { trainBack.clear(); trainBack += TrainBack(null, null, tab) }
                    webPage = null; showTrain(c, key); return
                }
                if (c != null && c.length == 3) crs = c.uppercase()
                wantStd = arg?.substringAfter('@', "")?.takeIf { Regex("^\\d{2}:\\d{2}$").matches(it) }
                arr = false; webPage = null; tab = Tab.DEPARTURES
            }
            "board-web" -> { if (webPage == null) webPage = "#board"; tab = Tab.DEPARTURES }
            "trips" -> { webPage = null; tab = Tab.SAVED }
            "map" -> { webPage = null; tab = Tab.MAP; arg?.takeIf { '@' in it }?.let { mapFocus = it } }
            "home" -> { webPage = null; tab = Tab.HOME }
            "settings" -> settings = true
            "route" -> {
                val r = arg?.split('/')
                if (r != null && r.size == 2 && r.all { it.length == 3 }) { wantRoute = r[0].uppercase() to r[1].uppercase(); webPage = null; tab = Tab.PLANNER }
                // The planner's own updates (it writes #route/FROM/TO while searching) don't change the screen
                if (webPage != null) { if (tab != Tab.DEPARTURES) lastTab = tab; webPage = null; tab = Tab.PLANNER }
            }
            else -> if (webPage == null) webPage = "#$kind"
        }
    }
    /** Arrivals at a station: the website's board (the live feed's key covers departures only), inside Departures. */
    fun webArrivals(c: String) { crs = c; tab = Tab.DEPARTURES; openWeb("#board/$c/arr") }
    fun leaveDepartures() = goHome()
    private fun q(s: String) = "'" + s.replace("'", "") + "'"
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
    Column(Modifier.fillMaxSize().background(p.card).imePadding()) {
        Box(Modifier.weight(1f).fillMaxWidth().statusBarsPadding().background(p.bg)) {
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
                        Tab.HOME -> PageView(HOME)
                        Tab.PLANNER -> PageView("#route")
                        Tab.SAVED -> PageView("#trips")
                        Tab.MAP -> LiveMap()
                        else -> Departures()
                    }
                }
            }
            androidx.compose.animation.AnimatedVisibility(
                visible = native && Nav.settings,
                enter = androidx.compose.animation.slideInHorizontally(tween(300, easing = FastOutSlowInEasing)) { it } + fadeIn(tween(200)),
                exit = androidx.compose.animation.slideOutHorizontally(tween(260, easing = FastOutSlowInEasing)) { it } + fadeOut(tween(200)),
            ) { PageView("#settings", onLeave = { Nav.settings = false }) }
        }
        BottomBar()
    }
}

/** The menu, as the website's: no Home button (each page's back arrow goes there). */
private val MENU = Tab.entries - Tab.HOME

@Composable
internal fun BottomBar() {
    val p = P
    val haptic = LocalHapticFeedback.current
    Column(Modifier.fillMaxWidth().background(p.card).navigationBarsPadding()) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
        BoxWithConstraints(Modifier.fillMaxWidth().height(60.dp)) {
            val w = maxWidth / MENU.size
            val at = MENU.indexOf(Nav.tab)
            // On the home page no tab is on: the line waits, hidden, where it was
            var last by remember { mutableStateOf(0) }
            if (at >= 0) last = at
            val x by animateDpAsState(w * last, tween(280, easing = FastOutSlowInEasing), label = "tab")
            // The line over the current tab slides across, as on the website
            if (at >= 0) Box(Modifier.offset(x = x + w * .2f).width(w * .6f).height(3.dp).background(p.accent))
            Row(Modifier.fillMaxSize()) {
                for (t in MENU) {
                    val on = Nav.tab == t
                    val c by animateColorAsState(if (on) p.accent else p.sub, tween(200), label = "c")
                    Column(
                        Modifier.weight(1f).fillMaxSize().selectable(
                            selected = on, role = Role.Tab, interactionSource = remember { MutableInteractionSource() },
                            indication = ripple(bounded = false, radius = 36.dp),
                        ) { haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove); Nav.go(t) },
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Spacer(Modifier.height(10.dp))
                        Icon(t.icon, contentDescription = null, tint = c, modifier = Modifier.size(24.dp))
                        Text(t.label, style = text(12, if (on) 800 else 600, 16), color = c, modifier = Modifier.padding(top = 4.dp))
                    }
                }
            }
        }
    }
}
