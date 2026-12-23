package app.trakz.journeys.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.dp

/** Where a link on the site's page goes, in the app. */
fun openHref(h: String?) {
    val href = h ?: return
    when {
        href.startsWith("#map/") -> {
            val p = href.removePrefix("#map/").split('/')
            if (p.size >= 2) Nav.mapFocus = "${p[0]}@${p[1]}"
            Nav.go(Tab.MAP)
        }
        href.startsWith("#board/") -> {
            val parts = href.removePrefix("#board/").split('/')
            val c = parts[0]
            // "#board/CRS/dep/KEY": that train's own page (a train's other section)
            val key = if (parts.size >= 3) runCatching { java.net.URLDecoder.decode(parts[2], "UTF-8") }.getOrNull() else null
            if (key != null) {
                Nav.openTrain?.let { Nav.trainBack += Nav.TrainBack(Nav.crs, it, null) }
                Nav.showTrain(c, key)
            }
            else if (c.length == 3) { Nav.crs = c.uppercase(); Nav.arr = false; BoardCache.model = null; Nav.go(Tab.DEPARTURES) }
        }
    }
}

/** Inline text of the site's page: bold where the page is bold, links in the accent colour. */
@Composable
private fun inline(e: WEl, base: SpanStyle = SpanStyle(), bold: Color = Color.Unspecified): AnnotatedString {
    val p = P
    return buildAnnotatedString {
        fun walk(n: WNode, st: SpanStyle) {
            when (n) {
                is WText -> withStyle(st) { append(n.text) }
                is WEl -> {
                    if (n.has("bd-beta")) { withStyle(st.merge(SpanStyle(fontWeight = FontWeight(600)))) { append(" Beta") }; return }
                    // Ends short: the timetabled destination struck through in grey, where it ends now under it in red (as the board)
                    if (n.has("dest-new")) { withStyle(st.merge(SpanStyle(color = p.late, fontWeight = FontWeight(600)))) { append("\n" + n.text.trim()) }; return }
                    if (n.has("bd-i")) return // the site's (i) button beside a name: not part of the text
                    val s2 = when {
                        n.tag == "b" || n.tag == "strong" -> st.merge(SpanStyle(fontWeight = FontWeight.Bold, color = bold))
                        n.tag == "a" -> st.merge(SpanStyle(color = p.accent))
                        n.has("dest-cut") -> st.merge(SpanStyle(color = p.sub))
                        n.tag == "s" -> st.merge(SpanStyle(textDecoration = TextDecoration.LineThrough))
                        n.has("late") || n.has("bad") -> st.merge(SpanStyle(color = p.late))
                        n.has("ok") -> st.merge(SpanStyle(color = p.ok))
                        n.has("warn") -> st.merge(SpanStyle(color = p.warn))
                        else -> st
                    }
                    n.kids.forEach { walk(it, s2) }
                }
                else -> {}
            }
        }
        e.kids.forEach { walk(it, base) }
    }
}

@Composable
fun WIcon(s: WSvg?, tint: Color, size: Dp, filled: Boolean = false, modifier: Modifier = Modifier) {
    if (s == null || s.paths.isEmpty()) { Spacer(modifier.size(size)); return }
    Icon(s.vector(filled), null, tint = tint, modifier = modifier.size(size))
}

