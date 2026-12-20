package app.trakz.journeys.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import java.util.Calendar
import java.util.TimeZone

/** The site's "wall" times: Great Britain's clock time, counted as if it were UTC. */
private val LONDON = TimeZone.getTimeZone("Europe/London")
private val UTC = TimeZone.getTimeZone("UTC")
private fun boardWallNow(): Long { val now = System.currentTimeMillis(); return now + LONDON.getOffset(now) }
private fun cal(w: Long) = Calendar.getInstance(UTC).apply { timeInMillis = w }
private val MONTHS = listOf("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")
private val DAYS = listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")

/** A full-screen page with the site's header: back, title, and a tick to apply. */
@Composable
private fun SheetPage(title: String, onClose: () -> Unit, onApply: () -> Unit, content: @Composable () -> Unit) {
    val p = P
    Column(Modifier.fillMaxSize().background(p.bg).clickable(enabled = false) {}) {
        Row(Modifier.fillMaxWidth().height(67.dp).background(p.card).padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            IconBtn(Icons.back, "Close", onClose)
            Text(title, style = head(20, 700, 28), color = p.ink, modifier = Modifier.weight(1f).padding(start = 8.dp))
            Box(Modifier.size(44.dp).background(p.highest, CircleShape).clickable(onClick = onApply), contentAlignment = Alignment.Center) {
                Icon(Icons.check, "Apply", tint = p.ink, modifier = Modifier.size(22.dp))
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2))
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) { content() }
    }
}

/** The site's square switch. */
@Composable
fun SqSwitch(on: Boolean, onChange: (Boolean) -> Unit) {
    val p = P
    val x by androidx.compose.animation.core.animateDpAsState(if (on) 18.dp else 2.dp, label = "knob")
    Box(Modifier.width(40.dp).height(24.dp).background(if (on) p.accent else p.line).clickable { onChange(!on) }) {
        Box(Modifier.offset(x = x, y = 2.dp).size(20.dp).background(Color.White))
    }
}

