package app.trakz.journeys.ui

import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.expandVertically
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** How a train is running at this station, in words and colour. */
@Composable
fun running(s: Service): Pair<String, Color> {
    val p = P
    val e = s.etd ?: return "" to p.sub
    return when {
        s.cancelled || e.equals("Cancelled", true) -> "Cancelled" to p.late
        e.equals("On time", true) -> "On time" to p.ok
        e.equals("Delayed", true) -> "Delayed" to p.late
        Regex("^\\d{2}:\\d{2}$").matches(e) -> "Exp. $e" to (if (minsLate(s.std, e) >= 10) p.late else p.warn)
        else -> e to p.sub
    }
}
fun minsLate(std: String?, et: String?): Int {
    fun m(t: String?) = t?.split(':')?.takeIf { it.size == 2 }?.let { it[0].toIntOrNull()?.times(60)?.plus(it[1].toIntOrNull() ?: 0) }
    val a = m(std) ?: return 0; val b = m(et) ?: return 0
    return ((b - a + 1440 + 720) % 1440) - 720
}
fun ago(at: Long, now: Long): String = ((now - at) / 60_000).let { if (it < 1) "Updated now" else "Updated $it min ago" }

/** The last board shown, so coming back to Departures draws it straight away. */
object BoardCache { var model: BoardModel? = null }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Departures() {
    val p = P
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    if (Nav.crs == null) Nav.crs = Recents.get(ctx).firstOrNull()
    val crs = Nav.crs
    var searching by rememberSaveable { mutableStateOf(crs == null) }
    var model by remember { mutableStateOf(BoardCache.model?.takeIf { it.crs == crs }) }
    var page by rememberSaveable { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    // Not tied to the station: a train's other section is at another one, and the page stays up until it's ready
    var train by remember { mutableStateOf<WEl?>(null) }
    var trainId by remember { mutableStateOf<String?>(null) }
    var opening by remember { Nav.openTrain = null; mutableStateOf(false) }
    var trainMap by remember { mutableStateOf(false) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }

    fun took(json: String?) { json?.let(::parseBoard)?.let { model = it; BoardCache.model = it } }
    suspend fun ask(fn: String, vararg args: Any?) = took(runCatching { WebCalls.call(fn, *args) }.getOrNull())
    fun act(name: String, arg: Any? = null) { scope.launch { ask("boardAct", name, arg) } }

    // The site's board: opened for this station, then read again every few seconds (the site keeps it live)
    LaunchedEffect(crs) {
        if (crs == null) return@LaunchedEffect
        Recents.add(ctx, crs)
        ask("board", crs, if (Nav.arr) "arr" else null)
        while (true) { delay(5_000); ask("boardModel"); now = System.currentTimeMillis() }
    }
    val arr = model?.view == "arr"
    LaunchedEffect(arr) { Nav.arr = arr }

    // A train's page: the site's own page for it (Stops, Coach sequence), drawn natively and kept live
    fun openRow(r: BoardRow) {
        Nav.trainBack.clear()
        scope.launch { parseTree(runCatching { WebCalls.call("train", r.key) }.getOrNull())?.let { trainId = r.key; Nav.openTrain = r.key; train = it } }
    }
    LaunchedEffect(train != null) {
        while (train != null) { delay(30_000); parseTree(runCatching { WebCalls.call("trainRefresh") }.getOrNull())?.let { if (train != null) train = it } }
    }
    // A train's other section: its own page, the board moved to it. One watcher for as long as Departures is up: the
    // station changes with the train, and a watcher per station was closed along with the request it had just taken.
    LaunchedEffect(Unit) {
        androidx.compose.runtime.snapshotFlow { Nav.trainKey }.collect { key ->
            val c = Nav.crs
            if (key == null || c == null) return@collect
            opening = true; Nav.trainKey = null; searching = false; trainMap = false
            val got = parseTree(runCatching { WebCalls.call("trainAt", c, key, timeoutMs = 25_000) }.getOrNull())
            if (got != null) { trainId = key; Nav.openTrain = key; train = got }
            else android.widget.Toast.makeText(ctx, "Couldn't open that train. Try again.", android.widget.Toast.LENGTH_SHORT).show()
            opening = false
            ask("boardModel")
        }
    }
    // Another station chosen (search, the live map): its board, not the train that was open
    LaunchedEffect(crs) { if (!opening && Nav.trainKey == null) { train = null; Nav.openTrain = null } }
    /** Back from a train: to the train or journey it was opened from, else the board. */
    fun closeTrain() {
        val b = Nav.trainBack.removeLastOrNull()
        when {
            b?.tab != null -> { train = null; Nav.openTrain = null; Nav.go(b.tab) }
            b?.key != null -> { Nav.crs = b.crs; Nav.trainKey = b.key }
            else -> { train = null; Nav.openTrain = null }
        }
    }
    // Opened for one train (from the live map or a journey)
    LaunchedEffect(model) {
        val want = Nav.wantStd ?: return@LaunchedEffect
        model?.rows?.firstOrNull { it.time == want }?.let { Nav.wantStd = null; openRow(it) }
    }
    androidx.activity.compose.BackHandler(enabled = searching && crs != null) { searching = false }
    androidx.activity.compose.BackHandler(enabled = page != null) { page = null }
    androidx.activity.compose.BackHandler(enabled = train != null && !trainMap) { closeTrain() }
    androidx.activity.compose.BackHandler(enabled = trainMap) { trainMap = false; scope.launch { parseTree(runCatching { WebCalls.call("trainTab", "journey") }.getOrNull())?.let { train = it } } }

    Box(Modifier.fillMaxSize().background(p.bg)) {
        AnimatedContent(
            targetState = train?.let { trainId to it },
            contentKey = { it?.first },
            transitionSpec = {
                val tw = tween<androidx.compose.ui.unit.IntOffset>(320, easing = FastOutSlowInEasing)
                if (targetState != null) (slideInHorizontally(tw) { it } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tw) { -it / 4 } + fadeOut(tween(200)))
                else (slideInHorizontally(tw) { -it / 4 } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tw) { it } + fadeOut(tween(200)))
            },
            label = "train",
        ) { shown ->
            val svc = shown?.second
            if (svc != null && trainMap) Box(Modifier.fillMaxSize()) {
                // The train's own map: its journey along the line and where it is now (not the live map)
                PageMap("train", Modifier.fillMaxSize(), noteStart = 68.dp)
                Box(Modifier.padding(12.dp).size(44.dp).background(p.card).border(1.dp, p.chipBd).clickable { trainMap = false; scope.launch { parseTree(runCatching { WebCalls.call("trainTab", "journey") }.getOrNull())?.let { train = it } } }, contentAlignment = Alignment.Center) {
                    Icon(Icons.back, "Back to the train", tint = p.ink, modifier = Modifier.size(20.dp))
                }
            }
            else if (svc != null) TrainView(svc, onBack = { closeTrain() }, onTab = { t -> scope.launch { parseTree(runCatching { WebCalls.call("trainTab", t) }.getOrNull())?.let { train = it }; if (t == "map") trainMap = true } })
            else PullToRefreshBox(
                isRefreshing = refreshing,
                onRefresh = { scope.launch { refreshing = true; ask("boardAct", "refresh", null); refreshing = false } },
                modifier = Modifier.fillMaxSize(),
            ) {
                val m = model
                LazyColumn(Modifier.fillMaxSize().background(p.bg), contentPadding = PaddingValues(bottom = 24.dp)) {
                    item(key = "top") {
                        BoardTop(
                            name = m?.name?.takeIf { it.isNotEmpty() }, arr = arr, live = m?.live ?: true, whenText = m?.whenText ?: "Live",
                            filter = m?.filter ?: "None", onBack = { Nav.leaveDepartures() }, onSearch = { searching = true },
                            onView = { v -> if ((v == "arr") != arr) act("view", v) }, onWhen = { page = "when" }, onFilter = { page = "filter" },
                        )
                    }
                    item(key = "line") { Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2)) }
                    if (m != null && !m.live && crs != null) item(key = "dateline") {
                        Row(Modifier.fillMaxWidth().padding(16.dp, 10.dp, 16.dp, 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(m.day, style = text(14, 700, 20), color = p.ink, modifier = Modifier.weight(1f))
                            BdBtn("Now") { act("now") }
                            BdBtn("Earlier") { act("earlier") }
                        }
                    }
                    item(key = "gap") { Spacer(Modifier.height(12.dp)) }
                    when {
                        crs == null -> item(key = "none") { Hint("Search for a station to see its departures and arrivals.") }
                        m == null -> item(key = "none") { Hint("Loading the timetable…") }
                        m.empty != null && m.rows.isEmpty() -> item(key = "none") { Hint(m.empty) }
                        else -> {
                            if (m.notices.isNotEmpty()) item(key = "notices") { Notices(m.notices) }
                            items(m.rows, key = { it.key + it.mode }) { r ->
                                BoardCard(r, Modifier.animateItem().padding(12.dp, 0.dp, 12.dp, 10.dp)) { openRow(r) }
                            }
                            item(key = "later") {
                                Box(
                                    Modifier.padding(12.dp, 0.dp).fillMaxWidth().height(44.dp).background(p.card).border(1.dp, p.chipBd)
                                        .clickable { act("later") },
                                    contentAlignment = Alignment.Center,
                                ) { Text(if (arr) "Later arrivals" else "Later departures", style = text(14, 600, 14), color = p.ink) }
                            }
                        }
                    }
                }
            }
        }
        AnimatedVisibility(
            visible = page != null && train == null,
            enter = fadeIn(tween(160)) + slideInHorizontally(tween(260, easing = FastOutSlowInEasing)) { it / 3 },
            exit = fadeOut(tween(140)) + slideOutHorizontally(tween(200)) { it / 3 },
        ) {
            val m = model
            if (page == "filter") FilterPage(onClose = { page = null }, onApply = { f -> page = null; act("filter", f) })
            else WhenPage(m?.live ?: true, m?.at, onClose = { page = null }, onApply = { at, live -> page = null; act("when", org.json.JSONObject().put("at", at ?: org.json.JSONObject.NULL).put("live", live)) })
        }
        if (opening) Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { androidx.compose.material3.CircularProgressIndicator(color = p.accent) }
        AnimatedVisibility(
            visible = searching,
            enter = fadeIn(tween(160)) + slideInVertically(tween(240, easing = FastOutSlowInEasing)) { -it / 12 },
            exit = fadeOut(tween(140)) + slideOutVertically(tween(180)) { -it / 12 },
        ) {
            StationSearch(onPick = { Nav.crs = it; train = null; Nav.openTrain = null; Nav.trainBack.clear(); searching = false; model = null }, onClose = { searching = false })
        }
    }
}

