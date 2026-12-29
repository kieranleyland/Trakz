package app.trakz.journeys.ui

import android.graphics.Color as AColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mapbox.maps.extension.style.layers.properties.generated.IconTextFit
import com.mapbox.maps.extension.style.sources.getSourceAs
import com.mapbox.maps.extension.style.sources.generated.GeoJsonSource
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import com.mapbox.common.MapboxOptions
import com.mapbox.geojson.Feature
import com.mapbox.geojson.FeatureCollection
import com.mapbox.geojson.LineString
import com.mapbox.geojson.Point
import com.mapbox.maps.CameraOptions
import com.mapbox.maps.EdgeInsets
import com.mapbox.maps.MapView
import com.mapbox.maps.Style
import com.mapbox.maps.extension.style.expressions.generated.Expression
import com.mapbox.maps.extension.style.layers.addLayer
import com.mapbox.maps.extension.style.layers.generated.circleLayer
import com.mapbox.maps.extension.style.layers.generated.lineLayer
import com.mapbox.maps.extension.style.layers.generated.symbolLayer
import com.mapbox.maps.extension.style.layers.properties.generated.LineCap
import com.mapbox.maps.extension.style.layers.properties.generated.LineJoin
import com.mapbox.maps.extension.style.layers.properties.generated.TextAnchor
import com.mapbox.maps.extension.style.sources.addSource
import com.mapbox.maps.extension.style.sources.generated.geoJsonSource
import com.mapbox.maps.plugin.compass.compass
import com.mapbox.maps.plugin.gestures.gestures
import com.mapbox.maps.plugin.scalebar.scalebar
import org.json.JSONArray
import org.json.JSONObject

/** The journey's map in the page's map slot: the site's lines and stops, drawn by Mapbox natively. */
@Composable
fun PageMap(key: String, modifier: Modifier, noteStart: androidx.compose.ui.unit.Dp = 12.dp) {
    val ctx = LocalContext.current
    val p = P
    var token by remember { mutableStateOf(MapToken.cached(ctx)) }
    LaunchedEffect(Unit) { MapToken.fetch(ctx)?.let { if (it != token) token = it } }
    val view = remember(token) { token?.let { MapboxOptions.accessToken = it; MapView(ctx) } } ?: return
    DisposableEffect(view) { onDispose { view.onDestroy() } }
    var ready by remember { mutableStateOf<Style?>(null) }
    var note by remember { mutableStateOf("") }
    LaunchedEffect(view, key, p.dark) {
        val data = runCatching { WebCalls.call("pageMap", timeoutMs = 15_000) }.getOrNull()?.takeIf { it != "null" } ?: return@LaunchedEffect
        val sp = runCatching { JSONObject(data) }.getOrNull() ?: return@LaunchedEffect
        view.compass.enabled = false
        view.scalebar.enabled = false
        view.gestures.rotateEnabled = false
        view.gestures.pitchEnabled = false
        val map = view.mapboxMap
        map.loadStyle(if (p.dark) Style.DARK else Style.LIGHT) { style -> draw(style, sp, p.dark, view); ready = style }
    }
    // The train's live position, as the site's map: asked every 20 s while the map shows
    LaunchedEffect(ready) {
        val style = ready ?: return@LaunchedEffect
        while (true) {
            val js = runCatching { WebCalls.call("pageTrain", timeoutMs = 15_000) }.getOrNull()
            val t = js?.takeIf { it != "null" }?.let { runCatching { JSONObject(it) }.getOrNull() }
            if (t != null && t.has("note")) { note = t.optString("note"); train(style, t) }
            kotlinx.coroutines.delay(20_000)
        }
    }
    androidx.compose.foundation.layout.Box(modifier) {
        AndroidView({ view }, Modifier.fillMaxSize())
        if (note.isNotEmpty()) androidx.compose.material3.Text(
            note, Modifier.padding(start = noteStart, top = 12.dp, end = 56.dp).shadow(4.dp, androidx.compose.foundation.shape.RoundedCornerShape(14.dp)).background(p.card, androidx.compose.foundation.shape.RoundedCornerShape(14.dp)).padding(horizontal = 10.dp, vertical = 6.dp),
            color = p.ink, fontFamily = InterText, fontWeight = androidx.compose.ui.text.font.FontWeight(600), fontSize = 12.sp, lineHeight = 16.sp,
        )
    }
}

private fun pt(a: JSONArray?): Point? = a?.let { if (it.length() >= 2) Point.fromLngLat(it.optDouble(0), it.optDouble(1)) else null }