/** Date/Time for the board: a day, a time, and whether it stays live. */
@Composable
fun WhenPage(live: Boolean, at: Long?, onClose: () -> Unit, onApply: (Long?, Boolean) -> Unit) {
    val p = P
    val ctx = LocalContext.current
    var w by remember { mutableLongStateOf(at ?: boardWallNow()) }
    var isLive by remember { mutableStateOf(live) }
    var picked by remember { mutableStateOf(at != null) }
    val c = cal(w)
    var month by remember { mutableIntStateOf(c.get(Calendar.YEAR) * 12 + c.get(Calendar.MONTH)) }
    fun setDay(y: Int, m: Int, d: Int) { val k = cal(w); k.set(y, m, d); w = k.timeInMillis; picked = true; isLive = false }
    SheetPage("Date / time", onClose, { onApply(if (isLive && !picked) null else w, isLive) }) {
        Column(Modifier.fillMaxWidth().background(p.card).padding(20.dp, 16.dp)) {
            Text("Selected day", style = text(13, 500, 18), color = p.sub)
            Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("${DAYS[c.get(Calendar.DAY_OF_WEEK) - 1]}, ${c.get(Calendar.DAY_OF_MONTH)} ${MONTHS[c.get(Calendar.MONTH)].take(3)} ${c.get(Calendar.YEAR)}", style = text(18, 700, 24), color = p.ink, modifier = Modifier.weight(1f))
                Icon(Icons.pencil, null, tint = p.ink, modifier = Modifier.size(20.dp))
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2))
        // The month, as the site's calendar
        Column(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("${MONTHS[month % 12]} ${month / 12}", style = text(15, 700, 20), color = p.ink, modifier = Modifier.weight(1f).padding(start = 8.dp))
                IconBtn(Icons.chevLeft, "Previous month") { month -= 1 }
                IconBtn(Icons.chev, "Next month") { month += 1 }
            }
            Row(Modifier.padding(top = 8.dp)) {
                listOf("M", "T", "W", "T", "F", "S", "S").forEach { Text(it, style = text(13, 500, 18), color = p.sub, textAlign = TextAlign.Center, modifier = Modifier.weight(1f)) }
            }
            val first = Calendar.getInstance(UTC).apply { clear(); set(month / 12, month % 12, 1) }
            val lead = (first.get(Calendar.DAY_OF_WEEK) + 5) % 7
            val days = first.getActualMaximum(Calendar.DAY_OF_MONTH)
            val selY = c.get(Calendar.YEAR); val selM = c.get(Calendar.MONTH); val selD = c.get(Calendar.DAY_OF_MONTH)
            (0 until (lead + days + 6) / 7).forEach { row ->
                Row(Modifier.padding(top = 8.dp)) {
                    (0 until 7).forEach { col ->
                        val d = row * 7 + col - lead + 1
                        Box(Modifier.weight(1f).height(44.dp), contentAlignment = Alignment.Center) {
                            if (d in 1..days) {
                                val on = selY == month / 12 && selM == month % 12 && selD == d
                                Box(
                                    Modifier.size(44.dp).background(if (on) p.ink else Color.Transparent, CircleShape).clickable { setDay(month / 12, month % 12, d) },
                                    contentAlignment = Alignment.Center,
                                ) { Text("$d", style = text(15, 500, 20), color = if (on) p.card else p.ink) }
                            }
                        }
                    }
                }
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2))
        Row(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 10.dp), horizontalArrangement = Arrangement.End) {
            Text(
                "%02d : %02d".format(c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE)), style = text(18, 700, 24), color = p.ink,
                modifier = Modifier.background(p.highest).clickable {
                    android.app.TimePickerDialog(ctx, { _, h, m -> val k = cal(w); k.set(Calendar.HOUR_OF_DAY, h); k.set(Calendar.MINUTE, m); w = k.timeInMillis; picked = true; isLive = false },
                        c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE), true).show()
                }.padding(12.dp, 6.dp),
            )
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2))
        Row(Modifier.fillMaxWidth().background(p.card).heightIn(min = 52.dp).padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Live (updates every 30 seconds)", style = text(15, 500, 20), color = p.ink, modifier = Modifier.weight(1f))
            SqSwitch(isLive) { isLive = it; if (it) { picked = false; w = boardWallNow() } }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2))
        Row(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 12.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            listOf("Now" to 0L, "in 15min" to 15L, "in 1h" to 60L).forEach { (label, mins) ->
                Box(Modifier.weight(1f).height(40.dp).border(1.dp, p.chipBd).clickable {
                    w = boardWallNow() + mins * 60_000; month = cal(w).let { it.get(Calendar.YEAR) * 12 + it.get(Calendar.MONTH) }
                    picked = mins > 0; if (mins > 0) isLive = false
                }, contentAlignment = Alignment.Center) { Text(label, style = text(14, 600, 14), color = p.ink) }
            }
        }
    }
}

private data class ModeLook(val colour: Color, val icon: ImageVector)
private val MODE_LOOK = mapOf(
    "express" to ModeLook(Color(0xFF282D37), Icons.train), "stopping" to ModeLook(Color(0xFF878C96), Icons.train),
    "rrb" to ModeLook(Color(0xFFE87722), Icons.bus), "metro" to ModeLook(Color(0xFF1E5AA8), Icons.metro),
    "ferry" to ModeLook(Color(0xFF0B6E99), Icons.ferry),
)