/** The train page: the site's own page (Stops, Coach sequence), drawn natively. */
@Composable
fun TrainView(tree: WEl, onBack: () -> Unit, onTab: (String) -> Unit) {
    val p = P
    val head = tree.byClass("jd-head")
    val scroll = rememberScrollState()
    Column(Modifier.fillMaxSize().background(p.bg)) {
        // Header: operator, "1T36 15:19 to Kings Lynn", coaches and when updated, map button
        Row(Modifier.fillMaxWidth().background(p.card).padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            IconBtn(Icons.back, "Back", onBack)
            Column(Modifier.weight(1f).padding(start = 4.dp, end = 4.dp)) {
                head?.byClass("jd-date")?.let { Text(it.text, style = text(13, 600, 18), color = p.sub) }
                head?.first { it.tag == "h2" }?.let { h ->
                    // The (i), after the last word: shows and hides the drawing of where the train divides or gains carriages
                    val info = h.first { it.has("bd-i") } != null
                    val open = tree.byClass("db-splitpanel") != null
                    Text(
                        if (info) buildAnnotatedString { append(inline(h)); appendInlineContent("i", " ") } else inline(h),
                        style = head(20, 700, 25), color = p.ink,
                        inlineContent = if (!info) emptyMap() else mapOf("i" to InlineTextContent(Placeholder(32.sp, 25.sp, PlaceholderVerticalAlign.Center)) {
                            Box(Modifier.fillMaxSize().clickable { onTab("split") }, contentAlignment = Alignment.Center) {
                                Icon(Icons.info, if (open) "Hide where the train changes" else "Show where the train changes", tint = p.ink, modifier = Modifier.size(20.dp))
                            }
                        }),
                    )
                }
                head?.byClass("jd-sum")?.let { Text(it.text, style = text(14, 600, 20), color = p.sub2) }
            }
            val mapLink = tree.first { it.tag == "a" && it.href?.startsWith("#map/") == true }?.href
            if (mapLink != null || tree.first { it.has("jd-map") } != null) Box(Modifier.size(44.dp).background(p.card).border(1.dp, p.chipBd).clickable { onTab("map") }, contentAlignment = Alignment.Center) {
                Icon(Icons.map, "Show on map", tint = p.ink, modifier = Modifier.size(20.dp))
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2))
        // Stops | Coach sequence
        tree.byClass("db-tabs")?.let { tabs ->
            Row(Modifier.fillMaxWidth().background(p.card)) {
                tabs.els.forEach { b ->
                    val on = b.selected == true
                    Column(Modifier.weight(1f).clickable { b.data["tab"]?.let(onTab) }, horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(b.text, style = text(16, if (on) 800 else 600, 22), color = if (on) p.ink else p.sub, modifier = Modifier.padding(vertical = 13.dp))
                        Box(Modifier.fillMaxWidth().height(3.dp).background(if (on) p.late else Color.Transparent))
                    }
                }
            }
            Box(Modifier.fillMaxWidth().height(1.dp).background(p.late))
        }
        val panel = tree.byClass("db-splitpanel")
        val blocks = tree.els.filter { it.tag != "header" && !it.has("db-tabs") && !it.has("db-splitpanel") }
        LaunchedEffect(panel != null) { if (panel != null) scroll.animateScrollTo(0) }
        // The train's banners stay under the tabs as the stops scroll (never more than part of the screen)
        val pinned = blocks.takeWhile { it.has("jd-note") || it.has("jd-band") || it.has("db-infotop") }
        if (pinned.isNotEmpty()) {
            Column(Modifier.testTag("pinned").fillMaxWidth().heightIn(max = (androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp * 0.4f).dp).verticalScroll(rememberScrollState())) { pinned.forEach { Block(it) } }
            Box(Modifier.fillMaxWidth().height(1.dp).background(p.line2))
        }
        Column(Modifier.testTag("stops").fillMaxWidth().weight(1f).verticalScroll(scroll).padding(bottom = 24.dp)) {
            var last by remember { mutableStateOf(panel) }
            if (panel != null) last = panel
            androidx.compose.animation.AnimatedVisibility(panel != null) {
                last?.let { SplitPanel(it, Modifier.background(p.card).padding(16.dp, 12.dp, 16.dp, 16.dp)) }
            }
            blocks.drop(pinned.size).forEach { Block(it) }
        }
    }
}

