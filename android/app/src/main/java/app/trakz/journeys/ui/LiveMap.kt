package app.trakz.journeys.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas as ACanvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Looper
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import com.mapbox.common.MapboxOptions
import com.mapbox.geojson.Feature
import com.mapbox.geojson.FeatureCollection
import com.mapbox.geojson.Point
import com.mapbox.maps.CameraOptions
import com.mapbox.maps.MapView
import com.mapbox.maps.MapboxMap
import com.mapbox.maps.RenderedQueryGeometry
import com.mapbox.maps.RenderedQueryOptions
import com.mapbox.maps.ScreenBox
import com.mapbox.maps.ScreenCoordinate
import com.mapbox.maps.Style
import com.mapbox.maps.extension.style.expressions.generated.Expression
import com.mapbox.maps.extension.style.layers.addLayer
import com.mapbox.maps.extension.style.layers.getLayer
import com.mapbox.maps.extension.style.layers.generated.circleLayer
import com.mapbox.maps.extension.style.layers.generated.symbolLayer
import com.mapbox.maps.extension.style.layers.getLayerAs
import com.mapbox.maps.extension.style.layers.generated.CircleLayer
import com.mapbox.maps.extension.style.layers.generated.SymbolLayer
import com.mapbox.maps.extension.style.layers.properties.generated.IconAnchor
import com.mapbox.maps.extension.style.layers.properties.generated.IconRotationAlignment
import com.mapbox.maps.extension.style.layers.properties.generated.IconTextFit
import com.mapbox.maps.extension.style.layers.properties.generated.TextAnchor
import com.mapbox.maps.extension.style.layers.properties.generated.TextJustify
import com.mapbox.maps.extension.style.sources.addSource
import com.mapbox.maps.extension.style.sources.generated.GeoJsonSource
import com.mapbox.maps.extension.style.sources.generated.geoJsonSource
import com.mapbox.maps.extension.style.sources.getSourceAs
import com.mapbox.maps.plugin.animation.MapAnimationOptions
import com.mapbox.maps.plugin.animation.easeTo
import com.mapbox.maps.plugin.compass.compass
import com.mapbox.maps.plugin.gestures.OnMoveListener
import com.mapbox.maps.plugin.gestures.addOnMapClickListener
import com.mapbox.maps.plugin.gestures.gestures
import com.mapbox.maps.plugin.scalebar.scalebar
import com.mapbox.maps.plugin.logo.logo
import com.mapbox.maps.plugin.attribution.attribution
import com.mapbox.android.gestures.MoveGestureDetector
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

// ---------- Live trains: the site's snapshot, then changes over its WebSocket ----------

data class LiveTrain(
    val id: String, val descr: String, val lat: Double?, val lon: Double?, val precision: String?, val location: String?,
    val heading: Double?, val variation: Int?, val cancelled: Boolean, val uid: String?, val runDate: String?, val linked: Boolean,
)

/** 'ontime' green, 'minor' amber (2-9 min), 'major' red (10+ or cancelled), else grey: as the website's map. */
fun punctColour(t: LiveTrain): String = when {
    !t.linked -> "#868e96"
    t.cancelled -> "#e03131"
    t.variation == null -> "#868e96"
    t.variation >= 10 -> "#e03131"
    t.variation >= 2 -> "#f59f00"
    else -> "#2f9e44"
}

object LiveFeed {
    val trains = ConcurrentHashMap<String, LiveTrain>()
    @Volatile var version = 0; private set
    /** When Network Rail's signalling feed last sent anything, if that's over two minutes ago (the positions are old), 0 if it has sent nothing and can't be reached, else null. */
    var paused by mutableStateOf<Long?>(null); private set
    private var ws: WebSocket? = null
    private var users = 0
    private val http = OkHttpClient.Builder().pingInterval(30, TimeUnit.SECONDS).build()

