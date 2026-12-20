package app.trakz.journeys.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

// ---------- Journeys, as the website's planner finds them ----------

data class Leg(
    val kind: String, val from: String, val to: String, val fromName: String, val toName: String, val depW: Long, val arrW: Long,
    val uid: String, val date: String, val hc: String, val op: String, val train: String, val dest: String,
    val plat: String, val arrPlat: String, val bus: Boolean, val liveDep: Int?, val liveArr: Int?, val cancelled: Boolean,
    val reason: String, val platChanged: Boolean, val steps: List<String>,
)
data class Journey(val key: String, val depW: Long, val arrW: Long, val changes: Int, val saved: Boolean, val warn: String, val legs: List<Leg>)
data class Stop(val crs: String, val name: String, val arrW: Long?, val depW: Long?, val plat: String)

private fun JSONObject.l(k: String): Long? = if (isNull(k) || !has(k)) null else optLong(k)
private fun JSONObject.i(k: String): Int? = if (isNull(k) || !has(k)) null else optInt(k)
fun parseJourney(j: JSONObject) = Journey(
    j.optString("key"), j.optLong("depW"), j.optLong("arrW"), j.optInt("changes"), j.optBoolean("saved"), j.optString("warn"),
    j.optJSONArray("legs")?.let { a ->
        (0 until a.length()).map { a.getJSONObject(it) }.map { l ->
            val lv = l.optJSONObject("live")
            Leg(
                l.optString("kind"), l.optString("from"), l.optString("to"), l.optString("fromName"), l.optString("toName"),
                l.optLong("depW"), l.optLong("arrW"), l.optString("uid"), l.optString("date"), l.optString("hc"), l.optString("op"),
                l.optString("train"), l.optString("dest"), l.optString("plat"), l.optString("arrPlat"), l.optBoolean("bus"),
                lv?.i("dep"), lv?.i("arr"), lv?.optBoolean("x") ?: false, lv?.optString("reason") ?: "", lv?.optBoolean("platChanged") ?: false,
                l.optJSONArray("steps")?.let { s -> (0 until s.length()).map { s.optString(it) } } ?: emptyList(),
            )
        }
    } ?: emptyList(),
)

/** Times here are the website's "wall" milliseconds: UK clock time written as if it were UTC. */
private val HM = SimpleDateFormat("HH:mm", Locale.UK).apply { timeZone = TimeZone.getTimeZone("UTC") }
private val DAY = SimpleDateFormat("EEE d MMM", Locale.UK).apply { timeZone = TimeZone.getTimeZone("UTC") }
fun hm(w: Long) = HM.format(w)
fun wallNow(): Long { val n = System.currentTimeMillis(); return n + TimeZone.getTimeZone("Europe/London").getOffset(n) }
fun dur(ms: Long): String { val m = (ms / 60_000).toInt(); return if (m >= 60) "${m / 60}h ${m % 60}min" else "${m}min" }
private fun dayWord(w: Long): String {
    val d = w / 86_400_000 - wallNow() / 86_400_000
    return when (d) { 0L -> "Today"; 1L -> "Tomorrow"; else -> DAY.format(w) }
}

// ---------- Planner ----------