/** One part of the page, by the site's class for it. */
@Composable
private fun Block(e: WEl) {
    val p = P
    when {
        e.has("db-split") || e.has("db-main") -> e.els.forEach { Block(it) }
        e.has("db-side") || e.has("db-mapslot") || e.has("db-outline") -> {}
        e.has("x-note") || e.has("bd-note") -> Note(e.text.removePrefix("!").trim(), warn = e.has("warn"), full = e.has("jd-note"), modifier = if (e.has("jd-note")) Modifier else Modifier.padding(16.dp, 12.dp, 16.dp, 0.dp))
        // What to know that isn't a problem (the train divides, extra stops): the same banner in grey
        e.has("jd-band") -> {
            val body = e.els.lastOrNull { it.tag == "span" && !it.has("db-ic") && !it.has("x-ni") } ?: e
            val beta = e.first { it.has("bd-beta") } != null
            Note(if (beta) body.text.trim().removeSuffix("Beta").trim() else body.text.trim(), warn = false, full = true, grey = !e.has("bad"), beta = beta)
        }
        e.has("db-infotop") -> Column(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 14.dp)) {
            e.els.forEach { c ->
                if (c.has("db-cohead")) Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    c.byClass("db-pl")?.let { pl -> Text(pl.text, style = text(15, 800, 20), color = if (pl.has("changed")) Color.White else p.platInk, modifier = Modifier.background(if (pl.has("changed")) p.late else p.plat).padding(8.dp, 3.dp)) }
                    Spacer(Modifier.weight(1f))
                    c.byClass("db-small")?.let { Text(it.text, style = text(13, 500, 18), color = p.sub) }
                } else if (c.has("db-msg")) Row(
                    // Divides / joins: a grey banner with an (i)
                    Modifier.padding(top = 4.dp).fillMaxWidth().background(p.bandBg).padding(14.dp, 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    WIcon(c.svg, p.bandInk, 20.dp)
                    Text(inline(c), style = text(14, 500, 20), color = p.bandInk)
                } else Text(inline(c), style = text(15, 500, 22), color = p.ink)
            }
        }
        e.tag == "ol" && e.has("db-calls") -> Calls(e)
        e.has("db-infos") -> Column(Modifier.padding(top = 10.dp).fillMaxWidth().background(p.card).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            e.tagged("h3")?.let { Text(it.text, style = head(16, 800, 22), color = p.ink) }
            e.els.filter { it.tag == "p" }.forEach { row ->
                val link = row.first { it.tag == "a" }
                Row(Modifier.fillMaxWidth().let { m -> if (link != null) m.clickable { openHref(link.href) } else m }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Box(Modifier.size(28.dp).background(p.highest), contentAlignment = Alignment.Center) { WIcon(row.svg, p.ink, 18.dp) }
                    Text(inline(row), style = text(15, 500, 20), color = if (link != null) p.accent else p.ink, modifier = Modifier.weight(1f))
                }
            }
        }
        e.has("db-coachpage") -> e.els.forEach { Block(it) }
        e.has("db-strip") -> Strip(e)
        e.has("db-carriage") -> Carriage(e)
        e.has("db-msg") -> Row(
            Modifier.padding(16.dp, 8.dp).fillMaxWidth().background(if (e.has("bad")) p.errBg else if (e.has("info")) p.bandBg else p.amber).padding(14.dp, 12.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val ink = if (e.has("bad")) p.errInk else if (e.has("info")) p.bandInk else p.amberInk
            WIcon(e.svg, ink, 20.dp)
            Text(inline(e), style = text(14, 500, 20), color = ink)
        }
        e.has("db-yours") -> Text(inline(e), style = text(15, 500, 20), color = p.ink, modifier = Modifier.padding(16.dp, 12.dp, 16.dp, 4.dp).fillMaxWidth().background(p.accentBg).padding(14.dp, 12.dp))
        e.tag == "p" || e.has("db-small") -> Row(Modifier.fillMaxWidth().padding(16.dp, 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (e.svg != null) WIcon(e.svg, p.sub, 18.dp)
            Text(inline(e), style = text(13, 500, 18), color = p.sub)
        }
        e.tag == "h3" -> Text(e.text, style = head(16, 800, 22), color = p.ink, modifier = Modifier.padding(16.dp, 14.dp, 16.dp, 6.dp))
        e.text.isNotBlank() -> Text(inline(e), style = text(14, 500, 20), color = p.ink, modifier = Modifier.padding(16.dp, 8.dp))
        else -> {}
    }
}

@Composable
private fun Note(t: String, warn: Boolean, full: Boolean = false, modifier: Modifier = Modifier, grey: Boolean = false, beta: Boolean = false) {
    val p = P
    val bg = if (grey) p.bandBg else if (warn) p.amber else p.errBg
    val ink = if (grey) p.bandInk else if (warn) p.amberInk else p.errInk
    Row(
        modifier.fillMaxWidth().background(bg).padding(if (full) 20.dp else 14.dp, if (full) 16.dp else 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.size(22.dp).background(if (grey || warn) ink else p.errNi, CircleShape), contentAlignment = Alignment.Center) {
            Text("!", style = text(14, 800, 14), color = if (grey || warn) bg else p.errNiInk)
        }
        Column {
            Text(t, style = text(16, 700, 21), color = ink)
            if (beta) Text("Beta", style = text(11, 600, 16), color = ink, modifier = Modifier.padding(top = 6.dp).border(1.dp, ink).padding(horizontal = 6.dp))
        }
    }
}

/** The train's colour on its line of stops (the site's cat-reg, cat-ld). */
@Composable
private fun catColour(ol: WEl): Color {
    val p = P
    return when {
        ol.has("cat-ld") -> if (p.dark) Color(0xFFEDEBE6) else Color(0xFF1A1C1E)
        else -> if (p.dark) Color(0xFF2E9C90) else Color(0xFF0F6B63)
    }
}

/** The stops: times, the line with a ring per stop, names, platforms and notes. */
@Composable
private fun Calls(ol: WEl) {
    val p = P
    val tc = catColour(ol)
    val rows = ol.els.filter { it.tag == "li" }
    // The line starts at the first stop and ends at the last (not out of the top or bottom)
    val firstStop = rows.indexOfFirst { it.child("db-cname") != null }
    val lastStop = rows.indexOfLast { it.child("db-cname") != null }
    // Stops after the one you get off at are hollow; the rest are filled
    val offAt = rows.indexOfFirst { it.has("off") }
    // One card for the whole list, on the page background
    Column(Modifier.padding(12.dp, 10.dp).fillMaxWidth().background(p.card).padding(vertical = 8.dp)) {
        rows.forEachIndexed { i, li ->
            val ride = li.has("ride")
            val mine = li.has("mine")
            val passed = li.has("passed")
            // Your part of the line runs from the stop you get on to the stop you get off, dots included
            val inA = (ride || li.has("off")) && !li.has("on")
            val inB = (ride || li.has("on")) && !li.has("off")
            val above = if (i <= firstStop) Color.Transparent else if (inA) tc else p.chipBd
            val below = if (i >= lastStop) Color.Transparent else if (inB) tc else p.chipBd
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).padding(start = 10.dp, end = 10.dp)) {
                // Times: timetabled, then live
                val tw = timeWidth(timeText(15, 800, 22), 44.dp)
                Column(Modifier.width(tw * 2 + 4.dp).padding(vertical = 12.dp), verticalArrangement = Arrangement.Center) {
                    li.child("db-times")?.els?.forEach { t ->
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            t.tagged("span")?.let { s ->
                                val struck = s.has("struck") || s.has("x") || s.tag == "s"
                                Text(s.text, style = timeText(15, if (mine) 800 else 400, 22).copy(textDecoration = if (struck) TextDecoration.LineThrough else null), color = if (mine) p.ink else p.sub, modifier = Modifier.width(tw), maxLines = 1, softWrap = false)
                            }
                            t.tagged("em")?.let { m ->
                                val col = when { !ride -> p.sub; m.has("ok") -> p.ok; m.has("late") || m.has("bad") || m.has("warn") -> p.late; else -> p.ink }
                                Text(m.text, style = timeText(15, if (ride) 600 else 500, 22), color = col, maxLines = 1, softWrap = false, overflow = TextOverflow.Visible)
                            }
                        }
                    }
                }
                // The line, with this stop's ring
                Box(Modifier.padding(horizontal = 6.dp).width(18.dp).fillMaxHeight(), contentAlignment = Alignment.Center) {
                    Column(Modifier.fillMaxHeight()) {
                        Box(Modifier.width(4.dp).weight(1f).background(above))
                        Box(Modifier.width(4.dp).weight(1f).background(below))
                    }
                    val ring = if (ride || mine) tc else p.chipBd
                    val pin = li.child("db-dot")?.svg
                    val hollow = offAt >= 0 && i > offAt
                    if (pin != null) WIcon(pin, ring, 20.dp, modifier = Modifier.background(p.card))
                    else if (mine) Box(Modifier.size(18.dp).background(ring, CircleShape))
                    else if (hollow) Box(Modifier.size(12.dp).background(p.card, CircleShape).border(3.dp, ring, CircleShape))
                    else Box(Modifier.size(12.dp).background(ring, CircleShape))
                }
                Column(Modifier.weight(1f).padding(top = 12.dp, bottom = 12.dp), verticalArrangement = Arrangement.Center) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        val cn = li.child("db-cname")
                        val a = cn?.first { it.tag == "a" }
                        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                a?.text ?: cn?.kids?.filterIsInstance<WText>()?.joinToString("") { it.text }?.trim().orEmpty(),
                                style = text(16, if (mine) 800 else if (ride) 600 else 500, 22).copy(textDecoration = if (li.has("x")) TextDecoration.LineThrough else null),
                                color = if (mine || ride) p.ink else p.sub, modifier = Modifier.weight(1f, fill = false).let { m -> if (a != null) m.clickable { openHref(a.href) } else m },
                            )
                            cn?.byClass("tp-pill")?.let { Text(it.text, style = text(12, 700, 16), color = p.onFg, modifier = Modifier.background(p.accentBg).padding(6.dp, 2.dp)) }
                        }
                        // Platform in its square, as on the departures list
                        li.child("db-cpl")?.let { pl -> if (pl.text.isNotEmpty()) Text(pl.text, style = text(14, 800, 18), color = if (pl.has("changed")) Color.White else p.platInk, modifier = Modifier.padding(start = 8.dp).background(if (pl.has("changed")) p.late else p.plat).padding(7.dp, 2.dp)) }
                    }
                    // How busy: under the stop's name (above any split card)
                    li.child("db-cname")?.byClass("occ")?.let { o -> Box(Modifier.padding(top = 4.dp)) { Busy(level = Regex("l(\\d)").find(o.cls.joinToString(" "))?.groupValues?.get(1)?.toIntOrNull() ?: 0) } }
                    li.els.filter { it.has("db-stopnote") || it.has("db-partlink") }.forEach { n ->
                        val bad = n.has("bad")
                        Row(
                            Modifier.padding(top = 6.dp).fillMaxWidth().background(if (bad) p.errBg else p.highest).let { m -> if (n.href != null) m.clickable { openHref(n.href) } else m }.padding(14.dp, 10.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            WIcon(n.svg, if (bad) p.late else p.sub, 20.dp)
                            Text(n.els.firstOrNull { it.tag == "span" && !it.has("db-ic") }?.text ?: n.text, style = text(15, 500, 20), color = if (bad) p.late else p.ink, modifier = Modifier.weight(1f))
                        }
                    }
                    li.els.filter { it.has("db-divide") }.forEach { Divide(it) }
                    li.els.filter { it.has("db-lenstrip") || (it.tag == "div" && it.cls.isEmpty() && it.text.isNotBlank()) }.forEach { d ->
                        Text(inline(d), style = text(14, 500, 20), color = p.ink, modifier = Modifier.padding(top = 6.dp).fillMaxWidth().background(p.highest).padding(14.dp, 10.dp))
                    }
                }
            }
        }
    }
}