private fun draw(style: Style, sp: JSONObject, dark: Boolean, view: MapView) {
    val lines = sp.optJSONArray("lines") ?: JSONArray()
    val all = ArrayList<Point>()
    val feats = (0 until lines.length()).mapNotNull { i ->
        val l = lines.optJSONObject(i) ?: return@mapNotNull null
        val c = l.optJSONArray("coords") ?: return@mapNotNull null
        val pts = (0 until c.length()).mapNotNull { pt(c.optJSONArray(it)) }
        if (pts.size < 2) return@mapNotNull null
        if (l.optString("kind") != "other") all += pts
        Feature.fromGeometry(LineString.fromLngLats(pts)).also { it.addStringProperty("kind", l.optString("kind")) }
    }
    val stops = sp.optJSONArray("stops") ?: JSONArray()
    val sf = (0 until stops.length()).mapNotNull { i ->
        val s = stops.optJSONObject(i) ?: return@mapNotNull null
        val at = pt(s.optJSONArray("ll")) ?: return@mapNotNull null
        all += at
        Feature.fromGeometry(at).also {
            it.addStringProperty("role", s.optString("role"))
            // Connections labelled as on the site: the station, then times, platform, train and the change
            val rows = s.optJSONArray("rows")?.let { r -> (0 until r.length()).map { r.optString(it) } }.orEmpty()
            it.addStringProperty("name", (listOf(s.optString("name")) + rows).joinToString("\n"))
        }
    }
    val accent = runCatching { AColor.parseColor(sp.optString("accent")) }.getOrDefault(AColor.parseColor("#0F6B63"))
    val muted = runCatching { AColor.parseColor(sp.optString("muted")) }.getOrDefault(AColor.parseColor("#8A93A3"))
    val casing = if (dark) AColor.parseColor("#0b0d12") else AColor.WHITE
    val kind = { k: String -> Expression.eq(Expression.get("kind"), Expression.literal(k)) }
    style.addSource(geoJsonSource("pm-lines") { featureCollection(FeatureCollection.fromFeatures(feats)) })
    style.addSource(geoJsonSource("pm-stops") { featureCollection(FeatureCollection.fromFeatures(sf)) })
    style.addLayer(lineLayer("pm-other", "pm-lines") { filter(kind("other")); lineColor(muted); lineWidth(3.0); lineOpacity(0.8); lineCap(LineCap.ROUND); lineJoin(LineJoin.ROUND) })
    style.addLayer(lineLayer("pm-link", "pm-lines") { filter(kind("link")); lineColor(muted); lineWidth(3.0); lineDasharray(listOf(1.0, 1.6)); lineCap(LineCap.ROUND) })
    style.addLayer(lineLayer("pm-casing", "pm-lines") { filter(kind("mine")); lineColor(casing); lineWidth(9.0); lineCap(LineCap.ROUND); lineJoin(LineJoin.ROUND) })
    style.addLayer(lineLayer("pm-mine", "pm-lines") { filter(kind("mine")); lineColor(accent); lineWidth(5.0); lineCap(LineCap.ROUND); lineJoin(LineJoin.ROUND) })
    val stopRole = Expression.eq(Expression.get("role"), Expression.literal("stop"))
    style.addLayer(circleLayer("pm-stops", "pm-stops") {
        circleRadius(Expression.switchCase(stopRole, Expression.literal(3.5), Expression.literal(6.0)))
        circleColor(casing); circleStrokeColor(Expression.switchCase(stopRole, Expression.color(muted), Expression.color(accent)))
        circleStrokeWidth(Expression.switchCase(stopRole, Expression.literal(1.5), Expression.literal(3.0)))
    })
    style.addLayer(symbolLayer("pm-names", "pm-stops") {
        filter(Expression.neq(Expression.get("role"), Expression.literal("stop")))
        textField(Expression.get("name")); textSize(12.0); textJustify(com.mapbox.maps.extension.style.layers.properties.generated.TextJustify.CENTER); textMaxWidth(14.0); textAnchor(TextAnchor.TOP); textOffset(listOf(0.0, 0.9))
        textColor(if (dark) AColor.WHITE else AColor.parseColor("#1A1C1E")); textHaloColor(casing); textHaloWidth(1.5)
    })
    if (all.isNotEmpty()) {
        val d = view.resources.displayMetrics.density.toDouble() * 32
        view.mapboxMap.cameraForCoordinates(all, CameraOptions.Builder().build(), EdgeInsets(d, d, d, d), null, null) { cam -> view.mapboxMap.setCamera(cam) }
    }
}

/** The train's box with its headcode, in the site's colours (green, red when late, grey when only reported). */
private fun train(style: Style, t: JSONObject) {
    val ll = pt(t.optJSONArray("ll"))
    val fc = if (ll == null) FeatureCollection.fromFeatures(emptyList()) else FeatureCollection.fromFeature(Feature.fromGeometry(ll).also {
        it.addStringProperty("label", t.optString("label"))
        it.addStringProperty("look", if (t.optBoolean("stale")) "stale" else if (t.optBoolean("late")) "late" else "ok")
    })
    val src = style.getSourceAs<GeoJsonSource>("pm-train")
    if (src != null) { src.featureCollection(fc); return }
    val card = runCatching { AColor.parseColor(t.optString("card")) }.getOrDefault(AColor.WHITE)
    fun box(fill: Int): android.graphics.Bitmap {
        val n = 36
        val b = android.graphics.Bitmap.createBitmap(n, n, android.graphics.Bitmap.Config.ARGB_8888)
        val c = android.graphics.Canvas(b)
        c.drawColor(card)
        c.drawRect(6f, 6f, n - 6f, n - 6f, android.graphics.Paint().also { it.color = fill })
        return b
    }
    style.addImage("pm-ok", box(runCatching { AColor.parseColor(t.optString("ok")) }.getOrDefault(AColor.parseColor("#1B873F"))))
    style.addImage("pm-late", box(runCatching { AColor.parseColor(t.optString("lateCol")) }.getOrDefault(AColor.parseColor("#D2281F"))))
    style.addImage("pm-stale", box(AColor.parseColor("#8A8F96")))
    style.addSource(geoJsonSource("pm-train") { featureCollection(fc) })
    style.addLayer(symbolLayer("pm-train", "pm-train") {
        iconImage(Expression.concat(Expression.literal("pm-"), Expression.get("look")))
        iconTextFit(IconTextFit.BOTH); iconTextFitPadding(listOf(9.0, 11.0, 9.0, 11.0))
        iconAllowOverlap(true); textAllowOverlap(true)
        textField(Expression.get("label")); textSize(12.0); textColor(AColor.WHITE)
        textFont(listOf("DIN Pro Bold", "Arial Unicode MS Bold"))
    })
}