private class PlanState {
    var from by mutableStateOf<String?>(null)
    var to by mutableStateOf<String?>(null)
    var at by mutableStateOf<Long?>(null) // null: leave now
    var arrive by mutableStateOf(false)
    var rows by mutableStateOf<List<Journey>?>(null)
    var loading by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    var open by mutableStateOf<Journey?>(null)
}
private val plan = PlanState()

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Planner() {
    val p = P
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    var names by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var picking by rememberSaveable { mutableStateOf<String?>(null) } // "from" or "to"
    var when_ by remember { mutableStateOf(false) }
    var recent by remember { mutableStateOf<List<Pair<String, String>>>(emptyList()) }
    var spin by remember { mutableFloatStateOf(0f) }
    val rot by animateFloatAsState(spin, tween(320, easing = FastOutSlowInEasing), label = "swap")
    LaunchedEffect(Unit) {
        names = Api.stations(ctx).associate { it.crs to it.name }
        recent = runCatching {
            val a = JSONArray(WebCalls.call("recents"))
            (0 until a.length()).map { a.getJSONObject(it) }.map { it.optString("from") to it.optString("to") }.filter { it.first.length == 3 && it.second.length == 3 }
        }.getOrDefault(emptyList())
    }
    fun search() {
        val f = plan.from ?: return; val t = plan.to ?: return
        if (f == t) return
        plan.loading = true; plan.error = null
        scope.launch {
            runCatching { JSONObject(WebCalls.call("plan", f, t, plan.at, if (plan.arrive) "arr" else "dep")) }
                .onSuccess { r ->
                    plan.rows = r.optJSONArray("rows")?.let { a -> (0 until a.length()).map { parseJourney(a.getJSONObject(it)) } } ?: emptyList()
                    plan.error = r.optString("error").takeIf { it.isNotEmpty() && it != "null" }
                }
                .onFailure { plan.error = "Journeys couldn't be found. Check your connection and try again." }
            plan.loading = false
        }
    }
    // A link from the website to a journey: fill it in and search
    LaunchedEffect(Nav.wantRoute) {
        Nav.wantRoute?.let { (f, t) -> plan.from = f; plan.to = t; plan.open = null; Nav.wantRoute = null; search() }
    }
    BackHandler(enabled = plan.open == null && plan.rows != null) { plan.rows = null }

    Box(Modifier.fillMaxSize().background(p.bg)) {
        AnimatedContent(
            targetState = plan.open,
            contentKey = { it?.key },
            transitionSpec = {
                val tw = tween<androidx.compose.ui.unit.IntOffset>(320, easing = FastOutSlowInEasing)
                if (targetState != null) (slideInHorizontally(tw) { it } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tw) { -it / 4 } + fadeOut(tween(200)))
                else (slideInHorizontally(tw) { -it / 4 } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tw) { it } + fadeOut(tween(200)))
            },
            label = "journey",
        ) { j ->
            if (j != null) JourneyPage(j, onBack = { plan.open = null }, onSaved = { s -> plan.rows = plan.rows?.map { if (it.key == j.key) it.copy(saved = s) else it }; plan.open = j.copy(saved = s) })
            else LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
                item(key = "head") {
                    Row(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 12.dp, 16.dp, 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        IconBtn(Icons.back, "Back to home") { Nav.goHome() }
                        Spacer(Modifier.width(4.dp))
                        Box(Modifier.height(44.dp).weight(1f), contentAlignment = Alignment.CenterStart) {
                            Text("Plan a journey", style = text(20, 800), color = p.ink, modifier = Modifier.padding(start = 4.dp))
                        }
                        IconBtn(Icons.settings, "Settings") { Nav.settings = true }
                    }
                }
                item(key = "form") {
                    Column(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 0.dp, 16.dp, 16.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f).border(1.dp, p.line)) {
                                Field("From", plan.from?.let { names[it] ?: it }) { picking = "from" }
                                Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
                                Field("To", plan.to?.let { names[it] ?: it }) { picking = "to" }
                            }
                            Box(Modifier.padding(start = 6.dp)) {
                                Box(Modifier.size(44.dp).clickable {
                                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    spin += 180f; val f = plan.from; plan.from = plan.to; plan.to = f
                                    if (plan.rows != null) search()
                                }, contentAlignment = Alignment.Center) {
                                    Icon(Icons.swap, "Swap From and To", tint = p.ink, modifier = Modifier.size(24.dp).rotate(rot))
                                }
                            }
                        }
                        Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Chip(if (plan.at == null) "Leave now" else "${if (plan.arrive) "Arrive by" else "Leave at"} ${dayWord(plan.at!!)} ${hm(plan.at!!)}", true) { when_ = true }
                            if (plan.at != null) Chip("Now", false) { plan.at = null; plan.arrive = false; if (plan.rows != null) search() }
                        }
                        Box(
                            Modifier.padding(top = 12.dp).fillMaxWidth().height(48.dp)
                                .background(if (plan.from != null && plan.to != null) p.accent else p.chip)
                                .clickable(enabled = plan.from != null && plan.to != null) { haptic.performHapticFeedback(HapticFeedbackType.LongPress); search() },
                            contentAlignment = Alignment.Center,
                        ) { Text("Search", style = text(16, 800), color = if (plan.from != null && plan.to != null) p.onAccent else p.sub) }
                    }
                    AnimatedVisibility(plan.loading) { LinearProgressIndicator(Modifier.fillMaxWidth(), color = p.accent, trackColor = p.chip) }
                }
                val rows = plan.rows
                if (rows == null) {
                    if (recent.isNotEmpty()) {
                        item(key = "rh") { Text("Recent journeys", style = text(13, 700), color = p.sub, modifier = Modifier.padding(16.dp, 16.dp, 16.dp, 6.dp)) }
                        items(recent, key = { "r:${it.first}>${it.second}" }) { (f, t) ->
                            Row(
                                Modifier.animateItem().fillMaxWidth().background(p.card).clickable { plan.from = f; plan.to = t; search() }.padding(16.dp, 14.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(Icons.planner, null, tint = p.sub, modifier = Modifier.size(20.dp))
                                Text("${names[f] ?: f} to ${names[t] ?: t}", style = text(16, 600), color = p.ink, modifier = Modifier.padding(start = 12.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
                        }
                    }
                } else {
                    plan.error?.let { e -> item(key = "err") { Hint(e) } }
                    if (rows.isEmpty() && !plan.loading && plan.error == null) item(key = "none") { Hint("No journeys found at this time.") }
                    itemsIndexed(rows, key = { _, j -> j.key }) { i, j ->
                        // Results arrive one after another, sliding up into place
                        var shown by remember { mutableStateOf(false) }
                        LaunchedEffect(Unit) { kotlinx.coroutines.delay(i * 40L); shown = true }
                        AnimatedVisibility(shown, enter = fadeIn(tween(220)) + slideInVertically(tween(280, easing = FastOutSlowInEasing)) { it / 3 }) {
                            JourneyCard(j, Modifier.animateItem().padding(16.dp, 10.dp, 16.dp, 0.dp)) { plan.open = j }
                        }
                    }
                }
            }
        }
        AnimatedVisibility(picking != null, enter = fadeIn(tween(160)), exit = fadeOut(tween(140))) {
            BackHandler { picking = null }
            StationSearch(
                onPick = { c -> if (picking == "from") plan.from = c else plan.to = c; picking = null; if (plan.from != null && plan.to != null) search() },
                onClose = { picking = null },
                placeholder = if (picking == "from") "From" else "To",
            )
        }
        if (when_) WhenDialog(onDone = { at, arr -> plan.at = at; plan.arrive = arr; when_ = false; if (plan.from != null && plan.to != null) search() }, onClose = { when_ = false })
    }
}