/** The coaches in order, front first, as cards grouped by unit. */
@Composable
private fun Strip(e: WEl) {
    val p = P
    Row(Modifier.fillMaxWidth().background(p.bg).horizontalScroll(rememberScrollState()).padding(16.dp, 14.dp, 16.dp, 18.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        e.els.filter { it.has("db-unit") }.forEach { u ->
            Column(Modifier.width(IntrinsicSize.Max), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    u.child("db-unitcars")?.els?.filter { it.has("db-coach") }?.forEach { CoachCard(it) }
                    u.child("db-loco")?.let { Text(it.text, style = text(13, 600, 18), color = p.sub) }
                }
                u.child("db-unitno")?.let { no ->
                    Box(Modifier.fillMaxWidth().height(3.dp).background(p.ink))
                    Text(no.text, style = text(14, if (u.has("db-locou")) 600 else 700, 18), color = if (u.has("db-locou")) p.sub else p.ink, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 3.dp))
                }
                u.child("db-unitto")?.let { Text(it.text, style = text(13, 600, 18), color = p.sub, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth()) }
                u.child("db-unitic")?.let { ic ->
                    Row(Modifier.fillMaxWidth().padding(top = 2.dp), horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally)) {
                        ic.els.forEach { WIcon(it.svg, p.sub, 16.dp) }
                    }
                }
            }
        }
    }
}

