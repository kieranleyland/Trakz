package app.trakz.journeys.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.trakz.journeys.R

/** The site's colours (its "lists" design), light and dark: the same values as style.css. */
@Immutable
data class Palette(
    val bg: Color, val card: Color, val ink: Color, val sub: Color, val line: Color, val accent: Color, val onAccent: Color,
    val accentBg: Color, val ok: Color, val warn: Color, val late: Color, val chip: Color, val dark: Boolean,
    val sub2: Color, val line2: Color, val chipBd: Color, val outline: Color, val highest: Color,
    val plat: Color, val platInk: Color, val platPast: Color, val amber: Color, val amberInk: Color, val msgInk: Color,
    val errBg: Color, val errInk: Color, val errNi: Color, val errNiInk: Color,
    val bandBg: Color, val bandInk: Color, val whyBg: Color, val onFg: Color,
    /** A train's new section where it divides or joins, and the button to it: orange. */
    val part: Color = if (dark) Color(0xFFFFA04D) else Color(0xFFC2570C), val onPart: Color = if (dark) Color(0xFF2A1500) else Color.White,
)

val LightPalette = Palette(
    bg = Color(0xFFE9EDEB), card = Color.White, ink = Color(0xFF0F1513), sub = Color(0xFF66716C), line = Color(0xFFE6EBE8),
    accent = Color(0xFF087A62), onAccent = Color.White, accentBg = Color(0xFFEEF2F0), ok = Color(0xFF087A62),
    warn = Color(0xFF8A5300), late = Color(0xFFCF2438), chip = Color(0xFFEEF2F0), dark = false,
    sub2 = Color(0xFF4B5651), line2 = Color(0xFFE6EBE8), chipBd = Color(0xFFD5DCD8), outline = Color(0xFF8D9893), highest = Color(0xFFEEF2F0),
    plat = Color(0xFFE6EBE8), platInk = Color(0xFF0F1513), platPast = Color(0xFFE6EBE8), amber = Color(0xFFFFF0C9), amberInk = Color(0xFF6B4700),
    msgInk = Color(0xFF6B4700), errBg = Color(0xFFFFE1E4), errInk = Color(0xFFCF2438), errNi = Color(0xFFCF2438), errNiInk = Color.White,
    bandBg = Color(0xFFEEF2F0), bandInk = Color(0xFF0F1513), whyBg = Color(0xFFEEF2F0), onFg = Color(0xFF087A62),
)
val DarkPalette = Palette(
    bg = Color(0xFF0A0E0D), card = Color(0xFF171D1B), ink = Color(0xFFF2F6F4), sub = Color(0xFFA9B5B0), line = Color(0xFF28312E),
    accent = Color(0xFF1AD3B1), onAccent = Color(0xFF062A22), accentBg = Color(0xFF222A27), ok = Color(0xFF1AD3B1),
    warn = Color(0xFFFFD98A), late = Color(0xFFFF8A99), chip = Color(0xFF222A27), dark = true,
    sub2 = Color(0xFFB9C4BF), line2 = Color(0xFF28312E), chipBd = Color(0xFF38433F), outline = Color(0xFF75817C), highest = Color(0xFF222A27),
    plat = Color(0xFF2C3633), platInk = Color(0xFFF2F6F4), platPast = Color(0xFF2C3633), amber = Color(0xFF3A2C0A), amberInk = Color(0xFFFFD98A),
    msgInk = Color(0xFFFFD98A), errBg = Color(0xFF4A1820), errInk = Color(0xFFFF8A99), errNi = Color(0xFFFF8A99), errNiInk = Color(0xFF3A0F16),
    bandBg = Color(0xFF222A27), bandInk = Color(0xFFF2F6F4), whyBg = Color(0xFF222A27), onFg = Color(0xFF1AD3B1),
)

val LocalPalette = staticCompositionLocalOf { DarkPalette }
val P: Palette @Composable get() = LocalPalette.current

/** Inter, as the site. The browser picks the letter shapes for the size (optical size): 14 for text, 24 for headings. */
@OptIn(ExperimentalTextApi::class)
private fun inter(w: Int, opsz: Float) = Font(R.font.inter, FontWeight(w), variationSettings = FontVariation.Settings(FontVariation.weight(w), FontVariation.Setting("opsz", opsz)))
val InterText = FontFamily(listOf(400, 500, 600, 650, 700, 750, 800).map { inter(it, 14f) })
val InterHead = FontFamily(listOf(400, 500, 600, 650, 700, 750, 800).map { inter(it, 24f) })

/** Headings: the site's --font-head. */
fun head(size: Int, weight: Int = 700, line: Int = (size * 1.35).toInt()) =
    TextStyle(fontFamily = InterHead, fontSize = size.sp, fontWeight = FontWeight(weight), lineHeight = line.sp, letterSpacing = (-0.02 * size).sp)

fun text(size: Int, weight: Int = 500, line: Int = (size * 1.35).toInt()) =
    TextStyle(fontFamily = InterText, fontSize = size.sp, fontWeight = FontWeight(weight), lineHeight = line.sp)

/** A time's style: every digit as wide as the next, as on the site, so times line up. */
fun timeText(size: Int, weight: Int, line: Int) = text(size, weight, line).copy(fontFeatureSettings = "tnum")