@Composable
private fun Field(label: String, value: String?, onClick: () -> Unit) {
    val p = P
    Row(Modifier.fillMaxWidth().height(52.dp).clickable(onClick = onClick).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, style = text(13, 700), color = p.sub, modifier = Modifier.width(44.dp))
        Text(value ?: "Station", style = text(17, if (value != null) 700 else 500), color = if (value != null) p.ink else p.sub, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun Chip(t: String, strong: Boolean, onClick: () -> Unit) {
    val p = P
    Box(Modifier.height(36.dp).border(1.dp, if (strong) p.ink else p.line).clickable(onClick = onClick).padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
        Text(t, style = text(14, 700), color = p.ink)
    }
}

/** Leave at or arrive by a date and time. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WhenDialog(onDone: (Long, Boolean) -> Unit, onClose: () -> Unit) {
    val p = P
    val start = plan.at ?: wallNow()
    var arrive by remember { mutableStateOf(plan.arrive) }
    var step by remember { mutableIntStateOf(0) }
    val date = rememberDatePickerState(initialSelectedDateMillis = start - start % 86_400_000)
    val time = rememberTimePickerState(initialHour = ((start / 3_600_000) % 24).toInt(), initialMinute = ((start / 60_000) % 60).toInt(), is24Hour = true)
    if (step == 0) {
        DatePickerDialog(onDismissRequest = onClose, confirmButton = { TextButton({ step = 1 }) { Text("Next", color = p.accent) } }, dismissButton = { TextButton(onClose) { Text("Cancel", color = p.sub) } }) {
            DatePicker(date)
        }
    } else Dialog(onDismissRequest = onClose) {
        Column(Modifier.background(p.card).padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Row(Modifier.fillMaxWidth().background(p.chip)) {
                listOf(false to "Leave at", true to "Arrive by").forEach { (v, t) ->
                    Box(Modifier.weight(1f).height(40.dp).padding(3.dp).background(if (arrive == v) p.card else Color.Transparent).clickable { arrive = v }, contentAlignment = Alignment.Center) {
                        Text(t, style = text(14, if (arrive == v) 800 else 600), color = if (arrive == v) p.ink else p.sub)
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            TimePicker(time)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClose) { Text("Cancel", color = p.sub) }
                TextButton({ onDone((date.selectedDateMillis ?: (start - start % 86_400_000)) + time.hour * 3_600_000L + time.minute * 60_000L, arrive) }) { Text("Done", color = p.accent) }
            }
        }
    }
}

/** A journey in the list: times (live beside them), how long and how many changes, the trains, and anything to know. */
@Composable
fun JourneyCard(j: Journey, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val p = P
    val first = j.legs.firstOrNull(); val last = j.legs.lastOrNull()
    val cancelled = j.legs.any { it.cancelled }
    Column(modifier.fillMaxWidth().background(p.card).clickable(onClick = onClick).padding(16.dp, 14.dp)) {
        Row(verticalAlignment = Alignment.Bottom) {
            TimeLive(j.depW, first?.liveDep, cancelled && first?.cancelled == true)
            Text("  –  ", style = text(18, 700), color = p.sub)
            TimeLive(j.arrW, last?.liveArr, cancelled && last?.cancelled == true)
            Spacer(Modifier.weight(1f))
            Text("${dur(j.arrW - j.depW)} · ${if (j.changes == 0) "Direct" else "${j.changes} change${if (j.changes == 1) "" else "s"}"}", style = text(13, 600), color = p.sub)
        }
        Row(Modifier.padding(top = 10.dp).fillMaxWidth().height(26.dp), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            for (l in j.legs) {
                val w = ((l.arrW - l.depW) / 60_000f).coerceAtLeast(6f)
                Box(Modifier.weight(w).fillMaxHeight().background(if (l.kind == "rail") p.ink.copy(alpha = .88f) else p.chip).padding(horizontal = 6.dp), contentAlignment = Alignment.CenterStart) {
                    Text(if (l.kind == "rail") l.train.ifEmpty { l.op } else l.steps.firstOrNull() ?: "Link", style = text(12, 700), color = if (l.kind == "rail") p.card else p.ink, maxLines = 1, overflow = TextOverflow.Clip)
                }
            }
        }
        Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("from ${first?.fromName ?: ""}", style = text(14), color = p.sub, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            first?.plat?.takeIf { it.isNotEmpty() && first.kind == "rail" }?.let { Plat(it) }
        }
        val note = when {
            cancelled -> "Trip is not possible" to p.late
            j.warn.isNotEmpty() -> j.warn to p.warn
            else -> j.legs.firstOrNull { (it.liveDep ?: 0) >= 5 || (it.liveArr ?: 0) >= 5 }?.let { "Expected ${maxOf(it.liveDep ?: 0, it.liveArr ?: 0)} min late" to p.warn }
        }
        note?.let { (t, c) ->
            Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.Top) {
                Icon(Icons.alert, null, tint = c, modifier = Modifier.size(16.dp))
                Text(t, style = text(13, 600, 18), color = c, modifier = Modifier.padding(start = 6.dp))
            }
        }
    }
}

@Composable
private fun TimeLive(w: Long, late: Int?, x: Boolean) {
    val p = P
    Row(verticalAlignment = Alignment.Bottom) {
        Text(hm(w), style = text(20, 800), color = if (x) p.sub else p.ink)
        if (x) Text(" Cancelled", style = text(13, 700), color = p.late)
        else if (late != null) Text(" ${hm(w + late * 60_000L)}", style = text(14, 700), color = if (late >= 1) p.late else p.ok)
    }
}

// ---------- A journey's details ----------

@Composable
fun JourneyPage(j: Journey, onBack: () -> Unit, onSaved: (Boolean) -> Unit) {
    val p = P
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    var drag by remember { mutableFloatStateOf(0f) }
    PredictiveBackHandler { progress -> try { progress.collect { drag = it.progress }; onBack() } catch (e: CancellationException) { drag = 0f } }
    val scale by animateFloatAsState(1f - drag * .08f, label = "s")
    var saved by remember(j.key) { mutableStateOf(j.saved) }
    val pop by animateFloatAsState(if (saved) 1f else 0f, tween(260), label = "pop")
    Column(Modifier.fillMaxSize().graphicsLayer { scaleX = scale; scaleY = scale; translationX = drag * 40f }.background(p.bg)) {
        Row(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 12.dp, 16.dp, 12.dp), verticalAlignment = Alignment.Top) {
            IconBtn(Icons.back, "Back", onBack)
            Spacer(Modifier.width(4.dp))
            Column(Modifier.weight(1f).padding(top = 1.dp)) {
                Text("${dayWord(j.depW)} · ${dur(j.arrW - j.depW)} · ${if (j.changes == 0) "Direct" else "${j.changes} change${if (j.changes == 1) "" else "s"}"}", style = text(14, 600), color = p.sub)
                Text("${j.legs.firstOrNull()?.fromName ?: ""} to ${j.legs.lastOrNull()?.toName ?: ""}", style = text(22, 800, 28), color = p.ink)
                Text("${hm(j.depW)} – ${hm(j.arrW)}", style = text(14), color = p.sub, modifier = Modifier.padding(top = 2.dp))
            }
            Box(Modifier.size(44.dp).clickable {
                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                scope.launch { runCatching { WebCalls.call("toggle", j.key) == "true" }.onSuccess { saved = it; onSaved(it) } }
            }, contentAlignment = Alignment.Center) {
                Icon(if (saved) Icons.savedFill else Icons.saved, if (saved) "Remove from saved" else "Save", tint = if (saved) p.accent else p.ink,
                    modifier = Modifier.size(24.dp).graphicsLayer { val s = 1f + .25f * kotlin.math.sin(pop * Math.PI).toFloat(); scaleX = s; scaleY = s })
            }
        }
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp, 12.dp, 16.dp, 32.dp)) {
            itemsIndexed(j.legs, key = { i, _ -> i }) { i, l ->
                if (i > 0) {
                    val prev = j.legs[i - 1]
                    val wait = (l.depW - prev.arrW) / 60_000
                    Row(Modifier.padding(vertical = 10.dp, horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.swap, null, tint = p.sub, modifier = Modifier.size(18.dp))
                        Text(if (l.kind == "rail" && prev.kind == "rail") "Change at ${l.fromName} · $wait min" else "$wait min", style = text(14, 600), color = p.sub, modifier = Modifier.padding(start = 8.dp))
                    }
                }
                LegCard(l)
            }
        }
    }
}