    private fun expand(a: JSONArray): LiveTrain {
        fun s(i: Int) = if (a.isNull(i)) null else a.optString(i)
        fun d(i: Int) = if (a.isNull(i)) null else a.optDouble(i).takeIf { !it.isNaN() }
        return LiveTrain(
            id = a.optString(0), descr = a.optString(1), lat = d(2), lon = d(3), precision = s(4), location = s(5),
            heading = d(16), variation = if (a.isNull(10)) null else a.optInt(10), cancelled = a.optInt(11) == 1,
            uid = s(12), runDate = s(13), linked = !a.isNull(14),
        )
    }
    private fun status(m: JSONObject) {
        val s = m.optJSONObject("status") ?: return
        val last = s.optJSONObject("tracker")?.optLong("lastMessageAt") ?: 0L
        val state = s.optJSONObject("feed")?.optString("state")
        paused = if (last == 0L) 0L.takeIf { state == "error" || state == "waiting" } else last.takeIf { s.optLong("now") - it > 120_000 && state != "replay" }
    }
    private fun apply(m: JSONObject) {
        status(m)
        m.optJSONArray("r")?.let { r -> for (i in 0 until r.length()) trains.remove(r.optString(i)) }
        m.optJSONArray("u")?.let { u -> for (i in 0 until u.length()) u.optJSONArray(i)?.let { expand(it).also { t -> trains[t.id] = t } } }
        version++
    }
    private suspend fun snapshot() = withContext(Dispatchers.IO) {
        runCatching {
            val body = http.newCall(Request.Builder().url("$SITE/api/map").header("cache-control", "no-store").build()).execute().use { it.body?.string() ?: "" }
            val a = JSONObject(body).optJSONArray("trains") ?: JSONArray()
            trains.clear()
            for (i in 0 until a.length()) a.optJSONArray(i)?.let { expand(it).also { t -> trains[t.id] = t } }
            version++
        }
    }
    private fun connect() {
        ws = http.newWebSocket(Request.Builder().url("wss://trakz.pages.dev/ws").build(), object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                runCatching { JSONObject(text).takeIf { it.optString("type") == "d" }?.let(::apply) }
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { retry() }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { retry() }
        })
    }
    private fun retry() {
        if (users <= 0) return
        android.os.Handler(Looper.getMainLooper()).postDelayed({ if (users > 0) { ws = null; start(reload = true) } }, 5_000)
    }
    /** While the map is on screen: the snapshot, then live changes. */
    fun start(reload: Boolean = false) {
        if (!reload) users++
        if (ws != null) return
        kotlinx.coroutines.GlobalScope.launch { snapshot() } // OkHttp's socket isn't tied to a screen either
        connect()
    }
    fun stop() { users--; if (users <= 0) { users = 0; ws?.close(1000, null); ws = null } }
}

// ---------- The map ----------

private fun arrowBitmap(): Bitmap {
    // As the website's: 64 px at 2x (32 on screen before icon-size)
    val b = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888).apply { density = 320 }
    val c = ACanvas(b)
    val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = android.graphics.Color.BLACK }
    c.drawPath(Path().apply { moveTo(32f, 11f); lineTo(51f, 51f); lineTo(32f, 41f); lineTo(13f, 51f); close() }, p)
    return b
}
private fun dotBitmap(): Bitmap {
    val b = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888).apply { density = 320 }
    ACanvas(b).drawCircle(32f, 32f, 13f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = android.graphics.Color.BLACK })
    return b
}
/** The rounded card behind a train's label, as the website's (a soft shadow under it). */
private fun tagBitmap(colour: Int): Bitmap {
    val b = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888).apply { density = 320 }
    val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = colour; setShadowLayer(5f, 0f, 1f, android.graphics.Color.argb(56, 0, 0, 0)) }
    ACanvas(b).drawRoundRect(6f, 5f, 58f, 57f, 14f, 14f, p)
    return b
}

private class MapState {
    var map: MapboxMap? = null
    var style: Style? = null
    var selected by mutableStateOf<String?>(null)
    var follow by mutableStateOf(false)
    var me: Location? = null
}