@Composable
private fun CoachCard(c: WEl) {
    val p = P
    val first = c.has("first")
    Column(Modifier.width(76.dp).background(p.card).border(1.5.dp, if (first) p.accent else p.line).padding(8.dp)) {
        Text(c.tagged("small")?.text.orEmpty(), style = text(18, 800, 24), color = p.ink)
        Text(c.byClass("db-cword")?.text ?: when (c.tagged("span")?.text) { "1" -> "First"; "2" -> "Standard"; "1/2" -> "First & Std"; else -> "" }, style = text(12, 600, 16), color = if (first) p.accent else p.sub, maxLines = 1, overflow = TextOverflow.Ellipsis)
        val bar = c.tagged("i")
        val v = bar?.prop("--v")?.removeSuffix("%")?.toFloatOrNull() ?: 0f
        val col = when { bar?.has("late") == true -> p.late; bar?.has("warn") == true -> p.warn; bar?.has("ok") == true -> p.ok; else -> p.line2 }
        Box(Modifier.padding(top = 8.dp).width(50.dp).height(6.dp).background(p.line2)) {
            if (v > 0) Box(Modifier.width((50 * v / 100).dp).fillMaxHeight().background(col))
        }
        Row(Modifier.padding(top = 8.dp).heightIn(min = 18.dp), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
            c.byClass("db-cfeat")?.els?.forEach { WIcon(it.svg, p.sub, 16.dp) }
        }
    }
}