@Composable
private fun LegCard(l: Leg) {
    val p = P
    val scope = rememberCoroutineScope()
    var stops by remember { mutableStateOf<List<Stop>?>(null) }
    var open by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().background(p.card).animateContentSize(tween(260, easing = FastOutSlowInEasing))) {
        StopLine(hm(l.depW), l.liveDep, l.fromName, l.plat, first = true, cancelled = l.cancelled, platChanged = l.platChanged)
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            Rail(Modifier.padding(start = 76.dp), line = true)
            Column(Modifier.weight(1f).padding(start = 12.dp, top = 4.dp, bottom = 8.dp, end = 12.dp)) {
                if (l.kind == "rail") {
                    Text("${l.op}${if (l.hc.isNotEmpty()) " · ${l.hc}" else ""}", style = text(13, 600), color = p.sub)
                    Text("${if (l.bus) "Bus" else "Train"} to ${l.dest}", style = text(16, 700), color = p.ink)
                    if (l.reason.isNotEmpty()) Text(l.reason, style = text(13, 600, 18), color = if (l.cancelled) p.late else p.warn, modifier = Modifier.padding(top = 4.dp))
                    Text(if (open) "Hide stops" else "Show stops", style = text(14, 700), color = p.accent, modifier = Modifier.padding(top = 6.dp).clickable {
                        open = !open
                        if (open && stops == null) scope.launch {
                            stops = runCatching {
                                val a = JSONArray(WebCalls.call("stops", l.uid, l.date, l.from, l.to))
                                (0 until a.length()).map { a.getJSONObject(it) }.map { s -> Stop(s.optString("crs"), s.optString("name"), s.l("arrW"), s.l("depW"), s.optString("plat")) }
                            }.getOrDefault(emptyList())
                        }
                    }.padding(vertical = 4.dp))
                } else {
                    Text(l.steps.joinToString(" · ").ifEmpty { "Link" }, style = text(15, 600), color = p.ink)
                }
            }
        }
        if (open) stops?.drop(1)?.dropLast(1)?.forEach { s ->
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
                Text(hm(s.depW ?: s.arrW ?: 0), style = text(14, 600), color = p.sub, modifier = Modifier.width(76.dp).padding(start = 16.dp, top = 6.dp))
                Rail(Modifier, line = true, dot = true)
                Text(s.name, style = text(14, 600), color = p.sub, modifier = Modifier.padding(start = 12.dp, top = 6.dp, bottom = 6.dp))
            }
        }
        StopLine(hm(l.arrW), l.liveArr, l.toName, l.arrPlat, first = false, cancelled = l.cancelled, platChanged = false)
    }
}