@SuppressLint("MissingPermission")
@Composable
fun LiveMap() {
    val p = P
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    val owner = LocalLifecycleOwner.current
    val st = remember { MapState() }
    var tick by remember { mutableIntStateOf(0) }
    // Mapbox, as the website's maps, with the site's public access token
    var token by remember { mutableStateOf(MapToken.cached(ctx)) }
    LaunchedEffect(Unit) { MapToken.fetch(ctx)?.let { if (it != token) token = it } }
    val view = remember(token) {
        token?.let { MapboxOptions.accessToken = it; MapView(ctx) }
    }
    // The live feed runs while the map is showing (the map view follows the screen's lifecycle itself)
    DisposableEffect(view) {
        LiveFeed.start()
        onDispose { LiveFeed.stop(); view?.onDestroy() }
    }
    val styleUrl = if (p.dark) Style.DARK else Style.LIGHT
    LaunchedEffect(styleUrl, view) {
        val v = view ?: return@LaunchedEffect
        val map = v.mapboxMap
        st.map = map
        v.compass.enabled = false
        v.scalebar.enabled = false
        // Mapbox's name and credits stay in sight above the menu
        val up = 92f * ctx.resources.displayMetrics.density
        v.logo.updateSettings { marginBottom = up }
        v.attribution.updateSettings { marginBottom = up }
        v.gestures.rotateEnabled = false
        v.gestures.pitchEnabled = false
        if (map.cameraState.zoom < 1) map.setCamera(CameraOptions.Builder().center(Point.fromLngLat(-2.4, 53.8)).zoom(5.0).build())
        map.loadStyle(styleUrl) { style ->
            st.style = style
            setUp(style, p)
            tick++
        }
        map.addOnMapClickListener { pt ->
            val sc = map.pixelForCoordinate(pt)
            val r = 28.0
            val box = RenderedQueryGeometry(ScreenBox(ScreenCoordinate(sc.x - r, sc.y - r), ScreenCoordinate(sc.x + r, sc.y + r)))
            map.queryRenderedFeatures(box, RenderedQueryOptions(listOf("trains", "tags"), null)) { res ->
                val hit = res.value?.firstOrNull()?.queriedFeature?.feature
                if (hit != null) {
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    st.selected = hit.getStringProperty("id"); st.follow = false; tick++
                    return@queryRenderedFeatures
                }
                map.queryRenderedFeatures(box, RenderedQueryOptions(listOf("stations", "station-names"), null)) { r2 ->
                    val stn = r2.value?.firstOrNull()?.queriedFeature?.feature
                    if (stn != null) Nav.board(stn.getStringProperty("crs"))
                    else if (st.selected != null) { st.selected = null; st.follow = false; tick++ }
                }
            }
            true
        }
        v.gestures.addOnMoveListener(object : OnMoveListener {
            override fun onMoveBegin(detector: MoveGestureDetector) { st.follow = false }
            override fun onMove(detector: MoveGestureDetector) = false
            override fun onMoveEnd(detector: MoveGestureDetector) {}
        })
    }
    // Stations from the site's list (tap one for its departures)
    // Rail network highlight: the site's experimental setting
    LaunchedEffect(tick) {
        val style = st.style ?: return@LaunchedEffect
        val on = runCatching { org.json.JSONObject(WebCalls.call("settings")).optBoolean("railNet") }.getOrDefault(false)
        (style.getLayer("rail-net") as? com.mapbox.maps.extension.style.layers.generated.LineLayer)?.visibility(if (on) com.mapbox.maps.extension.style.layers.properties.generated.Visibility.VISIBLE else com.mapbox.maps.extension.style.layers.properties.generated.Visibility.NONE)
    }
    LaunchedEffect(tick > 0) {
        if (tick == 0) return@LaunchedEffect
        val list = Api.stations(ctx).filter { !it.lat.isNaN() }
        st.style?.getSourceAs<GeoJsonSource>("stations")?.featureCollection(FeatureCollection.fromFeatures(list.map {
            Feature.fromGeometry(Point.fromLngLat(it.lon, it.lat)).apply { addStringProperty("crs", it.crs); addStringProperty("name", it.name) }
        }))
    }
    // A train opened from elsewhere (a journey's "This train on the live map")
    LaunchedEffect(Nav.mapFocus, LiveFeed.version > 0) {
        val k = Nav.mapFocus ?: return@LaunchedEffect
        val t = LiveFeed.trains.values.firstOrNull { "${it.uid}@${it.runDate}" == k } ?: return@LaunchedEffect
        st.selected = t.id; st.follow = true; Nav.mapFocus = null; tick++
    }
    // Zoomed in: fetch what the labels of the trains in view say; and move the next station on with the clock
    var labels by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) {
        var drawn = 0L
        while (true) {
            val m = st.map
            if (m != null && st.style != null && m.cameraState.zoom >= FULL_LABEL_ZOOM - 0.5) {
                val b = m.coordinateBoundsForCamera(CameraOptions.Builder().center(m.cameraState.center).zoom(m.cameraState.zoom).padding(m.cameraState.padding).build())
                val seen = LiveFeed.trains.values.filter { t -> t.lat != null && t.lon != null && t.lat in b.south()..b.north() && t.lon in b.west()..b.east() }
                if (MapLabels.load(seen, wallNow()) || System.currentTimeMillis() - drawn > 30_000) { drawn = System.currentTimeMillis(); labels++ }
            }
            delay(1500)
        }
    }
    // Redraw the trains when the feed changes (at most once a second)
    LaunchedEffect(Unit) {
        var seen = -1; var seenTick = -1; var seenLabels = -1
        val names = Api.stations(ctx).associate { it.crs to it.name }
        val nameOf = { c: String -> names[c] ?: c }
        while (true) {
            if (LiveFeed.version != seen || tick != seenTick || labels != seenLabels) {
                seen = LiveFeed.version; seenTick = tick; seenLabels = labels
                val src = st.style?.getSourceAs<GeoJsonSource>("trains")
                if (src != null) {
                    val feats = withContext(Dispatchers.Default) {
                        val now = wallNow()
                        LiveFeed.trains.values.filter { it.lat != null && it.lon != null && it.precision != "none" }.map { t ->
                            Feature.fromGeometry(Point.fromLngLat(t.lon!!, t.lat!!)).apply {
                                addStringProperty("id", t.id); addStringProperty("descr", t.descr); addStringProperty("color", punctColour(t))
                                addNumberProperty("hd", t.heading ?: -1.0); addBooleanProperty("sel", t.id == st.selected)
                                val l = MapLabels.of(t, now, nameOf)
                                addStringProperty("la", l.ends); addStringProperty("lb", l.next); addStringProperty("lc", l.late)
                            }
                        }
                    }
                    src.featureCollection(FeatureCollection.fromFeatures(feats))
                    st.style?.getLayerAs<CircleLayer>("sel")?.filter(Expression.eq(Expression.get("id"), Expression.literal(st.selected ?: "")))
                    st.style?.getLayerAs<SymbolLayer>("trains")?.iconSize(trainSize(st.selected ?: ""))
                    if (st.follow) LiveFeed.trains[st.selected]?.let { t -> if (t.lat != null && t.lon != null) st.map?.ease(Point.fromLngLat(t.lon, t.lat), null, 900) }
                }
            }
            delay(1000)
        }
    }
    val locate = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { r -> if (r.values.any { it }) findMe(ctx, st) }

    Column(Modifier.fillMaxSize().background(p.bg)) {
        Row(Modifier.fillMaxWidth().padding(16.dp, 8.dp, 16.dp, 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.height(44.dp).weight(1f), contentAlignment = Alignment.CenterStart) {
                Text("Live map", style = head(22, 750), color = p.ink, modifier = Modifier.padding(start = 4.dp))
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            view?.let { v -> AndroidView(factory = { (v.parent as? android.view.ViewGroup)?.removeView(v); v }, modifier = Modifier.fillMaxSize()) }
            // Zoom and your location: square buttons as the site's maps
            Column(Modifier.align(Alignment.TopEnd).padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Column(Modifier.clip(androidx.compose.foundation.shape.RoundedCornerShape(20.dp)).background(p.card)) {
                    CtrlBtn("+", "Zoom in") { st.map?.let { m -> m.ease(null, m.cameraState.zoom + 1, 250) } }
                    Box(Modifier.width(40.dp).height(1.dp).background(p.line))
                    CtrlBtn("−", "Zoom out") { st.map?.let { m -> m.ease(null, m.cameraState.zoom - 1, 250) } }
                }
                Box(Modifier.clip(androidx.compose.foundation.shape.RoundedCornerShape(20.dp)).background(p.card)) {
                    CtrlBtn("◎", "Your location") {
                        if (ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                            ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) findMe(ctx, st)
                        else locate.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
                    }
                }
            }
            LiveFeed.paused?.let { PausedBand(it, Modifier.align(Alignment.TopStart).padding(start = 12.dp, top = 12.dp, end = 72.dp)) }
            val sel = st.selected?.let { LiveFeed.trains[it] }
            androidx.compose.animation.AnimatedVisibility(
                sel != null, modifier = Modifier.align(Alignment.BottomStart),
                enter = fadeIn(tween(180)) + slideInVertically(tween(260, easing = FastOutSlowInEasing)) { it / 3 },
                exit = fadeOut(tween(160)) + slideOutVertically(tween(200)) { it / 3 },
            ) {
                remember(st.selected) { sel }?.let { TrainCard(it, st) }
            }
        }
    }
}