/** Title bar (back, the station), Departures | Arrivals, then Date/Time and Filter: as the site's board. */
@Composable
internal fun BoardTop(
    name: String?, arr: Boolean, live: Boolean, whenText: String, filter: String, onBack: () -> Unit, onSearch: () -> Unit,
    onView: (String) -> Unit, onWhen: () -> Unit, onFilter: () -> Unit,
) {
    val p = P
    Column(Modifier.fillMaxWidth().background(p.card)) {
        Row(Modifier.fillMaxWidth().height(67.dp).padding(start = 16.dp, end = 16.dp, top = 1.dp), verticalAlignment = Alignment.CenterVertically) {
            IconBtn(Icons.back, "Back to home", onBack)
            Spacer(Modifier.width(4.dp))
            Box(Modifier.weight(1f).height(40.dp).clickable(onClick = onSearch).padding(start = 4.dp, end = 8.dp), contentAlignment = Alignment.CenterStart) {
                Text(
                    name ?: "Station, headcode or unit number", style = head(20, 700, 28), color = if (name != null) p.ink else p.sub,
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
        }
        // Tabs: a red line under the chosen one and along the bottom
        Row(Modifier.padding(horizontal = 16.dp).fillMaxWidth()) {
            listOf("dep" to "Departures", "arr" to "Arrivals").forEach { (v, label) ->
                val on = (v == "arr") == arr
                Column(Modifier.weight(1f).clickable { onView(v) }, horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(label, style = text(16, if (on) 800 else 600, 22), color = if (on) p.ink else p.sub, modifier = Modifier.padding(vertical = 12.dp))
                    Box(Modifier.fillMaxWidth().height(3.dp).background(if (on) p.late else Color.Transparent))
                }
            }
        }
        Box(Modifier.padding(horizontal = 16.dp).fillMaxWidth().height(1.dp).background(p.late))
        Column(Modifier.padding(16.dp, 10.dp, 16.dp, 14.dp).fillMaxWidth().background(p.bg)) {
            OptRow(Icons.cal, "Date/Time", if (live) "Live" else whenText, onWhen)
            Box(Modifier.padding(start = 38.dp).fillMaxWidth().height(1.dp).background(p.line2))
            OptRow(Icons.funnel, "Filter", filter, onFilter)
        }
    }
}

@Composable
private fun OptRow(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, value: String, onClick: () -> Unit) {
    val p = P
    Row(
        Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(onClick = onClick).padding(start = 12.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(icon, null, tint = p.sub2, modifier = Modifier.size(16.dp))
        Text(label, style = text(14, 600, 20), color = p.ink)
        Text(value, style = text(14, 500, 20), color = p.sub2, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.End, modifier = Modifier.weight(1f))
        Icon(Icons.chev, null, tint = p.ink, modifier = Modifier.size(16.dp))
    }
}

@Composable
fun BdBtn(label: String, on: Boolean = false, onClick: () -> Unit) {
    val p = P
    Box(
        Modifier.height(36.dp).background(if (on) p.ink else p.card).border(1.dp, if (on) p.ink else p.chipBd).clickable(onClick = onClick).padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center,
    ) { Text(label, style = text(13, 600, 13), color = if (on) p.card else p.ink) }
}

/** "N notices for this station", opened to read them. */
@Composable
internal fun Notices(list: List<BoardNotice>) {
    val p = P
    var open by rememberSaveable { mutableStateOf(false) }
    val turn by androidx.compose.animation.core.animateFloatAsState(if (open) 180f else 0f, tween(200), label = "chev")
    Column(Modifier.padding(12.dp, 0.dp, 12.dp, 10.dp).fillMaxWidth().background(p.amber)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable { open = !open }.padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(Icons.warnI, null, tint = p.amberInk, modifier = Modifier.size(16.dp))
            Text("${list.size} ${if (list.size == 1) "notice" else "notices"} for this station", style = text(13, 600, 18), color = p.amberInk, modifier = Modifier.weight(1f))
            Icon(Icons.chevDown, null, tint = p.amberInk, modifier = Modifier.size(16.dp).graphicsLayer { rotationZ = turn })
        }
        AnimatedVisibility(open, enter = expandVertically(tween(240)) + fadeIn(tween(200)), exit = shrinkVertically(tween(200)) + fadeOut(tween(140))) { Column { list.forEach { n ->
            Box(Modifier.fillMaxWidth().height(1.dp).background(Color.Black.copy(alpha = .08f)))
            Text(
                buildAnnotatedString {
                    val b = n.bold
                    if (b != null && n.text.startsWith(b)) { withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(b) }; append(n.text.removePrefix(b)) }
                    else append(n.text)
                },
                style = text(13, 400, 18), color = p.msgInk, modifier = Modifier.padding(14.dp, 8.dp, 14.dp, 10.dp),
            )
        } } }
    }
}

/** One train on the board, drawn as the site's card. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BoardCard(r: BoardRow, modifier: Modifier, onClick: () -> Unit) {
    val p = P
    // The (i): the drawing of where the train divides or gains carriages; pressed again, it goes
    var open by rememberSaveable(r.key) { mutableStateOf(false) }
    var cards by remember(r.key) { mutableStateOf<WEl?>(null) }
    LaunchedEffect(open) { if (open && cards == null) cards = parseTree(runCatching { WebCalls.call("splitCards", r.key, timeoutMs = 25_000) }.getOrNull())?.takeIf { it.els.isNotEmpty() } }
    Column(modifier.fillMaxWidth().background(p.card).clickable(onClick = onClick)) {
        // Passing, freight and not-in-service trains: everything greyed out, as on the site
        val grey = remember { androidx.compose.ui.graphics.Paint().apply { colorFilter = androidx.compose.ui.graphics.ColorFilter.colorMatrix(androidx.compose.ui.graphics.ColorMatrix().apply { setToSaturation(0f) }); alpha = .55f } }
        Row(Modifier.fillMaxWidth().graphicsLayer { alpha = if (r.past) .6f else 1f }.let { m -> if (r.other) m.drawWithContent { drawIntoCanvas { c -> c.saveLayer(androidx.compose.ui.geometry.Rect(androidx.compose.ui.geometry.Offset.Zero, size), grey); drawContent(); c.restore() } } else m }.padding(14.dp, 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.width(timeWidth(timeText(16, 700, 21), 48.dp))) {
                Text(
                    r.time, maxLines = 1, softWrap = false, style = timeText(16, 700, 21).copy(textDecoration = if (r.struck) TextDecoration.LineThrough else null),
                    color = if (r.struck) p.sub else p.ink,
                )
                r.liveText?.let { t ->
                    val word = !t.any { it.isDigit() }
                    Text(t, style = timeText(if (word) 12 else 16, 700, 21), maxLines = 1, softWrap = false, overflow = TextOverflow.Visible, color = when (r.liveCls) { "ok" -> p.ok; "warn", "late", "bad" -> p.late; else -> p.ink })
                }
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(when (r.icon) { "bus" -> Icons.bus; "ferry" -> Icons.ferry; else -> Icons.train }, null, tint = p.sub2, modifier = Modifier.size(16.dp))
                    Text(r.op, style = text(12, 600, 16), color = p.sub2, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    listOfNotNull(r.tag, r.tag2).forEach { Text(it, style = text(12, 600, 18), color = p.sub, modifier = Modifier.background(p.highest).padding(horizontal = 8.dp, vertical = 1.dp)) }
                }
                val destStyle = text(18, 700, 23)
                val strike = r.x && !r.ends
                if (r.destCut != null) Column {
                    Text(r.dest.joinToString(" and "), style = destStyle.copy(textDecoration = TextDecoration.LineThrough), color = p.sub)
                    Text(r.destCut, style = text(18, 600, 23), color = p.late)
                } else Row(verticalAlignment = Alignment.Top) {
                    // On one line where both fit
                    FlowRow(Modifier.weight(1f, fill = false), horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        r.dest.forEachIndexed { i, d ->
                            Text(
                                if (i > 0) "and $d" else d, style = destStyle.copy(textDecoration = if (strike) TextDecoration.LineThrough else null),
                                color = if (r.x) p.sub2 else p.ink,
                            )
                        }
                    }
                    if (r.split != null) Box(Modifier.size(32.dp, 23.dp).clickable { open = !open }, contentAlignment = Alignment.Center) {
                        Icon(Icons.info, if (open) "Hide where the train changes" else "Show where the train changes", tint = p.ink, modifier = Modifier.size(20.dp))
                    }
                }
                if (r.toDest != null) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("to", style = text(15, 500, 20), color = p.sub)
                    if (r.toCut != null) Column {
                        Text(r.toDest, style = text(15, 500, 20).copy(textDecoration = TextDecoration.LineThrough), color = p.sub)
                        Text(r.toCut, style = text(15, 600, 20), color = p.late)
                    } else Text(r.toDest, style = text(15, 500, 20), color = p.sub)
                }
                if (r.busy > 0) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Busy(r.busy)
                    Text(r.busyWord, style = text(12, 400, 16), color = p.sub2)
                }
                if (r.endsHere) Text("Terminates here", style = text(12, 400, 16), color = p.sub)
            }
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(3.dp)) {
                if (r.plat.isNotEmpty()) {
                    val dim = r.past || r.x
                    Text(
                        "Pl. ${r.plat}", style = text(13, 700, 18),
                        color = when { r.platChanged && !dim -> Color.White; dim -> p.sub2; else -> p.platInk },
                        modifier = Modifier.background(when { r.platChanged && !dim -> p.late; dim -> p.platPast; else -> p.plat }).padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                }
                if (r.coaches > 0) Row(
                    Modifier.graphicsLayer { alpha = if (r.past || r.x) .6f else 1f }.padding(top = 0.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Text("${r.coaches}", style = text(13, 700, 16), color = p.sub)
                    Icon(Icons.car, "${r.coaches} coaches", tint = p.sub, modifier = Modifier.size(16.dp))
                }
            }
        }
        AnimatedVisibility(open && r.split != null, enter = expandVertically(tween(240)) + fadeIn(tween(200)), exit = shrinkVertically(tween(200)) + fadeOut(tween(140))) {
            // The words until the drawing is there, or where nothing says which part goes where
            Column(Modifier.animateContentSize(tween(240))) {
                cards?.let { SplitPanel(it, Modifier.padding(14.dp, 0.dp, 14.dp, 14.dp)) }
                    ?: Text(r.split.orEmpty(), style = text(14, 500, 20), color = p.ink, modifier = Modifier.fillMaxWidth().padding(14.dp, 0.dp, 14.dp, 14.dp))
            }
        }
        r.bands.forEachIndexed { i, b ->
            val nextNote = r.bands.getOrNull(i + 1)?.kind == "note"
            if (b.kind == "note") {
                val bg = if (b.warn) p.amber else p.errBg
                val ink = if (b.warn) p.amberInk else p.errInk
                Row(
                    Modifier.padding(start = 12.dp, end = 12.dp, bottom = if (nextNote && b.kind == "note") 6.dp else 12.dp).fillMaxWidth().background(bg).padding(14.dp, 12.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(Modifier.size(22.dp).background(if (b.warn) p.amberInk else p.errNi, CircleShape), contentAlignment = Alignment.Center) {
                        Text("!", style = text(14, 800, 14), color = if (b.warn) p.amber else p.errNiInk)
                    }
                    Text(b.text, style = text(16, 700, 21), color = ink)
                }
            } else {
                var more by rememberSaveable(r.key + b.text) { mutableStateOf(false) }
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 40.dp).background(p.bandBg).padding(start = 14.dp, end = 4.dp, top = 2.dp, bottom = 2.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(Icons.warnI, null, tint = p.bandInk, modifier = Modifier.size(14.dp))
                    Row(Modifier.weight(1f).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(b.text, style = text(12, 600, 16), color = p.bandInk, modifier = Modifier.weight(1f, fill = false))
                        if (b.beta) Text("Beta", style = text(11, 600, 16), color = p.bandInk.copy(alpha = .8f), modifier = Modifier.padding(start = 6.dp).border(1.dp, p.bandInk.copy(alpha = .8f)).padding(horizontal = 6.dp))
                    }
                    if (b.more != null) Box(Modifier.size(40.dp).clickable { more = !more }, contentAlignment = Alignment.Center) {
                        Icon(Icons.info, "More about this", tint = p.bandInk, modifier = Modifier.size(20.dp))
                    }
                }
                AnimatedVisibility(more && b.more != null, enter = expandVertically(tween(240)) + fadeIn(tween(200)), exit = shrinkVertically(tween(200)) + fadeOut(tween(140))) { Text(b.more.orEmpty(), style = text(12, 400, 17), color = p.bandInk, modifier = Modifier.fillMaxWidth().background(p.whyBg).padding(14.dp, 10.dp, 14.dp, 12.dp)) }
            }
        }
    }
}

/** How busy: three people, coloured by level (the site's .occ). */
@Composable
fun Busy(level: Int) {
    val p = P
    val on = when (level) { 1 -> p.ink; 2 -> p.warn; else -> p.late }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(39.dp).height(17.dp)) {
            (1..3).forEach { i ->
                Icon(Icons.person, null, tint = if (i <= level) on else p.outline, modifier = Modifier.offset(x = (12 * (i - 1)).dp).width(15.dp).height(17.dp))
            }
        }
        if (level == 4) Box(Modifier.padding(start = 4.dp).size(14.dp).background(p.late, CircleShape), contentAlignment = Alignment.Center) {
            Text("!", style = text(10, 800, 10), color = Color.White)
        }
    }
}