@Composable
private fun StopLine(t: String, late: Int?, name: String, plat: String, first: Boolean, cancelled: Boolean, platChanged: Boolean) {
    val p = P
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), verticalAlignment = Alignment.Top) {
        Column(Modifier.width(76.dp).padding(start = 16.dp, top = 12.dp, bottom = 12.dp)) {
            Text(t, style = text(17, 800), color = p.ink)
            if (cancelled) Text("Cancelled", style = text(12, 700), color = p.late)
            else if (late != null) Text(if (late >= 1) "+$late min" else "On time", style = text(12, 700), color = if (late >= 1) p.late else p.ok)
        }
        Rail(Modifier, line = true, top = !first, bottom = first, big = true)
        Text(name, style = text(16, 800), color = p.ink, modifier = Modifier.weight(1f).padding(start = 12.dp, top = 12.dp, bottom = 12.dp), maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (plat.isNotEmpty()) Box(Modifier.padding(top = 10.dp, end = 12.dp)) { Plat(plat) }
    }
}

/** The line down a leg, with a dot at each stop. */
@Composable
private fun Rail(modifier: Modifier, line: Boolean, top: Boolean = true, bottom: Boolean = true, dot: Boolean = false, big: Boolean = false) {
    val p = P
    Canvas(modifier.width(20.dp).fillMaxHeight()) {
        val cx = size.width / 2; val cy = if (big) 22.dp.toPx() else 16.dp.toPx()
        if (line && top) drawLine(p.accent, Offset(cx, 0f), Offset(cx, if (big) cy else size.height), 3.dp.toPx())
        if (line && bottom) drawLine(p.accent, Offset(cx, cy), Offset(cx, size.height), 3.dp.toPx())
        if (big) { drawCircle(p.card, 7.dp.toPx(), Offset(cx, cy)); drawCircle(p.accent, 7.dp.toPx(), Offset(cx, cy), style = Stroke(3.dp.toPx())) }
        else if (dot) { drawCircle(p.card, 4.dp.toPx(), Offset(cx, cy)); drawCircle(p.accent, 4.dp.toPx(), Offset(cx, cy), style = Stroke(2.dp.toPx())) }
    }
}

