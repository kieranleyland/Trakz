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

/** The site's colours (its "lists" design), light and dark. */
@Immutable
data class Palette(
    val bg: Color, val card: Color, val ink: Color, val sub: Color, val line: Color, val accent: Color, val onAccent: Color,
    val accentBg: Color, val ok: Color, val warn: Color, val late: Color, val chip: Color, val dark: Boolean,
)

val LightPalette = Palette(
    bg = Color(0xFFF3F1EC), card = Color.White, ink = Color(0xFF1A1C1E), sub = Color(0xFF5C6066), line = Color(0xFFD9D5CC),
    accent = Color(0xFF0F6B63), onAccent = Color(0xFFF3F1EC), accentBg = Color(0xFFEAF5F3), ok = Color(0xFF1B873F),
    warn = Color(0xFFA85F00), late = Color(0xFFD2281F), chip = Color(0xFFECE9E2), dark = false,
)
val DarkPalette = Palette(
    bg = Color(0xFF121416), card = Color(0xFF1E2124), ink = Color(0xFFEDEBE6), sub = Color(0xFFA4ABB2), line = Color(0xFF2E3236),
    accent = Color(0xFF7FD3C8), onAccent = Color(0xFF121416), accentBg = Color(0xFF16403C), ok = Color(0xFF86D36F),
    warn = Color(0xFFFFB35C), late = Color(0xFFFF7F7A), chip = Color(0xFF2E3236), dark = true,
)

val LocalPalette = staticCompositionLocalOf { DarkPalette }
val P: Palette @Composable get() = LocalPalette.current

@OptIn(ExperimentalTextApi::class)
private fun figtree(w: Int) = Font(R.font.figtree, FontWeight(w), variationSettings = FontVariation.Settings(FontVariation.weight(w)))
@OptIn(ExperimentalTextApi::class)
val Figtree = FontFamily(figtree(400), figtree(500), figtree(600), figtree(700), figtree(800))

fun text(size: Int, weight: Int = 500, line: Int = (size * 1.35).toInt()) =
    TextStyle(fontFamily = Figtree, fontSize = size.sp, fontWeight = FontWeight(weight), lineHeight = line.sp)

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

    val planner = icon("planner", circle(6f, 6f, 2.5f), "M8.5 6H15a3.5 3.5 0 0 1 0 7H9a3.5 3.5 0 0 0 0 7h9M15 17l3 3-3 3")
    val saved = icon("saved", "M6 3h12v18l-6-4.5L6 21z")
    val departures = icon("departures", "M12 22s7-7 7-12a7 7 0 0 0-14 0c0 5 7 12 7 12z", circle(12f, 10f, 2.5f))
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
    val open = icon("open", "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5")
}