/** One coach in words: its unit and class, then what it has. */
@Composable
private fun Carriage(e: WEl) {
    val p = P
    Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
    Column(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 14.dp)) {
        e.tagged("h3")?.let { Text(it.text, style = head(18, 600, 24), color = p.ink, modifier = Modifier.padding(bottom = 8.dp)) }
        e.els.forEach { c ->
            when {
                c.tag == "p" -> Text(inline(c), style = text(15, 500, 20), color = if (c.has("db-small")) p.sub else p.ink, modifier = Modifier.padding(vertical = 4.dp))
                c.has("db-feats") -> Column(Modifier.padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    c.els.forEach { li ->
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            val badge = li.byClass("db-clsbadge")
                            when {
                                badge?.has("split") == true -> Column {
                                    Text("1", style = text(13, 800, 18), color = Color(0xFF1C1200), textAlign = TextAlign.Center, modifier = Modifier.width(28.dp).background(p.warn))
                                    Text("2", style = text(13, 800, 18), color = Color.White, textAlign = TextAlign.Center, modifier = Modifier.width(28.dp).background(p.ok))
                                }
                                badge != null -> Box(Modifier.widthIn(min = 28.dp).height(28.dp).background(if (badge.has("first")) p.warn else p.ok).padding(horizontal = 4.dp), contentAlignment = Alignment.Center) {
                                    Text(badge.text, style = text(14, 800, 18), color = if (badge.has("first")) Color(0xFF1C1200) else Color.White)
                                }
                                else -> Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) { WIcon(li.svg, p.ink, 22.dp) }
                            }
                            val words = li.kids.filterIsInstance<WText>().joinToString("") { it.text }.trim().ifEmpty { li.text.removePrefix(badge?.text.orEmpty()).trim() }
                            Text(words, style = text(15, 500, 20), color = if (li.has("late")) p.late else p.ink)
                        }
                    }
                }
                else -> {}
            }
        }
    }
}