/** The site's amber banner: trains are where they were last seen, as the signalling feed is down. */
@Composable
internal fun PausedBand(since: Long, modifier: Modifier = Modifier) {
    val bg = Color(if (P.dark) 0xFF3A2A0C else 0xFFFFEFC7)
    val ink = Color(if (P.dark) 0xFFFFD57A else 0xFF6B4A00)
    val at = remember(since) { java.text.SimpleDateFormat("HH:mm", java.util.Locale.UK).apply { timeZone = java.util.TimeZone.getTimeZone("Europe/London") }.format(java.util.Date(since)) }
    Row(modifier.clip(androidx.compose.foundation.shape.RoundedCornerShape(14.dp)).background(bg).padding(14.dp, 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(20.dp).clip(androidx.compose.foundation.shape.CircleShape).background(ink), contentAlignment = Alignment.Center) { Text("!", style = text(13, 800, 20), color = bg) }
        Text(if (since > 0) "Train positions paused since $at" else "Train positions unavailable right now", style = text(14, 600, 20), color = ink, modifier = Modifier.padding(start = 10.dp))
    }
}

@Composable
private fun CtrlBtn(t: String, label: String, onClick: () -> Unit) {
    Box(Modifier.size(40.dp).clickable(onClickLabel = label, onClick = onClick), contentAlignment = Alignment.Center) {
        Text(t, style = text(22, 600, 24), color = P.ink)
    }
}

