package app.trakz.journeys.ui

import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** A train from the board: its stops and its coaches, with Back (and the back gesture) to the board. */
@Composable
fun TrainPage(s: Service, here: String, loadedAt: Long, now: Long, arr: Boolean, onBack: () -> Unit) {
    val p = P
    // The back gesture shrinks the page as you swipe, then lets go of it (Android's predictive back)
    var drag by remember { mutableFloatStateOf(0f) }
    PredictiveBackHandler { progress ->
        try { progress.collect { drag = it.progress }; onBack() } catch (e: CancellationException) { drag = 0f }
    }
    val scale by animateFloatAsState(1f - drag * .08f, label = "s")
    val pager = rememberPagerState { 2 }
    val scope = rememberCoroutineScope()
    Column(
        Modifier.fillMaxSize().graphicsLayer { scaleX = scale; scaleY = scale; translationX = drag * 40f }.background(p.bg),
    ) {
        Row(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 12.dp, 16.dp, 12.dp), verticalAlignment = Alignment.Top) {
            IconBtn(Icons.back, "Back to departures", onBack)
            Spacer(Modifier.width(4.dp))
            Column(Modifier.weight(1f).padding(top = 1.dp)) {
                Text(operatorName(s.op), style = text(14, 600), color = p.sub)
                Text(if (arr) "${s.std ?: ""} from ${s.origin}" else "${s.std ?: ""} to ${s.dest}", style = text(22, 800, 28), color = p.ink)
                Text(listOfNotNull(s.coaches?.takeIf { it > 0 }?.let { "$it coaches" }, ago(loadedAt, now)).joinToString(" · "),
                    style = text(14), color = p.sub, modifier = Modifier.padding(top = 2.dp))
            }
        }
        // Stops | Coach sequence: tap or swipe between them; the line under the tab follows your finger
        BoxWithConstraints(Modifier.fillMaxWidth().background(p.card)) {
            val w = maxWidth / 2
            Row(Modifier.fillMaxWidth()) {
                listOf("Stops", "Coach sequence").forEachIndexed { i, t ->
                    val on = pager.currentPage == i
                    Box(Modifier.weight(1f).height(48.dp).clickable { scope.launch { pager.animateScrollToPage(i) } }, contentAlignment = Alignment.Center) {
                        Text(t, style = text(16, if (on) 800 else 600), color = if (on) p.ink else p.sub)
                    }
                }
            }
            val x = w * (pager.currentPage + pager.currentPageOffsetFraction)
            Box(Modifier.align(Alignment.BottomStart).fillMaxWidth().height(1.dp).background(p.line))
            Box(Modifier.align(Alignment.BottomStart).offset(x = x).width(w).height(3.dp).background(p.accent))
        }
        HorizontalPager(pager, Modifier.fillMaxSize()) { page ->
            if (page == 0) Stops(s, here) else Coaches(s)
        }
    }
}

private enum class Kind { DONE, HERE, NEXT }

@Composable
private fun Stops(s: Service, here: String) {
    val p = P
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 32.dp)) {
        if (s.reason != null || s.alerts.isNotEmpty()) item {
            Column(Modifier.padding(16.dp, 12.dp, 16.dp, 0.dp).fillMaxWidth().background(p.card).padding(14.dp)) {
                s.reason?.let { Text(it, style = text(14, 600, 20), color = if (s.cancelled) p.late else p.warn) }
                s.alerts.forEach { Text(it, style = text(14, 500, 20), color = p.ink, modifier = Modifier.padding(top = 4.dp)) }
            }
        }
        item { Spacer(Modifier.height(8.dp)) }
        val rows = s.earlier.map { it to Kind.DONE } +
            listOf(Call(null, here, s.std, s.etd, s.atd, s.cancelled, s.coaches) to Kind.HERE) +
            s.later.map { it to Kind.NEXT }
        itemsIndexed(rows) { i, (c, k) ->
            StopRow(c, k, first = i == 0, last = i == rows.lastIndex, plat = if (k == Kind.HERE) s.plat else null,
                passed = k == Kind.DONE && (c.at != null || i < s.earlier.size))
        }
    }
}

