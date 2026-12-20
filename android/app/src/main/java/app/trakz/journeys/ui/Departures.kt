package app.trakz.journeys.ui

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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Departures() {
    val p = P
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    if (Nav.crs == null) Nav.crs = Recents.get(ctx).firstOrNull()
    val crs = Nav.crs
    val arr = Nav.arr
    var searching by rememberSaveable { mutableStateOf(crs == null) }
    var board by remember(crs, arr) { mutableStateOf<Board?>(null) }
    var failed by remember(crs, arr) { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    var loadedAt by remember(crs, arr) { mutableLongStateOf(0L) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var openId by rememberSaveable(crs, arr) { mutableStateOf<String?>(null) }
    var names by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    LaunchedEffect(Unit) { names = Api.stations(ctx).associate { it.crs to it.name } }

    suspend fun load() {
        val c = crs ?: return
        runCatching { Api.board(c, arr) }
            .onSuccess { board = it; failed = null; loadedAt = System.currentTimeMillis() }
            .onFailure { if (board == null) failed = "Live ${if (arr) "arrivals" else "departures"} couldn't be loaded. Pull down to try again." }
    }
    // Live: refreshed every 30 seconds while it's on screen
    LaunchedEffect(crs, arr) { if (crs != null) { Recents.add(ctx, crs); while (true) { load(); delay(30_000) } } }
    LaunchedEffect(Unit) { while (true) { delay(15_000); now = System.currentTimeMillis() } }

    // Opened for one train (from the live map or a journey): its page, once the board has it
    LaunchedEffect(board) {
        val want = Nav.wantStd ?: return@LaunchedEffect
        board?.services?.firstOrNull { it.std == want }?.let { openId = it.id; Nav.wantStd = null }
    }
    androidx.activity.compose.BackHandler(enabled = searching && crs != null) { searching = false }
    val open = board?.services?.firstOrNull { it.id == openId }
    Box(Modifier.fillMaxSize().background(p.bg)) {
        AnimatedContent(
            targetState = open,
            contentKey = { it?.id },
            transitionSpec = {
                val tw = tween<androidx.compose.ui.unit.IntOffset>(320, easing = FastOutSlowInEasing)
                if (targetState != null) (slideInHorizontally(tw) { it } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tw) { -it / 4 } + fadeOut(tween(200)))
                else (slideInHorizontally(tw) { -it / 4 } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tw) { it } + fadeOut(tween(200)))
            },
            label = "train",
        ) { svc ->
            if (svc != null) TrainPage(svc, names[crs] ?: crs ?: "", loadedAt, now, arr, onBack = { openId = null })
            else Column(Modifier.fillMaxSize()) {
                Header(names[crs] ?: crs, onBack = { Nav.leaveDepartures() }, onSearch = { searching = true })
                if (crs != null) ModeSwitch(arr) { if (it) Nav.webArrivals(crs) else Nav.arr = false }
                PullToRefreshBox(
                    isRefreshing = refreshing,
                    onRefresh = { scope.launch { refreshing = true; load(); refreshing = false } },
                    modifier = Modifier.fillMaxSize(),
                ) {
                    val b = board
                    when {
                        crs == null -> Hint("Choose a station to see its departures.")
                        failed != null -> Hint(failed!!)
                        b == null -> Hint(if (arr) "Loading arrivals…" else "Loading departures…")
                        else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
                            item(key = "updated") {
                                Text(ago(loadedAt, now), style = text(13), color = p.sub, modifier = Modifier.padding(16.dp, 10.dp, 16.dp, 6.dp))
                            }
                            if (b.messages.isNotEmpty()) item(key = "msgs") { Messages(b.messages) }
                            if (b.services.isEmpty()) item(key = "none") { Hint(if (arr) "No arrivals in the next two hours." else "No departures in the next two hours.") }
                            items(b.services, key = { it.id }) { s ->
                                Row_(s, arr, Modifier.animateItem()) { openId = s.id }
                            }
                        }
                    }
                }
            }
        }
        AnimatedVisibility(
            visible = searching,
            enter = fadeIn(tween(160)) + slideInVertically(tween(240, easing = FastOutSlowInEasing)) { -it / 12 },
            exit = fadeOut(tween(140)) + slideOutVertically(tween(180)) { -it / 12 },
        ) {
            StationSearch(onPick = { Nav.crs = it; openId = null; searching = false }, onClose = { searching = false })
        }
    }
}

@Composable
fun Hint(t: String) {
    Text(t, style = text(15), color = P.sub, modifier = Modifier.fillMaxWidth().padding(24.dp))
}

