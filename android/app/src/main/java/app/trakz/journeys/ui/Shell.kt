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

enum class Tab(val label: String, val hash: String?, val icon: ImageVector) {
    PLANNER("Planner", "#route", Icons.planner),
    SAVED("Saved", "#trips", Icons.saved),
    DEPARTURES("Departures", null, Icons.departures),
    MAP("Live map", "#map", Icons.map),
}

/** Which screen is showing. The website calls in (through MainActivity's bridge) when it moves between pages. */
object Nav {
    var tab by mutableStateOf(Tab.PLANNER)
    /** Departures' station (CRS), shown natively. */
    var crs by mutableStateOf<String?>(null)
    /** Departures is showing a page from the website on top (arrivals, which aren't native yet). */
    var webBoard by mutableStateOf(false)
    /** A train to open once the board loads: its departure time here (HH:MM). */
    var wantStd: String? = null
    internal var web: WebView? = null
    private var lastWebTab = Tab.PLANNER

    fun go(t: Tab) {
        if (t == tab && !webBoard) return
        webBoard = false
        tab = t
        if (t.hash != null) { lastWebTab = t; web?.evaluateJavascript("location.hash=${q(t.hash)}", null) }
    }
    /** The website moved to one of its pages: show the matching tab (and Departures natively). */
    fun fromWeb(kind: String, arg: String?) {
        when (kind) {
            "board" -> {
                val c = arg?.substringBefore('@')
                if (c != null && c.length == 3) crs = c.uppercase()
                wantStd = arg?.substringAfter('@', "")?.takeIf { Regex("^\\d{2}:\\d{2}$").matches(it) }
                webBoard = false; tab = Tab.DEPARTURES
            }
            "board-web" -> { webBoard = true; tab = Tab.DEPARTURES }
            "trips" -> { tab = Tab.SAVED; lastWebTab = tab }
            "map" -> { tab = Tab.MAP; lastWebTab = tab }
            "home", "route", "settings" -> { tab = Tab.PLANNER; lastWebTab = tab }
        }
    }
    /** Arrivals at a station: the website's board, inside Departures. */
    fun webArrivals(c: String) { webBoard = true; web?.evaluateJavascript("location.hash=${q("#board/$c/arr")}", null) }
    fun leaveDepartures() = go(lastWebTab.takeIf { it != Tab.DEPARTURES } ?: Tab.PLANNER)
    private fun q(s: String) = "'" + s.replace("'", "") + "'"
}

object NativeShell {
    /** Called by MainActivity: native screens and the menu, with the website (webRoot) for the pages not rebuilt yet. */
    @JvmStatic
    fun install(a: ComponentActivity, webRoot: View, web: WebView) {
        a.enableEdgeToEdge()
        Nav.web = web
        a.setContent { TrakzTheme { App(a, webRoot, web) } }
    }
    @JvmStatic fun fromWeb(kind: String, arg: String?) = Nav.fromWeb(kind, arg)
}

@Composable
private fun App(a: ComponentActivity, webRoot: View, web: WebView) {
    val p = P
    val native = Nav.tab == Tab.DEPARTURES && !Nav.webBoard
    // Back on the website's pages: the site closes what's on top, then goes Home; Back on Home leaves the app
    BackHandler(enabled = !native) {
        if (Nav.webBoard) { Nav.webBoard = false; return@BackHandler }
        web.evaluateJavascript("window.trakzBack ? window.trakzBack() : null") { v ->
            if (v == "true") return@evaluateJavascript
            if (v == "null" && web.canGoBack()) web.goBack() else a.finish()
        }
    }
    BackHandler(enabled = native) { Nav.leaveDepartures() }
    Column(Modifier.fillMaxSize().background(p.card).imePadding()) {
        Box(Modifier.weight(1f).fillMaxWidth().statusBarsPadding().background(p.bg)) {
            AndroidView(factory = { (webRoot.parent as? ViewGroup)?.removeView(webRoot); webRoot }, modifier = Modifier.fillMaxSize())
            androidx.compose.animation.AnimatedVisibility(
                visible = native,
                enter = fadeIn(tween(220)) + scaleIn(tween(260, easing = FastOutSlowInEasing), initialScale = .96f),
                exit = fadeOut(tween(180)) + scaleOut(tween(200), targetScale = .98f),
            ) { Departures() }
        }
        BottomBar()
    }
}

@Composable
private fun BottomBar() {
    val p = P
    val haptic = LocalHapticFeedback.current
    Column(Modifier.fillMaxWidth().background(p.card).navigationBarsPadding()) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
        BoxWithConstraints(Modifier.fillMaxWidth().height(64.dp)) {
            val w = maxWidth / Tab.entries.size
            val x by animateDpAsState(w * Nav.tab.ordinal, tween(280, easing = FastOutSlowInEasing), label = "tab")
            // The line over the current tab slides across, as on the website
            Box(Modifier.offset(x = x + w * .15f).width(w * .7f).height(3.dp).background(p.accent))
            Row(Modifier.fillMaxSize()) {
                for (t in Tab.entries) {
                    val on = Nav.tab == t
                    val c by animateColorAsState(if (on) p.accent else p.sub, tween(200), label = "c")
                    Column(
                        Modifier.weight(1f).fillMaxSize().selectable(
                            selected = on, role = Role.Tab, interactionSource = remember { MutableInteractionSource() },
                            indication = ripple(bounded = false, radius = 36.dp),
                        ) { haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove); Nav.go(t) },
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Spacer(Modifier.height(11.dp))
                        Icon(t.icon, contentDescription = null, tint = c, modifier = Modifier.size(24.dp))
                        Text(t.label, style = text(12, if (on) 800 else 600), color = c, modifier = Modifier.padding(top = 3.dp))
                    }
                }
            }
        }
    }
}