@Composable
private fun StopRow(c: Call, k: Kind, first: Boolean, last: Boolean, plat: String?, passed: Boolean) {
    val p = P
    val dim = k == Kind.DONE
    val exp = c.at ?: c.et
    val late = c.cancelled || exp.equals("Cancelled", true) || exp.equals("Delayed", true) || minsLate(c.st, exp) >= 2
    Row(
        Modifier.fillMaxWidth().height(IntrinsicSize.Min).background(if (k == Kind.HERE) p.accentBg else Color.Transparent).padding(horizontal = 16.dp),
    ) {
        Column(Modifier.width(62.dp).padding(vertical = 12.dp)) {
            Text(c.st ?: "", style = text(16, 700), color = if (dim) p.sub else p.ink)
            val note = when {
                c.cancelled || exp.equals("Cancelled", true) -> "Cancelled"
                exp == null -> ""
                exp.equals("On time", true) -> if (c.at != null) "On time" else "On time"
                Regex("^\\d{2}:\\d{2}$").matches(exp) -> exp
                else -> exp
            }
            if (note.isNotEmpty()) Text(note, style = text(13, 600), color = when { late -> if (minsLate(c.st, exp) >= 10 || c.cancelled) p.late else p.warn; else -> p.ok })
        }
        // The line through the stops: filled dots where the train has been
        val line = if (dim) p.sub else p.accent
        Canvas(Modifier.width(28.dp).fillMaxHeight()) {
            val cx = size.width / 2; val cy = 24.dp.toPx()
            if (!first) drawLine(if (dim || k == Kind.HERE) p.sub else line, Offset(cx, 0f), Offset(cx, cy), 3.dp.toPx())
            if (!last) drawLine(if (dim) p.sub else line, Offset(cx, cy), Offset(cx, size.height), 3.dp.toPx())
            val r = (if (k == Kind.HERE) 7 else 5).dp.toPx()
            drawCircle(p.bg, r, Offset(cx, cy))
            if (passed || k == Kind.HERE) drawCircle(if (k == Kind.HERE) p.accent else p.sub, r, Offset(cx, cy))
            else drawCircle(line, r, Offset(cx, cy), style = Stroke(2.5.dp.toPx()))
        }
        Column(Modifier.weight(1f).padding(start = 8.dp, top = 12.dp, bottom = 12.dp)) {
            Text(c.name, style = text(16, if (k == Kind.HERE) 800 else 600), color = if (dim) p.sub else p.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (c.coaches != null && k != Kind.HERE && c.coaches > 0) Text("${c.coaches} coaches", style = text(12), color = p.sub)
        }
        if (plat != null) Box(Modifier.padding(top = 10.dp)) { Plat(plat) }
    }
}

/** The coaches as the operator publishes them: class, how full each one is, and toilets. */
@Composable
private fun Coaches(s: Service) {
    val p = P
    Column(Modifier.fillMaxSize().padding(top = 16.dp)) {
        val list = s.formation
        val n = s.coaches ?: 0
        if (list.isEmpty() && n <= 0) {
            Text("The coaches for this train aren't published yet.", style = text(15), color = p.sub, modifier = Modifier.padding(16.dp))
            return@Column
        }
        LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            val cars = if (list.isNotEmpty()) list else List(n) { Coach(null, "S", null, null, null) }
            itemsIndexed(cars) { i, c -> CoachBox(c, i) }
        }
        Column(Modifier.padding(16.dp)) {
            Text(if (list.isNotEmpty()) "${list.size} coaches, in the order the operator lists them." else "$n coaches. The layout of each coach isn't published for this train.",
                style = text(14), color = p.sub)
            s.avgLoading?.let { Text("About $it% full on average (operator's figure).", style = text(14, 600), color = p.ink, modifier = Modifier.padding(top = 8.dp)) }
            if (list.any { it.loading != null }) Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                Legend(p.ok, "Quiet"); Legend(p.warn, "Busy"); Legend(p.late, "Very busy")
            }
        }
    }
}

@Composable
private fun Legend(c: Color, t: String) = Row(verticalAlignment = Alignment.CenterVertically) {
    Box(Modifier.size(10.dp).background(c)); Text(t, style = text(13), color = P.sub, modifier = Modifier.padding(start = 6.dp))
}

@Composable
private fun CoachBox(c: Coach, i: Int) {
    val p = P
    val full = c.loading?.coerceIn(0, 100)
    val bar by animateDpAsState(((full ?: 0) * 0.5f).dp, tween(500 + i * 40, easing = FastOutSlowInEasing), label = "load")
    val col = when { full == null -> p.line; full < 40 -> p.ok; full < 75 -> p.warn; else -> p.late }
    Column(Modifier.width(76.dp).border(1.5.dp, if (c.cls == "F") p.accent else p.line).background(p.card).padding(8.dp)) {
        Text(c.number ?: "${i + 1}", style = text(18, 800), color = p.ink)
        Text(when (c.cls) { "F" -> "First"; "M" -> "First & Std"; else -> "Standard" }, style = text(12, 600), color = if (c.cls == "F") p.accent else p.sub, maxLines = 1)
        Box(Modifier.padding(top = 8.dp).width(50.dp).height(6.dp).background(p.chip)) { Box(Modifier.width(bar).fillMaxHeight().background(col)) }
        Row(Modifier.padding(top = 8.dp).height(18.dp), verticalAlignment = Alignment.CenterVertically) {
            if (c.toilet != null && !c.toilet.equals("None", true)) {
                val out = c.toiletStatus.equals("NotInService", true)
                Icon(Icons.toilet, if (out) "Toilet out of use" else "Toilet", tint = if (out) p.late else p.sub, modifier = Modifier.size(16.dp))
                if (c.toilet.equals("Accessible", true)) Text("♿", style = text(12), color = p.sub, modifier = Modifier.padding(start = 3.dp))
                if (out) Text("Out of use", style = text(11, 700), color = p.late, modifier = Modifier.padding(start = 3.dp))
            }
        }
    }
}