/** The train where it divides or joins, front on the left: its carriages, cut between the parts, each part's destination under it. */
@Composable
private fun TrainCut(k: WEl, section: String? = null) {
    val p = P
    val runs = k.els.filter { it.has("db-coaches") }
    val words = k.els.filter { it.tag == "p" }
    // Each part as wide as its carriages, but never too narrow for the place's name under it
    val share = shares(runs)
    Column(Modifier.padding(top = 10.dp).fillMaxWidth()) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            runs.forEachIndexed { r, run ->
                Row(Modifier.weight(share[r]), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    run.els.forEachIndexed { i, c ->
                        val shape = RoundedCornerShape(topStart = if (r == 0 && i == 0) 11.dp else 2.dp, topEnd = 2.dp, bottomEnd = 2.dp, bottomStart = 2.dp)
                        val m = Modifier.weight(1f).height(24.dp)
                        // The new section (the part that leaves or joins) in orange
                        val part = c.has("off") || c.has("new")
                        Box(
                            m.background(if (part) p.part else p.accent, shape),
                            contentAlignment = Alignment.Center,
                        ) { Text(c.text, style = text(11, 700, 14), color = if (part) p.onPart else p.onAccent, maxLines = 1, softWrap = false) }
                    }
                }
            }
        }
        Row(Modifier.padding(top = 3.dp).fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            k.child("db-ends")?.els?.forEach { Text(it.text, style = text(11, 500, 16), color = p.sub) }
        }
        Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
val at = words.indexOfFirst { it.has("part") }
            words.forEachIndexed { i, w ->
                Column(Modifier.weight(share.getOrElse(i) { 0.5f })) {
                    Text(inline(w, bold = if (w.has("part")) p.part else Color.Unspecified), style = text(13, 500, 18), color = p.ink)
                    // The other section's own page: the button right under its carriages
                    if (section != null && i == at) Box(
                        Modifier.padding(top = 8.dp).fillMaxWidth().heightIn(min = 40.dp).clip(RoundedCornerShape(20.dp)).background(p.part).clickable { openHref(section) }.padding(horizontal = 4.dp),
                        contentAlignment = Alignment.Center,
                    ) { Text("View section", style = text(13, 700, 18), color = p.onPart, maxLines = 1, softWrap = false) }
                }
            }
        }
    }
}

private fun shares(runs: List<WEl>): List<Float> {
    val total = runs.sumOf { it.els.size.coerceAtLeast(1) }.coerceAtLeast(1)
    return runs.map { (it.els.size.coerceAtLeast(1).toFloat() / total).let { f -> if (runs.size == 2) f.coerceIn(0.47f, 0.53f) else f } }
}

/** The (i)'s drawing: each place the train divides or gains carriages, with its card. */
@Composable
internal fun SplitPanel(e: WEl, modifier: Modifier = Modifier) {
    val p = P
    Column(modifier.fillMaxWidth()) {
        e.els.forEachIndexed { i, k ->
            if (k.has("db-divide")) Divide(k)
            else Text(inline(k), style = text(14, if (k.has("db-splitat")) 700 else 500, 20), color = p.ink, modifier = Modifier.padding(top = if (i > 0) 14.dp else 0.dp))
        }
    }
}