/** Arrow size by zoom, as the website's: the selected train larger. */
private fun trainSize(sel: String): Expression {
    fun pick(on: Double, off: Double) = Expression.switchCase(Expression.eq(Expression.get("id"), Expression.literal(sel)), Expression.literal(on), Expression.literal(off))
    return Expression.interpolate(Expression.linear(), Expression.zoom(),
        Expression.literal(5.0), pick(1.0, .62), Expression.literal(9.0), pick(1.3, .9), Expression.literal(13.0), pick(1.5, 1.15))
}

private fun MapboxMap.ease(to: Point?, zoom: Double?, ms: Long) =
    easeTo(CameraOptions.Builder().apply { to?.let(::center); zoom?.let(::zoom) }.build(), MapAnimationOptions.mapAnimationOptions { duration(ms) })

/** The headcode alone until here, then the full label (as the website). */
private const val FULL_LABEL_ZOOM = 10.0

/** What a train's label says: the headcode, then from FULL_LABEL_ZOOM where it starts and ends and its next station. */
internal fun labelText(dark: Boolean): Expression {
    val grey = if (dark) "#a3a7ad" else "#5c6066"
    val lateInk = Expression.match(Expression.get("color"), Expression.literal("#e03131"), Expression.color(android.graphics.Color.parseColor(if (dark) "#ff7a70" else "#b3261e")),
        Expression.literal("#f59f00"), Expression.color(android.graphics.Color.parseColor(if (dark) "#f0b357" else "#8a5300")), Expression.color(android.graphics.Color.parseColor(grey)))
    val full = Expression.switchCase(Expression.neq(Expression.get("lb"), Expression.literal("")),
        Expression.format {
            formatSection(Expression.get("la"))
            formatSection("\n")
            formatSection(Expression.get("lb")) {
                fontScale(0.86)
                textColor(Expression.switchCase(Expression.eq(Expression.get("lb"), Expression.literal("Cancelled")), lateInk, Expression.color(android.graphics.Color.parseColor(grey))))
            }
            formatSection(Expression.get("lc")) { fontScale(0.86); textColor(lateInk) }
        },
        Expression.format { formatSection(Expression.get("la")) })
    return Expression.step(Expression.zoom(), Expression.format { formatSection(Expression.get("descr")) }, Expression.literal(FULL_LABEL_ZOOM), full)
}