@Composable
fun Hint(t: String) {
    Text(t, style = text(15), color = P.sub, modifier = Modifier.fillMaxWidth().padding(24.dp))
}

@Composable
fun IconBtn(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, onClick: () -> Unit) {
    Box(Modifier.size(44.dp).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = label, tint = P.ink, modifier = Modifier.size(24.dp))
    }
}

@Composable
fun Plat(plat: String?, dim: Boolean = false) {
    val p = P
    Box(
        Modifier.heightIn(min = 28.dp).border(1.5.dp, if (plat != null) p.ink.copy(alpha = if (dim) .35f else 1f) else p.line).padding(horizontal = 8.dp, vertical = 3.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(if (plat != null) "Pl. $plat" else "Pl. –", style = text(14, 700), color = if (plat != null && !dim) p.ink else p.sub)
    }
}

/** Find a station by name or code; the ones you looked at come first. */
@Composable
fun StationSearch(onPick: (String) -> Unit, onClose: () -> Unit, placeholder: String = "Station name") {
    val p = P
    val ctx = LocalContext.current
    val focus = remember { FocusRequester() }
    val fm = LocalFocusManager.current
    var q by rememberSaveable { mutableStateOf("") }
    var all by remember { mutableStateOf<List<Station>>(emptyList()) }
    LaunchedEffect(Unit) { all = Api.stations(ctx); runCatching { focus.requestFocus() } }
    val recent = remember(all) { Recents.get(ctx).mapNotNull { c -> all.firstOrNull { it.crs == c } } }
    val hits = remember(q, all) {
        val t = q.trim().lowercase()
        if (t.isEmpty()) recent
        else all.filter { it.crs.equals(t, true) || it.name.lowercase().startsWith(t) } +
            all.filter { !it.name.lowercase().startsWith(t) && it.name.lowercase().contains(t) && !it.crs.equals(t, true) }
    }.take(40)
    Column(Modifier.fillMaxSize().background(p.bg)) {
        Row(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 12.dp, 16.dp, 10.dp), verticalAlignment = Alignment.CenterVertically) {
            IconBtn(Icons.back, "Close", onClose)
            Spacer(Modifier.width(4.dp))
            BasicTextField(
                value = q, onValueChange = { q = it }, singleLine = true, textStyle = text(20, 600).copy(color = p.ink),
                cursorBrush = SolidColor(p.accent),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { hits.firstOrNull()?.let { fm.clearFocus(); onPick(it.crs) } }),
                modifier = Modifier.weight(1f).focusRequester(focus),
                decorationBox = { inner ->
                    Box(Modifier.height(44.dp), contentAlignment = Alignment.CenterStart) {
                        if (q.isEmpty()) Text(placeholder, style = text(20, 500), color = p.sub)
                        inner()
                    }
                },
            )
            AnimatedVisibility(q.isNotEmpty()) { IconBtn(Icons.close, "Clear") { q = "" } }
        }
        if (q.isBlank() && hits.isNotEmpty()) Text("Recent", style = text(13, 700), color = p.sub, modifier = Modifier.padding(16.dp, 14.dp, 16.dp, 6.dp))
        LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Top) {
            items(hits, key = { it.crs }) { s ->
                Row(
                    Modifier.animateItem().fillMaxWidth().background(p.card).clickable { fm.clearFocus(); onPick(s.crs) }.padding(16.dp, 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.departures, null, tint = p.sub, modifier = Modifier.size(20.dp))
                    Text(s.name, style = text(16, 600), color = p.ink, modifier = Modifier.weight(1f).padding(start = 12.dp))
                    Text(s.crs, style = text(13, 700), color = p.sub)
                }
                Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
            }
        }
    }
}
