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
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.Point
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
    private fun apply(m: JSONObject) {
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
/** The square tag behind a headcode, as the website's (a soft shadow under it). */
private fun tagBitmap(colour: Int): Bitmap {
    val b = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888).apply { density = 320 }
    val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = colour; setShadowLayer(5f, 0f, 1f, android.graphics.Color.argb(56, 0, 0, 0)) }
    ACanvas(b).drawRect(6f, 5f, 58f, 57f, p)
    return b
}

private class MapState {
    var map: MapLibreMap? = null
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
    val view = remember {
        MapLibre.getInstance(ctx)
        MapView(ctx).apply { onCreate(null) }
    }
    // The map view follows the screen's lifecycle; the live feed runs while the map is showing
    DisposableEffect(owner) {
        val obs = LifecycleEventObserver { _, e ->
            when (e) {
                Lifecycle.Event.ON_START -> view.onStart()
                Lifecycle.Event.ON_RESUME -> view.onResume()
                Lifecycle.Event.ON_PAUSE -> view.onPause()
                Lifecycle.Event.ON_STOP -> view.onStop()
                else -> {}
            }
        }
        owner.lifecycle.addObserver(obs)
        if (owner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) { view.onStart(); view.onResume() }
        LiveFeed.start()
        onDispose { owner.lifecycle.removeObserver(obs); LiveFeed.stop(); view.onPause(); view.onStop(); view.onDestroy() }
    }
    val styleUrl = if (p.dark) "https://tiles.openfreemap.org/styles/dark" else "https://tiles.openfreemap.org/styles/positron"
    LaunchedEffect(styleUrl) {
        view.getMapAsync { map ->
            st.map = map
            map.uiSettings.isCompassEnabled = false
            map.uiSettings.isRotateGesturesEnabled = false
            map.uiSettings.isTiltGesturesEnabled = false
            map.uiSettings.setAttributionMargins(16, 0, 0, 16)
            map.uiSettings.setLogoMargins(16, 0, 0, 16)
            if (map.cameraPosition.zoom < 1) map.cameraPosition = CameraPosition.Builder().target(LatLng(53.8, -2.4)).zoom(5.0).build()
            map.setStyle(Style.Builder().fromUri(styleUrl)) { style ->
                st.style = style
                setUp(style, p, ctx)
                tick++
            }
            map.addOnMapClickListener { ll ->
                val pt = map.projection.toScreenLocation(ll)
                val r = 28f
                val hit = map.queryRenderedFeatures(RectF(pt.x - r, pt.y - r, pt.x + r, pt.y + r), "trains", "tags").firstOrNull()
                if (hit != null) {
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    st.selected = hit.getStringProperty("id"); st.follow = false; tick++
                    return@addOnMapClickListener true
                }
                val stn = map.queryRenderedFeatures(RectF(pt.x - r, pt.y - r, pt.x + r, pt.y + r), "stations", "station-names").firstOrNull()
                if (stn != null) { Nav.crs = stn.getStringProperty("crs"); Nav.go(Tab.DEPARTURES); return@addOnMapClickListener true }
                if (st.selected != null) { st.selected = null; st.follow = false; tick++ }
                false
            }
            map.addOnCameraMoveStartedListener { reason -> if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) st.follow = false }
        }
    }
    // Stations from the site's list (tap one for its departures)
    LaunchedEffect(tick > 0) {
        if (tick == 0) return@LaunchedEffect
        val list = Api.stations(ctx).filter { !it.lat.isNaN() }
        (st.style?.getSource("stations") as? GeoJsonSource)?.setGeoJson(FeatureCollection.fromFeatures(list.map {
            Feature.fromGeometry(Point.fromLngLat(it.lon, it.lat)).apply { addStringProperty("crs", it.crs); addStringProperty("name", it.name) }
        }))
    }
    // A train opened from elsewhere (a journey's "This train on the live map")
    LaunchedEffect(Nav.mapFocus, LiveFeed.version > 0) {
        val k = Nav.mapFocus ?: return@LaunchedEffect
        val t = LiveFeed.trains.values.firstOrNull { "${it.uid}@${it.runDate}" == k } ?: return@LaunchedEffect
        st.selected = t.id; st.follow = true; Nav.mapFocus = null; tick++
    }
    // Redraw the trains when the feed changes (at most once a second)
    LaunchedEffect(Unit) {
        var seen = -1; var seenTick = -1
        while (true) {
            if (LiveFeed.version != seen || tick != seenTick) {
                seen = LiveFeed.version; seenTick = tick
                val src = st.style?.getSource("trains") as? GeoJsonSource
                if (src != null) {
                    val feats = withContext(Dispatchers.Default) {
                        LiveFeed.trains.values.filter { it.lat != null && it.lon != null && it.precision != "none" }.map { t ->
                            Feature.fromGeometry(Point.fromLngLat(t.lon!!, t.lat!!)).apply {
                                addStringProperty("id", t.id); addStringProperty("descr", t.descr); addStringProperty("color", punctColour(t))
                                addNumberProperty("hd", t.heading ?: -1.0); addBooleanProperty("sel", t.id == st.selected)
                            }
                        }
                    }
                    src.setGeoJson(FeatureCollection.fromFeatures(feats))
                    st.style?.getLayer("sel")?.let { (it as CircleLayer).setFilter(Expression.eq(Expression.get("id"), Expression.literal(st.selected ?: ""))) }
                    st.style?.getLayer("trains")?.setProperties(trainSize(st.selected ?: ""))
                    if (st.follow) LiveFeed.trains[st.selected]?.let { t -> if (t.lat != null && t.lon != null) st.map?.easeCamera(CameraUpdateFactory.newLatLng(LatLng(t.lat, t.lon)), 900) }
                }
            }
            delay(1000)
        }
    }
    val locate = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { r -> if (r.values.any { it }) findMe(ctx, st) }

    Column(Modifier.fillMaxSize().background(p.bg)) {
        Row(Modifier.fillMaxWidth().background(p.card).padding(16.dp, 12.dp, 16.dp, 10.dp), verticalAlignment = Alignment.CenterVertically) {
            IconBtn(Icons.back, "Back to home") { Nav.goHome() }
            Spacer(Modifier.width(4.dp))
            Box(Modifier.height(44.dp).weight(1f), contentAlignment = Alignment.CenterStart) {
                Text("Live map", style = text(20, 800), color = p.ink, modifier = Modifier.padding(start = 4.dp))
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            AndroidView(factory = { view }, modifier = Modifier.fillMaxSize())
            // Zoom and your location: square buttons as the site's maps
            Column(Modifier.align(Alignment.TopEnd).padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Column(Modifier.background(p.card)) {
                    CtrlBtn("+", "Zoom in") { st.map?.animateCamera(CameraUpdateFactory.zoomIn(), 250) }
                    Box(Modifier.width(40.dp).height(1.dp).background(p.line))
                    CtrlBtn("−", "Zoom out") { st.map?.animateCamera(CameraUpdateFactory.zoomOut(), 250) }
                }
                Box(Modifier.background(p.card)) {
                    CtrlBtn("◎", "Your location") {
                        if (ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                            ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) findMe(ctx, st)
                        else locate.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
                    }
                }
            }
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

@Composable
private fun CtrlBtn(t: String, label: String, onClick: () -> Unit) {
    Box(Modifier.size(40.dp).clickable(onClickLabel = label, onClick = onClick), contentAlignment = Alignment.Center) {
        Text(t, style = text(22, 600, 24), color = P.ink)
    }
}

/** Arrow size by zoom, as the website's: the selected train larger. */
private fun trainSize(sel: String): org.maplibre.android.style.layers.PropertyValue<Expression> {
    fun pick(on: Float, off: Float) = Expression.switchCase(Expression.eq(Expression.get("id"), Expression.literal(sel)), Expression.literal(on), Expression.literal(off))
    return PropertyFactory.iconSize(Expression.interpolate(Expression.linear(), Expression.zoom(),
        Expression.stop(5, pick(1f, .62f)), Expression.stop(9, pick(1.3f, .9f)), Expression.stop(13, pick(1.5f, 1.15f))))
}

private fun setUp(style: Style, p: Palette, ctx: Context) {
    style.addImage("arrow", arrowBitmap(), true)
    style.addImage("dot", dotBitmap(), true)
    style.addImage("tag", tagBitmap(p.card.toArgb()))
    style.addSource(GeoJsonSource("stations"))
    style.addSource(GeoJsonSource("trains"))
    style.addSource(GeoJsonSource("me"))
    val font = arrayOf("Noto Sans Bold")
    style.addLayer(CircleLayer("stations", "stations").withProperties(
        PropertyFactory.circleRadius(4f), PropertyFactory.circleColor(p.card.toArgb()),
        PropertyFactory.circleStrokeColor(p.sub.toArgb()), PropertyFactory.circleStrokeWidth(2f),
    ).apply { minZoom = 10f })
    style.addLayer(SymbolLayer("station-names", "stations").withProperties(
        PropertyFactory.textField(Expression.get("name")), PropertyFactory.textFont(font), PropertyFactory.textSize(12f),
        PropertyFactory.textColor(p.ink.toArgb()), PropertyFactory.textHaloColor(p.bg.toArgb()), PropertyFactory.textHaloWidth(1.5f),
        PropertyFactory.textOffset(arrayOf(0f, 1.1f)), PropertyFactory.textAnchor(Property.TEXT_ANCHOR_TOP),
    ).apply { minZoom = 12f })
    // The selected train: a ring under it
    style.addLayer(CircleLayer("sel", "trains").withProperties(
        PropertyFactory.circleRadius(16f), PropertyFactory.circleColor(p.accent.copy(alpha = .2f).toArgb()),
        PropertyFactory.circleStrokeColor(p.accent.toArgb()), PropertyFactory.circleStrokeWidth(2f),
    ).withFilter(Expression.eq(Expression.get("id"), Expression.literal(""))))
    // Trains: arrows the way they're going, coloured by punctuality (a dot when the direction isn't known)
    style.addLayer(SymbolLayer("trains", "trains").withProperties(
        PropertyFactory.iconImage(Expression.switchCase(Expression.gte(Expression.get("hd"), Expression.literal(0)), Expression.literal("arrow"), Expression.literal("dot"))),
        PropertyFactory.iconRotate(Expression.max(Expression.get("hd"), Expression.literal(0))),
        PropertyFactory.iconRotationAlignment(Property.ICON_ROTATION_ALIGNMENT_MAP),
        PropertyFactory.iconColor(Expression.toColor(Expression.get("color"))),
        PropertyFactory.iconHaloColor(android.graphics.Color.parseColor(if (p.dark) "#f1f3f5" else "#1d1b20")), PropertyFactory.iconHaloWidth(1.6f),
        trainSize(""),
        PropertyFactory.iconAllowOverlap(true), PropertyFactory.iconIgnorePlacement(true),
    ))
    // Zoomed in: each train's headcode on a square tag beside it
    style.addLayer(SymbolLayer("tags", "trains").withProperties(
        PropertyFactory.textField(Expression.get("descr")), PropertyFactory.textFont(font), PropertyFactory.textSize(12f),
        PropertyFactory.textColor(android.graphics.Color.parseColor(if (p.dark) "#edebe6" else "#1a1c1e")), PropertyFactory.textAnchor(Property.TEXT_ANCHOR_LEFT),
        PropertyFactory.textJustify(Property.TEXT_JUSTIFY_LEFT), PropertyFactory.textOffset(arrayOf(1.6f, 0f)),
        PropertyFactory.iconImage("tag"), PropertyFactory.iconAnchor(Property.ICON_ANCHOR_LEFT), PropertyFactory.iconTextFit(Property.ICON_TEXT_FIT_BOTH),
        PropertyFactory.iconTextFitPadding(arrayOf(5f, 9f, 6f, 9f)),
    ).apply { minZoom = 9f })
    style.addLayer(CircleLayer("me", "me").withProperties(
        PropertyFactory.circleRadius(7f), PropertyFactory.circleColor(android.graphics.Color.parseColor("#1a73e8")),
        PropertyFactory.circleStrokeColor(android.graphics.Color.WHITE), PropertyFactory.circleStrokeWidth(2.5f),
    ))
}

@SuppressLint("MissingPermission")
private fun findMe(ctx: Context, st: MapState) {
    val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    fun show(l: Location) {
        st.me = l
        (st.style?.getSource("me") as? GeoJsonSource)?.setGeoJson(Feature.fromGeometry(Point.fromLngLat(l.longitude, l.latitude)))
        st.map?.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(l.latitude, l.longitude), 12.0), 700)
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
    Column(Modifier.padding(12.dp).widthIn(max = 420.dp).fillMaxWidth().background(p.card).padding(16.dp, 14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(listOfNotNull(t.descr, info?.optString("dest")?.takeIf { it.isNotEmpty() }?.let { "to $it" }).joinToString(" "),
                style = text(17, 800), color = p.ink, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            val cars = info?.optInt("coaches") ?: 0
            if (cars > 0) Row(Modifier.padding(start = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("$cars", style = text(13, 700), color = p.sub)
                Icon(Icons.coach, "$cars coaches", tint = p.sub, modifier = Modifier.padding(start = 3.dp).size(16.dp))
            }
            chip?.let { (w, c) ->
                Box(Modifier.padding(start = 8.dp).background(c).padding(horizontal = 7.dp, vertical = 2.dp)) {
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
            Box(Modifier.weight(1f).height(40.dp).background(p.accent).clickable(enabled = next != null) {
                val n = next ?: return@clickable
                Nav.crs = n.optString("crs")
                if (n.optBoolean("last")) Nav.webArrivals(n.optString("crs"))
                else { Nav.wantStd = hm(n.optLong("depW")); Nav.go(Tab.DEPARTURES) }
            }, contentAlignment = Alignment.Center) { Text("Times and coaches", style = text(14, 800), color = p.onAccent) }
            Box(Modifier.weight(1f).height(40.dp).border(1.dp, if (st.follow) p.accent else p.line).clickable {
                st.follow = !st.follow
                if (st.follow) LiveFeed.trains[t.id]?.let { x -> if (x.lat != null && x.lon != null) st.map?.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(x.lat, x.lon), 12.0), 700) }
            }, contentAlignment = Alignment.Center) { Text(if (st.follow) "Following" else "Follow", style = text(14, 800), color = if (st.follow) p.accent else p.ink) }
        }
    }
}