/** Filter for the board: a station the train calls at, means of transport, train company. */
@Composable
fun FilterPage(onClose: () -> Unit, onApply: (JSONObject) -> Unit) {
    val p = P
    val ctx = LocalContext.current
    var st by remember { mutableStateOf<FilterState?>(null) }
    LaunchedEffect(Unit) { st = runCatching { WebCalls.call("boardFilter") }.getOrNull()?.let(::parseFilter) }
    var station by remember { mutableStateOf<String?>(null) }
    var stationName by remember { mutableStateOf("") }
    var op by remember { mutableStateOf<String?>(null) }
    val modes = remember { mutableStateMapOf<String, Boolean>() }
    val show = remember { mutableStateMapOf<String, Boolean>() }
    var searching by remember { mutableStateOf(false) }
    var opsOpen by remember { mutableStateOf(false) }
    LaunchedEffect(st) {
        val s = st ?: return@LaunchedEffect
        station = s.station; stationName = s.stationName; op = s.op
        s.modes.forEach { modes[it.key] = it.on }; s.show.forEach { show[it.key] = it.on }
    }
    fun apply() = onApply(JSONObject().put("station", station ?: JSONObject.NULL).put("op", op ?: JSONObject.NULL)
        .put("modes", JSONObject(modes.toMap())).put("show", JSONObject(show.toMap())))
    Box(Modifier.fillMaxSize()) {
        SheetPage("Filter", onClose, ::apply) {
            val s = st
            Column(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 14.dp)) {
                Text("Filter station", style = text(13, 600, 18), color = p.sub)
                Row(Modifier.padding(top = 8.dp).fillMaxWidth().height(48.dp).background(p.bg).clickable { searching = true }.padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(stationName.ifEmpty { "Any station" }, style = text(16, 500, 22), color = if (station != null) p.ink else p.sub, modifier = Modifier.weight(1f))
                    if (station != null) IconBtn(Icons.close, "Clear") { station = null; stationName = "" }
                }
                Text(s?.help ?: "", style = text(13, 400, 18), color = p.sub, modifier = Modifier.padding(top = 6.dp))
            }
            Section("Means of transport")
            val keys = s?.modes?.map { it.key } ?: emptyList()
            listOf("All" to { _: String -> true }, "Local and stopping services only" to { k: String -> k != "express" }, "Express trains only" to { k: String -> k == "express" })
                .forEach { (label, rule) ->
                    val on = keys.isNotEmpty() && keys.all { (modes[it] == true) == rule(it) }
                    Row(Modifier.fillMaxWidth().background(p.card).heightIn(min = 52.dp).clickable { keys.forEach { modes[it] = rule(it) } }.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(label, style = text(16, 500, 22), color = p.ink, modifier = Modifier.weight(1f))
                        if (on) Icon(Icons.check, null, tint = p.ok, modifier = Modifier.size(22.dp))
                    }
                    Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2))
                }
            Spacer(Modifier.height(10.dp))
            s?.modes?.forEach { m ->
                val look = MODE_LOOK[m.key]
                Row(Modifier.fillMaxWidth().background(p.card).height(52.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.width(4.dp).height(52.dp).background(look?.colour ?: p.ink))
                    Box(Modifier.padding(start = 12.dp).size(36.dp).background(look?.colour ?: p.ink), contentAlignment = Alignment.Center) {
                        Icon(look?.icon ?: Icons.train, null, tint = Color.White, modifier = Modifier.size(22.dp))
                    }
                    Text(m.name, style = text(16, 500, 22), color = p.ink, modifier = Modifier.weight(1f).padding(start = 14.dp))
                    Box(Modifier.padding(end = 16.dp)) { SqSwitch(modes[m.key] == true) { modes[m.key] = it } }
                }
                Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2))
            }
            if (!s?.show.isNullOrEmpty()) {
                Section("Show")
                s?.show?.forEach { o ->
                    Row(Modifier.fillMaxWidth().background(p.card).heightIn(min = 52.dp).padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(o.name, style = text(16, 500, 22), color = p.ink, modifier = Modifier.weight(1f))
                        SqSwitch(show[o.key] == true) { show[o.key] = it }
                    }
                    Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2))
                }
            }
            Section("Train company")
            Row(Modifier.fillMaxWidth().background(p.card).heightIn(min = 52.dp).clickable { opsOpen = !opsOpen }.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(s?.ops?.firstOrNull { it.first == op }?.second ?: "All train companies", style = text(16, 500, 22), color = p.ink, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Icon(Icons.chevDown, null, tint = p.ink, modifier = Modifier.size(18.dp))
            }
            if (opsOpen) (listOf<Pair<String?, String>>(null to "All train companies") + (s?.ops ?: emptyList())).forEach { (code, name) ->
                Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2))
                Row(Modifier.fillMaxWidth().background(p.card).heightIn(min = 48.dp).clickable { op = code; opsOpen = false }.padding(horizontal = 28.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(name, style = text(15, if (code == op) 700 else 500, 20), color = p.ink, modifier = Modifier.weight(1f))
                    if (code == op) Icon(Icons.check, null, tint = p.ok, modifier = Modifier.size(20.dp))
                }
            }
            Spacer(Modifier.height(40.dp))
        }
        if (searching) StationSearch(onPick = { c -> stationName = ""; station = c; searching = false }, onClose = { searching = false }, placeholder = "Filter station")
        LaunchedEffect(station) {
            val c = station ?: return@LaunchedEffect
            if (stationName.isEmpty()) stationName = runCatching { Api.stations(ctx) }.getOrNull()?.firstOrNull { it.crs == c }?.name ?: c
        }
    }
}

@Composable
private fun Section(t: String) {
    Text(t, style = text(13, 700, 18), color = P.sub, modifier = Modifier.fillMaxWidth().background(P.bg).padding(16.dp, 18.dp, 16.dp, 8.dp))
}
