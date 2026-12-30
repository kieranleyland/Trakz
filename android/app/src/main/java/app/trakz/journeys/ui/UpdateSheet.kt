package app.trakz.journeys.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex

/** A newer build that's ready (Updater): shown over whatever is open. */
object Updates {
    internal class Offer(val build: Int, val mine: Long, val get: Runnable, val later: Runnable)
    internal var offer by mutableStateOf<Offer?>(null)
    @JvmStatic fun show(build: Int, mine: Long, get: Runnable, later: Runnable) { offer = Offer(build, mine, get, later) }
}

/** "Update available", as the site's own pop-ups: the app dims and a card slides up from the bottom. */
@Composable
fun BoxScope.UpdateSheet() {
    val now = Updates.offer
    var last by remember { mutableStateOf<Updates.Offer?>(null) }
    if (now != null) last = now
    val still = LocalInspectionMode.current // a still picture: already up
    val up = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(now != null) {
        if (now != null) up.animateTo(1f, tween(320, easing = FastOutSlowInEasing))
        else if (last != null) { up.animateTo(0f, tween(220, easing = FastOutSlowInEasing)); last = null }
    }
    val o = last ?: return
    val p = P
    val close = { get: Boolean -> if (Updates.offer != null) { Updates.offer = null; (if (get) o.get else o.later).run() } }
    BackHandler(enabled = now != null) { close(false) }
    val quiet = remember { MutableInteractionSource() }
    Box(Modifier.matchParentSize().zIndex(20f)) {
        // Under the status bar and the system buttons too
        Box(Modifier.matchParentSize().drawBehind {
            val more = 200f * density
            drawRect(Color.Black.copy(alpha = .5f * up.value), Offset(0f, -more), Size(size.width, size.height + 2 * more))
        }.clickable(quiet, null) { close(false) })
        Column(
            Modifier.align(Alignment.BottomCenter).widthIn(max = 520.dp).fillMaxWidth().padding(12.dp)
                .graphicsLayer { translationY = (1f - up.value) * (size.height + 80.dp.toPx()) }
                .clip(RoundedCornerShape(28.dp)).background(p.card).clickable(quiet, null) {}
                .semantics { paneTitle = "Update available" }.padding(20.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(52.dp).background(Color(0xFF1AD3B1), RoundedCornerShape(18.dp)), contentAlignment = Alignment.Center) {
                    Icon(Icons.download, null, tint = Color(0xFF062A22), modifier = Modifier.size(26.dp))
                }
                Column(Modifier.padding(start = 14.dp)) {
                    Text("Update available", style = head(21, 700, 27), color = p.ink, modifier = Modifier.semantics { heading() })
                    Text("Build ${o.build} · you have ${o.mine}", style = text(14, 500, 19), color = p.sub)
                }
            }
            Text("It installs over this one, and your saved journeys and settings stay as they are.", style = text(15, 500, 22), color = p.sub2, modifier = Modifier.padding(top = 16.dp, bottom = 20.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("Later", p.chip, p.ink, Modifier.weight(1f)) { close(false) }
                Pill("Download", p.ink, p.card, Modifier.weight(2f)) { close(true) }
            }
        }
    }
}

@Composable
private fun Pill(label: String, bg: Color, ink: Color, m: Modifier, go: () -> Unit) {
    Box(m.heightIn(min = 50.dp).clip(RoundedCornerShape(999.dp)).background(bg).clickable(role = Role.Button, onClick = go).padding(horizontal = 14.dp, vertical = 12.dp), contentAlignment = Alignment.Center) {
        Text(label, style = text(16, 650, 22), color = ink, maxLines = 1)
    }
}