/** The top bar: back, then the station (tap to change it), in the same place as every page's title. */
@Composable
private fun Header(name: String?, onBack: () -> Unit, onSearch: () -> Unit) {
    val p = P
    Row(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 12.dp, 16.dp, 10.dp), verticalAlignment = Alignment.CenterVertically) {
        IconBtn(Icons.back, "Back", onBack)
        Spacer(Modifier.width(4.dp))
        Row(
            Modifier.weight(1f).height(44.dp).clickable(onClick = onSearch).padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                name ?: "Station name", style = text(20, if (name != null) 700 else 500), color = if (name != null) p.ink else p.sub,
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
            )
            Icon(Icons.search, contentDescription = "Change station", tint = p.sub, modifier = Modifier.size(22.dp))
        }
    }
}

@Composable
fun IconBtn(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, onClick: () -> Unit) {
    Box(Modifier.size(44.dp).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = label, tint = P.ink, modifier = Modifier.size(24.dp))
    }
}

/** Departures | Arrivals, with a sliding pill. */
@Composable
private fun ModeSwitch(arr: Boolean, onPick: (Boolean) -> Unit) {
    val p = P
    val at by androidx.compose.animation.core.animateFloatAsState(if (arr) 1f else 0f, tween(220, easing = FastOutSlowInEasing), label = "mode")
    Row(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 0.dp, 16.dp, 12.dp)) {
        androidx.compose.foundation.layout.BoxWithConstraints(Modifier.fillMaxWidth().height(40.dp).background(p.chip)) {
            val half = maxWidth / 2
            Box(Modifier.offset(x = half * at).width(half).fillMaxHeight().padding(3.dp).background(p.card))
            Row(Modifier.fillMaxSize()) {
                listOf(false to "Departures", true to "Arrivals").forEach { (a, label) ->
                    Box(Modifier.weight(1f).fillMaxHeight().clickable { if (a != arr) onPick(a) }, contentAlignment = Alignment.Center) {
                        Text(label, style = text(14, if (a == arr) 700 else 600), color = if (a == arr) p.ink else p.sub)
                    }
                }
            }
        }
    }
}

@Composable
private fun Messages(list: List<String>) {
    val p = P
    var all by remember { mutableStateOf(false) }
    Column(
        Modifier.padding(16.dp, 4.dp, 16.dp, 10.dp).fillMaxWidth().background(if (p.dark) Color(0xFF3D2E12) else Color(0xFFFCEFD2))
            .clickable { all = !all }.animateContentSize(tween(220)).padding(12.dp),
    ) {
        val ink = if (p.dark) Color(0xFFF5D9A0) else Color(0xFF5A3B00)
        (if (all) list else list.take(1)).forEach { Text(it, style = text(14), color = ink, modifier = Modifier.padding(bottom = 4.dp)) }
        if (list.size > 1) Text(if (all) "Show less" else "${list.size - 1} more", style = text(13, 700), color = ink)
    }
}

/** One departure: time and how it's running, where it's going and who runs it, then platform and coaches. */
@Composable
private fun Row_(s: Service, arr: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val p = P
    val (state, colour) = running(s)
    Column(modifier.fillMaxWidth().background(p.card).clickable(onClick = onClick)) {
        Row(Modifier.padding(16.dp, 12.dp), verticalAlignment = Alignment.Top) {
            Column(Modifier.width(66.dp)) {
                Text(s.std ?: "", style = text(17, 700), color = if (s.cancelled) p.sub else p.ink)
                Text(state, style = text(13, 600), color = colour, maxLines = 1)
            }
            Column(Modifier.weight(1f).padding(end = 8.dp)) {
                Text(if (arr) "From ${s.origin}" else s.dest, style = text(17, 700, 22), color = p.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(operatorName(s.op), style = text(13), color = p.sub, modifier = Modifier.padding(top = 2.dp))
                s.reason?.let {
                    Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.Top) {
                        Icon(Icons.alert, null, tint = if (s.cancelled) p.late else p.warn, modifier = Modifier.size(16.dp).padding(top = 1.dp))
                        Text(it, style = text(13, 500, 18), color = if (s.cancelled) p.late else p.warn, modifier = Modifier.padding(start = 6.dp))
                    }
                }
            }
            Column(horizontalAlignment = Alignment.End) {
                Plat(s.plat, s.cancelled)
                s.coaches?.takeIf { it > 0 }?.let { n ->
                    Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("$n", style = text(13, 700), color = p.sub)
                        Icon(Icons.coach, "$n coaches", tint = p.sub, modifier = Modifier.padding(start = 3.dp).size(16.dp))
                    }
                }
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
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