/** The width a time needs in this style at the phone's own text size: never less than `min` (the site's column). */
@Composable
fun timeWidth(style: TextStyle, min: androidx.compose.ui.unit.Dp): androidx.compose.ui.unit.Dp {
    val measurer = androidx.compose.ui.text.rememberTextMeasurer()
    val density = androidx.compose.ui.platform.LocalDensity.current
    return androidx.compose.runtime.remember(style, min, density) {
        with(density) { maxOf(min, (measurer.measure("00:00", style, softWrap = false, maxLines = 1).size.width + 1).toDp()) }
    }
}

@Composable
fun TrakzTheme(content: @Composable () -> Unit) {
    val dark = when (Look.mode) { "light" -> false; "dark" -> true; else -> isSystemInDarkTheme() }
    val p = if (dark) DarkPalette else LightPalette
    val scheme = (if (dark) darkColorScheme() else lightColorScheme()).copy(
        primary = p.accent, onPrimary = p.onAccent, background = p.bg, surface = p.card, onSurface = p.ink, onBackground = p.ink,
        surfaceVariant = p.chip, onSurfaceVariant = p.sub, outline = p.line, outlineVariant = p.line,
    )
    CompositionLocalProvider(LocalPalette provides p) {
        MaterialTheme(colorScheme = scheme, typography = Typography(bodyLarge = text(16), bodyMedium = text(14)), content = content)
    }
}

/** The site's icons, drawn from the same SVG paths (24 x 24, 2-wide strokes). */
object Icons {
    private fun icon(name: String, vararg paths: String, fill: Boolean = false) = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
        for (d in paths) addPath(
            PathParser().parsePathString(d).toNodes(),
            fill = if (fill) SolidColor(Color.Black) else null,
            stroke = if (fill) null else SolidColor(Color.Black), strokeLineWidth = 2f,
            strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round,
        )
    }.build()
    private fun circle(cx: Float, cy: Float, r: Float) = "M${cx - r},${cy}a$r,$r 0 1,0 ${2 * r},0a$r,$r 0 1,0 ${-2 * r},0"

    val home = icon("home", "M3 11l9-7 9 7M5 9.5V20h5v-6h4v6h5V9.5")
    val planner = icon("planner", circle(6f, 6f, 2.5f), "M8.5 6H15a3.5 3.5 0 0 1 0 7H9a3.5 3.5 0 0 0 0 7h9M15 17l3 3-3 3")
    val saved = icon("saved", "M6 3h12v18l-6-4.5L6 21z")
    val departures = icon("departures", "M12 22s7-7 7-12a7 7 0 0 0-14 0c0 5 7 12 7 12z", circle(12f, 10f, 2.5f))
    val departing = icon("departing", "M4 20h16M6 14L17 5M9.5 5H17v7.5")
    val arriving = icon("arriving", "M4 20h16M18 5L7 14M7 6.5V14h7.5")
    val map = icon("map", "M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z", "M9 4v14M15 6v14")
    val back = icon("back", "M15 6l-6 6 6 6")
    val search = icon("search", circle(11f, 11f, 6.5f), "M16 16l4.5 4.5")
    val close = icon("close", "M6 6l12 12M18 6 6 18")
    val coach = icon("coach", "M6 5h12a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z", "M3 11h18M8 5v6M16 5v6", "M8 19.5h0M16 19.5h0")
    val alert = icon("alert", circle(12f, 12f, 9f), "M12 7.5v5.5M12 16.5h0")
    val toilet = icon("toilet", "M7 3h4v8H7zM5 11h14a7 7 0 0 1-7 7h0a7 7 0 0 1-7-7zM10 18l-1 3h6l-1-3")
    val savedFill = icon("savedFill", "M6 3h12v18l-6-4.5L6 21z", fill = true)
    val swap = icon("swap", "M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4")
    val settings = icon("settings", circle(12f, 12f, 3f), "M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1")
    val cal = icon("cal", "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z", "M3 10h18M8 3v4M16 3v4")
    val funnel = icon("funnel", "M3 5h18l-7 8v6l-4 2v-8z")
    val chev = icon("chev", "M9 6l6 6-6 6")
    val chevDown = icon("chevDown", "M6 9l6 6 6-6")
    val chevLeft = icon("chevLeft", "M15 6l-6 6 6 6")
    val check = icon("check", "M5 12.5l4.5 4.5L19 7.5")
    val warnI = icon("warnI", circle(12f, 12f, 9f), "M12 7v6M12 16.5v.5")
    val info = icon("info", circle(12f, 12f, 9.5f), "M12 11v6M12 7.5v.5")
    val pencil = icon("pencil", "M4 20h4L19 9l-4-4L4 16z", "M14 6l4 4")
    val person = icon("person", circle(12f, 7f, 4f), "M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8z", fill = true)
    val train = icon("train", "M9 3h6a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4z", "M5 11h14M9 21l1.5-4M15 21l-1.5-4", circle(9f, 14f, .6f), circle(15f, 14f, .6f))
    val bus = icon("bus", "M7 3h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z", "M4 11h16M7 21v-3M17 21v-3")
    val ferry = icon("ferry", "M4 14h16l-2.5 5h-11zM7 14V9h10v5M10 9V6h4v3M2 21c2 1 4 1 5 0 1 1 3 1 5 0 1 1 3 1 5 0 1 1 3 1 5 0")
    val metro = icon("metro", "M5 19V5l7 8 7-8v14")
    val car = icon("car", "M6 5h12a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z", "M3 11h18M8 5v6M16 5v6", circle(8f, 19.5f, 1.5f), circle(16f, 19.5f, 1.5f))
    val download = icon("download", "M12 4v11M7 10.5l5 5 5-5M5 20h14")
    val open = icon("open", "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5")
}