/** The website's map layers (public/js/map.js), on Mapbox's light or dark style. */
private fun setUp(style: Style, p: Palette) {
    val ink = if (p.dark) "#f1f3f5" else "#1d1b20"
    val paper = if (p.dark) "#1b1f27" else "#ffffff"
    style.addImage("arrow", arrowBitmap(), true)
    style.addImage("dot", dotBitmap(), true)
    style.addImage("tag", tagBitmap(android.graphics.Color.parseColor(if (p.dark) "#1e2124" else "#ffffff")))
    style.addSource(geoJsonSource("stations") {})
    style.addSource(geoJsonSource("trains") {})
    style.addSource(geoJsonSource("me") {})
    // Experimental (Settings): the whole rail network picked out, from the base map's own railway lines; hidden until turned on
    style.addLayer(com.mapbox.maps.extension.style.layers.generated.lineLayer("rail-net", "composite") {
        sourceLayer("road")
        filter(Expression.any(Expression.eq(Expression.get("class"), Expression.literal("major_rail")), Expression.eq(Expression.get("class"), Expression.literal("minor_rail"))))
        lineCap(com.mapbox.maps.extension.style.layers.properties.generated.LineCap.ROUND)
        lineJoin(com.mapbox.maps.extension.style.layers.properties.generated.LineJoin.ROUND)
        lineColor(if (p.dark) "#8fb8ff" else "#0061a4")
        lineOpacity(0.7)
        lineWidth(Expression.interpolate { linear(); zoom(); stop { literal(5.0); literal(0.8) }; stop { literal(10.0); literal(2.0) }; stop { literal(14.0); literal(3.5) } })
        visibility(com.mapbox.maps.extension.style.layers.properties.generated.Visibility.NONE)
    })
    val font = listOf("DIN Pro Bold", "Arial Unicode MS Bold")
    style.addLayer(circleLayer("stations", "stations") {
        minZoom(9.0)
        circleRadius(Expression.interpolate(Expression.linear(), Expression.zoom(), Expression.literal(9.0), Expression.literal(2.5), Expression.literal(13.0), Expression.literal(5.0), Expression.literal(16.0), Expression.literal(7.0)))
        circleColor(paper); circleStrokeColor(ink)
        circleStrokeWidth(Expression.interpolate(Expression.linear(), Expression.zoom(), Expression.literal(9.0), Expression.literal(1.0), Expression.literal(13.0), Expression.literal(1.6)))
    })
    style.addLayer(symbolLayer("station-names", "stations") {
        minZoom(11.5)
        textField(Expression.get("name")); textFont(font); textSize(12.0); textOffset(listOf(0.0, 1.1)); textAnchor(TextAnchor.TOP); textOptional(true)
        textColor(ink); textHaloColor(paper); textHaloWidth(1.5)
    })
    // The selected train: a ring under it
    style.addLayer(circleLayer("sel", "trains") {
        filter(Expression.eq(Expression.get("id"), Expression.literal("")))
        circleRadius(15.0); circleColor("rgba(0,97,164,0.18)"); circleStrokeColor("#0061a4"); circleStrokeWidth(2.0)
    })
    // Trains: arrows the way they're going, coloured by punctuality (a dot when the direction isn't known)
    style.addLayer(symbolLayer("trains", "trains") {
        iconImage(Expression.switchCase(Expression.gte(Expression.get("hd"), Expression.literal(0.0)), Expression.literal("arrow"), Expression.literal("dot")))
        iconRotate(Expression.max(Expression.get("hd"), Expression.literal(0.0)))
        iconRotationAlignment(IconRotationAlignment.MAP)
        iconSize(trainSize(""))
        iconAllowOverlap(true); iconIgnorePlacement(true)
        iconColor(Expression.toColor(Expression.get("color"))); iconHaloColor(ink); iconHaloWidth(1.6); iconHaloBlur(0.0)
    })
    // Zoomed in: each train's headcode on a card beside it; closer, where it starts and ends, then its next station
    style.addLayer(symbolLayer("tags", "trains") {
        minZoom(9.0)
        textField(labelText(p.dark))
        textFont(font); textSize(12.0); textMaxWidth(30.0)
        textAnchor(TextAnchor.LEFT); textJustify(TextJustify.LEFT); textOffset(listOf(1.6, 0.0)); textLineHeight(1.35)
        iconImage("tag"); iconAnchor(IconAnchor.LEFT); iconTextFit(IconTextFit.BOTH); iconTextFitPadding(listOf(5.0, 9.0, 6.0, 9.0))
        textColor(if (p.dark) "#edebe6" else "#1a1c1e")
    })
    style.addLayer(circleLayer("me", "me") {
        circleRadius(7.0); circleColor("#1a73e8"); circleStrokeColor("#ffffff"); circleStrokeWidth(2.5)
    })
}

