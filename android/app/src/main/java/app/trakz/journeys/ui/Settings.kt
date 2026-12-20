package app.trakz.journeys.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject

/** Light, dark or the phone's setting: kept by the app (for its own screens) and sent to the website. */
object Look {
    var mode by mutableStateOf("auto")
    fun load(ctx: Context) { mode = ctx.getSharedPreferences("native", 0).getString("mode", "auto") ?: "auto" }
    fun set(ctx: Context, m: String) { mode = m; ctx.getSharedPreferences("native", 0).edit().putString("mode", m).apply() }
}

/** Settings, rebuilt natively: appearance, the experimental options, updates and links. */
@Composable
fun Settings(onBack: () -> Unit) {
    val p = P
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var exit by remember { mutableStateOf<Boolean?>(null) }
    var repay by remember { mutableStateOf<Boolean?>(null) }
    var profile by remember { mutableStateOf(false) }
    fun apply(j: String?) {
        runCatching { JSONObject(j!!) }.getOrNull()?.let {
            exit = it.optBoolean("exit"); repay = it.optBoolean("repay"); profile = it.optBoolean("profile")
            it.optString("mode").takeIf { m -> m in listOf("auto", "light", "dark") && m != Look.mode }?.let { m -> Look.set(ctx, m) }
        }
    }
    LaunchedEffect(Unit) { apply(runCatching { WebCalls.call("settings") }.getOrNull()) }
    fun set(k: String, v: Any) = scope.launch { apply(runCatching { WebCalls.call("setSetting", k, v) }.getOrNull()) }
    BackHandler(onBack = onBack)
    Column(Modifier.fillMaxSize().background(p.bg)) {
        Row(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 12.dp, 16.dp, 10.dp), verticalAlignment = Alignment.CenterVertically) {
            IconBtn(Icons.back, "Back", onBack)
            Spacer(Modifier.width(8.dp))
            Text("Settings", style = text(20, 700), color = p.ink)
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            Text("Saved on this device", style = text(13), color = p.sub, modifier = Modifier.padding(16.dp, 10.dp, 16.dp, 2.dp))
            Card("Appearance", "Auto follows your phone's light or dark setting.") {
                Pick(listOf("auto" to "Auto", "light" to "Light", "dark" to "Dark"), Look.mode) { Look.set(ctx, it); set("mode", it) }
            }
            Card("Profile and watch", "Your journeys on all your devices, and the Trakz app for Wear OS.") {
                Button("Open") { onBack(); Nav.openWeb("#settings") }
            }
            Card("App updates", "Trakz looks for a new build each time you open it.") {
                Button("Check for updates") { (ctx as? android.app.Activity)?.let { app.trakz.journeys.Updater.check(it, true) } }
            }
            Card(
                "Experimental: where to get off",
                "Which side the doors open, and whether the way out is at the front, middle or rear of the train, at the stop you get off. " +
                    "Worked out from OpenStreetMap, so only where stations are mapped well, and it can be wrong: check the signs.",
            ) { exit?.let { v -> Pick(listOf(false to "Off", true to "On"), v) { exit = it; set("exit", it) } } }
            Card(
                "Experimental: Delay Repay",
                "On a saved journey arriving late, a button to the train company's Delay Repay page with what it pays for the delay. Check the claim on their site.",
            ) { repay?.let { v -> Pick(listOf(false to "Off", true to "On"), v) { repay = it; set("repay", it) } } }
            Card("About", null) {
                listOf("Privacy" to "$SITE/privacy.html", "Data sources" to "$SITE/privacy.html#sources", "Open source on GitHub" to "https://github.com/kieranleyland/Trakz")
                    .forEach { (label, url) ->
                        Text(label, style = text(15, 600), color = p.accent, modifier = Modifier.fillMaxWidth().clickable {
                            runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
                        }.padding(vertical = 8.dp))
                    }
            }
        }
    }
}

@Composable
private fun Card(title: String, body: String?, content: @Composable () -> Unit) {
    val p = P
    Column(Modifier.padding(16.dp, 10.dp, 16.dp, 0.dp).fillMaxWidth().background(p.card).padding(16.dp)) {
        Text(title, style = text(16, 700), color = p.ink)
        body?.let { Text(it, style = text(14, 500, 20), color = p.sub, modifier = Modifier.padding(top = 4.dp, bottom = 12.dp)) }
        content()
    }
}

@Composable
private fun Button(label: String, onClick: () -> Unit) {
    val p = P
    Box(Modifier.height(40.dp).background(p.chip).clickable(onClick = onClick).padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
        Text(label, style = text(14, 700), color = p.ink)
    }
}

/** A row of choices with a pill that slides to the picked one. */
@Composable
private fun <T> Pick(options: List<Pair<T, String>>, picked: T, onPick: (T) -> Unit) {
    val p = P
    val i = options.indexOfFirst { it.first == picked }.coerceAtLeast(0)
    val at by animateFloatAsState(i.toFloat(), tween(220, easing = FastOutSlowInEasing), label = "pick")
    BoxWithConstraints(Modifier.fillMaxWidth().height(40.dp).background(p.chip)) {
        val w = maxWidth / options.size
        Box(Modifier.offset(x = w * at).width(w).fillMaxHeight().padding(3.dp).background(p.card))
        Row(Modifier.fillMaxSize()) {
            options.forEach { (v, label) ->
                Box(Modifier.weight(1f).fillMaxHeight().clickable { if (v != picked) onPick(v) }, contentAlignment = Alignment.Center) {
                    Text(label, style = text(14, if (v == picked) 700 else 600), color = if (v == picked) p.ink else p.sub)
                }
            }
        }
    }
}