// ---------- Saved journeys ----------

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Saved() {
    val p = P
    val scope = rememberCoroutineScope()
    var list by remember { mutableStateOf<List<Journey>?>(null) }
    var open by remember { mutableStateOf<Journey?>(null) }
    suspend fun load() {
        list = runCatching { JSONArray(WebCalls.call("saved")).let { a -> (0 until a.length()).map { parseJourney(a.getJSONObject(it)) } } }.getOrDefault(emptyList())
    }
    LaunchedEffect(Unit) { load() }
    AnimatedContent(
        targetState = open, contentKey = { it?.key },
        transitionSpec = {
            val tw = tween<androidx.compose.ui.unit.IntOffset>(320, easing = FastOutSlowInEasing)
            if (targetState != null) (slideInHorizontally(tw) { it } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tw) { -it / 4 } + fadeOut(tween(200)))
            else (slideInHorizontally(tw) { -it / 4 } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tw) { it } + fadeOut(tween(200)))
        },
        label = "saved",
    ) { j ->
        if (j != null) JourneyPage(j, onBack = { open = null }, onSaved = { s -> if (!s) { list = list?.filter { it.key != j.key }; open = null } })
        else LazyColumn(Modifier.fillMaxSize().background(p.bg), contentPadding = PaddingValues(bottom = 24.dp)) {
            item(key = "head") {
                Row(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 12.dp, 16.dp, 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconBtn(Icons.back, "Back to home") { Nav.goHome() }
                    Spacer(Modifier.width(4.dp))
                    Box(Modifier.height(44.dp).weight(1f), contentAlignment = Alignment.CenterStart) {
                        Text("Saved journeys", style = text(20, 800), color = p.ink, modifier = Modifier.padding(start = 4.dp))
                    }
                }
                Text("Saved on this device. Swipe a journey away to remove it.", style = text(13), color = p.sub, modifier = Modifier.padding(16.dp, 10.dp, 16.dp, 2.dp))
            }
            val l = list
            when {
                l == null -> item { Hint("Loading…") }
                l.isEmpty() -> item { Hint("No saved journeys yet. Open a journey and tap the bookmark to save it.") }
                else -> {
                    val groups = l.groupBy { dayWord(it.depW) }
                    groups.forEach { (day, js) ->
                        item(key = "d:$day") { Text(day, style = text(13, 800), color = p.sub, modifier = Modifier.animateItem().padding(16.dp, 16.dp, 16.dp, 0.dp)) }
                        items(js, key = { it.key }) { j ->
                            val st = rememberSwipeToDismissBoxState(confirmValueChange = { v ->
                                if (v != SwipeToDismissBoxValue.Settled) {
                                    scope.launch { runCatching { WebCalls.call("toggle", j.key) }; list = list?.filter { it.key != j.key } }
                                    true
                                } else false
                            })
                            SwipeToDismissBox(st, modifier = Modifier.animateItem().padding(16.dp, 10.dp, 16.dp, 0.dp), backgroundContent = {
                                Box(Modifier.fillMaxSize().background(p.late).padding(horizontal = 20.dp), contentAlignment = Alignment.CenterEnd) {
                                    Text("Remove", style = text(15, 800), color = Color.White)
                                }
                            }) { JourneyCard(j) { open = j } }
                        }
                    }
                }
            }
        }
    }
}