/** The website's public Mapbox token (/data/map.json), kept on the phone. */
object MapToken {
    fun cached(ctx: Context): String? = ctx.getSharedPreferences("native", 0).getString("mapbox", null)
    suspend fun fetch(ctx: Context): String? = withContext(Dispatchers.IO) {
        runCatching { JSONObject(java.net.URL("$SITE/data/map.json").readText()).optString("mapboxToken").takeIf { it.startsWith("pk.") } }.getOrNull()
            ?.also { ctx.getSharedPreferences("native", 0).edit().putString("mapbox", it).apply() } ?: cached(ctx)
    }
}

@SuppressLint("MissingPermission")
private fun findMe(ctx: Context, st: MapState) {
    val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    fun show(l: Location) {
        st.me = l
        st.style?.getSourceAs<GeoJsonSource>("me")?.feature(Feature.fromGeometry(Point.fromLngLat(l.longitude, l.latitude)))
        st.map?.ease(Point.fromLngLat(l.longitude, l.latitude), 12.0, 700)
    }
    val providers = lm.getProviders(true)
    providers.mapNotNull { runCatching { lm.getLastKnownLocation(it) }.getOrNull() }.maxByOrNull { it.time }?.let(::show)
    val p = when { LocationManager.GPS_PROVIDER in providers -> LocationManager.GPS_PROVIDER; LocationManager.NETWORK_PROVIDER in providers -> LocationManager.NETWORK_PROVIDER; else -> return }
    runCatching {
        lm.requestLocationUpdates(p, 0L, 0f, object : LocationListener {
            override fun onLocationChanged(l: Location) { show(l); lm.removeUpdates(this) }
            @Deprecated("Deprecated in Java") override fun onStatusChanged(provider: String?, status: Int, extras: android.os.Bundle?) {}
            override fun onProviderEnabled(provider: String) {}
            override fun onProviderDisabled(provider: String) {}
        }, Looper.getMainLooper())
    }
}