/** Where a train divides or joins, as the site's card: tinted, an accent bar, the other part's stops and its own page. */
@Composable
private fun Divide(d: WEl) {
    val p = P
    val tint = androidx.compose.ui.graphics.lerp(p.highest, p.accent, 0.16f)
    Row(Modifier.padding(top = 8.dp).fillMaxWidth().background(tint).height(androidx.compose.foundation.layout.IntrinsicSize.Min)) {
        Box(Modifier.width(4.dp).fillMaxHeight().background(p.accent))
        Column(Modifier.weight(1f).padding(14.dp, 12.dp)) {
            d.kids.forEachIndexed { i, k ->
                if (k !is WEl) return@forEachIndexed
                when {
                    k.has("db-divh") -> Text(k.text, style = text(15, 700, 20).copy(textDecoration = TextDecoration.Underline), color = p.ink)
                    k.has("db-divsub") -> Text(k.text, style = text(14, 500, 20), color = p.sub, modifier = Modifier.padding(top = 2.dp))
                    k.has("db-cut") -> TrainCut(k, d.els.firstOrNull { it.has("db-under") }?.child("db-other-open")?.href)
                    k.has("db-under") -> {} // drawn with the train, under its own carriages
                    k.has("db-fork") -> Row(Modifier.padding(top = 10.dp).height(IntrinsicSize.Min)) {
                        // One line splitting in two: a part of the train for each row
                        androidx.compose.foundation.Canvas(Modifier.width(24.dp).fillMaxHeight()) {
                            val w = size.width; val h = size.height; val sw = 3.dp.toPx()
                            val y1 = h * .25f; val y2 = h * .75f; val mid = h / 2
                            val path = androidx.compose.ui.graphics.Path().apply {
                                moveTo(0f, mid); lineTo(w * .3f, mid); cubicTo(w * .6f, mid, w * .6f, y1, w, y1)
                                moveTo(w * .3f, mid); cubicTo(w * .6f, mid, w * .6f, y2, w, y2)
                            }
                            drawPath(path, p.accent, style = androidx.compose.ui.graphics.drawscope.Stroke(sw, cap = androidx.compose.ui.graphics.StrokeCap.Round))
                        }
                        Column(Modifier.padding(start = 8.dp)) {
                            k.els.filter { it.tag == "p" }.forEach { Text(inline(it), style = text(14, 500, 20), color = p.ink, modifier = Modifier.padding(vertical = 4.dp)) }
                        }
                    }
                    k.tag == "b" -> Text(k.text, style = text(15, 700, 20), color = p.ink)
                    k.tag == "p" -> Text(inline(k), style = text(14, 500, 20), color = p.ink, modifier = Modifier.padding(top = 6.dp))
                    k.has("db-other") -> Column(
                        if (i == 0) Modifier else Modifier.padding(top = 10.dp).fillMaxWidth().drawBehind { drawLine(p.accent.copy(alpha = 0.3f), Offset(0f, 0f), Offset(size.width, 0f), 1.dp.toPx()) }.padding(top = 10.dp),
                    ) {
                        k.els.forEach { o ->
                            when {
                                o.has("db-other-h") -> Text(inline(o), style = text(14, 500, 20), color = p.ink, modifier = Modifier.padding(bottom = 6.dp))
                                o.has("db-other-calls") -> Column(Modifier.drawBehind {
                                    // The other part's stops, along a dashed accent line
                                    drawLine(p.accent, Offset(1.5.dp.toPx(), 0f), Offset(1.5.dp.toPx(), size.height), 3.dp.toPx(), pathEffect = androidx.compose.ui.graphics.PathEffect.dashPathEffect(floatArrayOf(9f, 6f)))
                                }.padding(start = 14.dp)) {
                                    o.els.forEach { c ->
                                        val bold = c.has("first") || c.has("last")
                                        Row(Modifier.padding(vertical = 3.dp)) {
                                            Text(c.els.getOrNull(0)?.text.orEmpty(), style = timeText(13, 500, 18), color = p.sub, maxLines = 1, softWrap = false, modifier = Modifier.width(timeWidth(timeText(13, 500, 18), 48.dp)))
                                            Text(c.els.getOrNull(1)?.text.orEmpty(), style = text(13, if (bold) 700 else 500, 18), color = p.ink, modifier = Modifier.padding(start = 8.dp))
                                        }
                                    }
                                }
                                o.has("db-other-open") -> Box(
                                    Modifier.padding(top = 10.dp).heightIn(min = 40.dp).clip(RoundedCornerShape(20.dp)).background(p.part).clickable { openHref(o.href) }.padding(horizontal = 18.dp),
                                    contentAlignment = Alignment.Center,
                                ) { Text(o.text, style = text(14, 700, 18), color = p.onPart) }
                                else -> Text(inline(o), style = text(14, 500, 20), color = p.ink)
                            }
                        }
                    }
                    k.has("db-partlink") -> Text(inline(k), style = text(14, 600, 20), color = p.accent, modifier = Modifier.padding(top = 8.dp).clickable { openHref(k.href) })
                    else -> Text(inline(k), style = text(14, 500, 20), color = p.ink, modifier = Modifier.padding(top = 6.dp))
                }
            }
        }
    }
}
