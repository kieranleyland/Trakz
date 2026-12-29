package app.trakz.journeys.ui

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/** Light, dark or the phone's setting: kept by the app for its own parts, and follows the site's pages. */
object Look {
    var mode by mutableStateOf("auto")
    fun load(ctx: Context) { mode = ctx.getSharedPreferences("native", 0).getString("mode", "auto") ?: "auto" }
    fun set(ctx: Context, m: String) { mode = m; ctx.getSharedPreferences("native", 0).edit().putString("mode", m).apply() }
}

/** Times from the website are "wall" milliseconds: UK clock time written as if it were UTC. */
private val HM = SimpleDateFormat("HH:mm", Locale.UK).apply { timeZone = TimeZone.getTimeZone("UTC") }
fun hm(w: Long): String = HM.format(w)
fun wallNow(): Long { val n = System.currentTimeMillis(); return n + TimeZone.getTimeZone("Europe/London").getOffset(n) }

@Composable
fun IconBtn(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, onClick: () -> Unit) {
    Box(Modifier.size(44.dp).clip(androidx.compose.foundation.shape.CircleShape).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = label, tint = P.ink, modifier = Modifier.size(24.dp))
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
    val pick = { c: String -> Recents.add(ctx, c); onPick(c) }
    Column(Modifier.fillMaxSize().background(p.bg)) {
        Row(Modifier.fillMaxWidth().padding(12.dp, 12.dp, 12.dp, 10.dp).clip(RoundedCornerShape(26.dp)).background(p.card).padding(start = 18.dp, top = 4.dp, end = 6.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.search, null, tint = p.sub, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(12.dp))
            BasicTextField(
                value = q, onValueChange = { q = it }, singleLine = true, textStyle = text(20, 600).copy(color = p.ink),
                cursorBrush = SolidColor(p.accent),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { hits.firstOrNull()?.let { fm.clearFocus(); pick(it.crs) } }),
                modifier = Modifier.weight(1f).focusRequester(focus),
                decorationBox = { inner ->
                    Box(Modifier.height(44.dp), contentAlignment = Alignment.CenterStart) {
                        if (q.isEmpty()) Text(placeholder, style = text(20, 500), color = p.sub)
                        inner()
                    }
                },
            )
            IconBtn(Icons.close, if (q.isEmpty()) "Close" else "Clear") { if (q.isEmpty()) onClose() else q = "" }
        }
        if (q.isBlank() && hits.isNotEmpty()) Text("Recent", style = text(13, 700), color = p.sub, modifier = Modifier.padding(24.dp, 10.dp, 16.dp, 8.dp))
        LazyColumn(Modifier.fillMaxWidth().padding(horizontal = 12.dp).clip(RoundedCornerShape(26.dp)).background(p.card), verticalArrangement = Arrangement.Top) {
            items(hits, key = { it.crs }) { s ->
                Row(
                    Modifier.animateItem().fillMaxWidth().clickable { fm.clearFocus(); pick(s.crs) }.padding(18.dp, 14.dp),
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