/** A tapped train: where it's going, how it's running, its next stop and coaches; its page, or follow it. */
@Composable
private fun TrainCard(t: LiveTrain, st: MapState) {
    val p = P
    val scope = rememberCoroutineScope()
    var info by remember(t.id) { mutableStateOf<JSONObject?>(null) }
    LaunchedEffect(t.id) {
        if (t.uid != null && t.runDate != null) info = runCatching { JSONObject(WebCalls.call("trainCard", t.uid, t.runDate, wallNow() - 3 * 60_000)) }.getOrNull()
    }
    val chip: Pair<String, Color>? = when {
        !t.linked -> null
        t.cancelled -> "Cancelled" to Color(0xFFE03131)
        t.variation == null -> null
        t.variation >= 10 -> "${t.variation} min late" to Color(0xFFE03131)
        t.variation >= 2 -> "${t.variation} min late" to Color(0xFFF59F00)
        t.variation < 0 -> "${-t.variation} min early" to Color(0xFF2F9E44)
        else -> "On time" to Color(0xFF2F9E44)
    }
    val next = info?.optJSONObject("next")
    Column(Modifier.padding(start = 12.dp, end = 12.dp, bottom = 98.dp).widthIn(max = 420.dp).fillMaxWidth().clip(androidx.compose.foundation.shape.RoundedCornerShape(26.dp)).background(p.card).padding(18.dp, 16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(listOfNotNull(t.descr, info?.optString("dest")?.takeIf { it.isNotEmpty() }?.let { "to $it" }).joinToString(" "),
                style = text(17, 800), color = p.ink, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            val cars = info?.optInt("coaches") ?: 0
            if (cars > 0) Row(Modifier.padding(start = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("$cars", style = text(13, 700), color = p.sub)
                Icon(Icons.coach, "$cars coaches", tint = p.sub, modifier = Modifier.padding(start = 3.dp).size(16.dp))
            }
            chip?.let { (w, c) ->
                Box(Modifier.padding(start = 8.dp).clip(androidx.compose.foundation.shape.RoundedCornerShape(50)).background(c).padding(horizontal = 9.dp, vertical = 2.dp)) {
                    Text(w, style = text(12, 800), color = if (c == Color(0xFFF59F00)) Color(0xFF1B1D1F) else Color.White)
                }
            }
        }
        val sub = listOfNotNull(info?.optString("op")?.takeIf { it.isNotEmpty() }, t.location?.let { "near $it" }).joinToString(" · ")
        if (sub.isNotEmpty()) Text(sub, style = text(13), color = p.sub, modifier = Modifier.padding(top = 3.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
        next?.let { n ->
            val w = if (!n.isNull("arrW")) n.optLong("arrW") else n.optLong("depW")
            Text("Next: ${n.optString("name")} ${hm(w)}${n.optString("plat").takeIf { it.isNotEmpty() }?.let { " · Pl. $it" } ?: ""}",
                style = text(14, 600), color = p.ink, modifier = Modifier.padding(top = 8.dp))
        }
        if (t.uid != null) Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.weight(1f).height(46.dp).clip(androidx.compose.foundation.shape.RoundedCornerShape(50)).background(p.ink).clickable(enabled = next != null) {
                val n = next ?: return@clickable
                Nav.board(n.optString("crs"), arr = n.optBoolean("last"), key = "${t.uid}@${t.runDate}")
            }, contentAlignment = Alignment.Center) { Text("Times and coaches", style = text(14, 800), color = p.card) }
            Box(Modifier.weight(1f).height(46.dp).clip(androidx.compose.foundation.shape.RoundedCornerShape(50)).background(p.chip).clickable {
                st.follow = !st.follow
                if (st.follow) LiveFeed.trains[t.id]?.let { x -> if (x.lat != null && x.lon != null) st.map?.ease(Point.fromLngLat(x.lon, x.lat), 12.0, 700) }
            }, contentAlignment = Alignment.Center) { Text(if (st.follow) "Following" else "Follow", style = text(14, 800), color = if (st.follow) p.accent else p.ink) }
        }
    }
}
