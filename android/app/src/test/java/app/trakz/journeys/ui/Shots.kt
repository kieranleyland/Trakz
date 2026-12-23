package app.trakz.journeys.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import org.junit.Rule
import org.junit.Test

class Shots {
    @get:Rule val paparazzi = Paparazzi(deviceConfig = DeviceConfig.PIXEL_5)
    private fun row(t: String, op: String, dest: String, busy: Int = 0, word: String = "", plat: String = "4", past: Boolean = false, x: Boolean = false, live: String? = t, cls: String = "ok", bands: List<BoardBand> = emptyList(), tag: String? = null) =
        BoardRow(t + dest, "dep", t, x, if (x) null else live, cls, "train", op, "", tag, null, listOf(dest), null, null, null, null, busy, word, false, plat, false, if (x) 0 else 10, past, x, false, bands)
    private fun board(dark: Boolean) = paparazzi.snapshot {
        Look.mode = if (dark) "dark" else "light"
        TrakzTheme {
            Column(Modifier.fillMaxSize().background(P.bg)) {
                BoardTop("Cambridge", false, true, "Live", "None", {}, {}, {}, {}, {})
                Spacer(Modifier.height(12.dp))
                Notices(listOf(BoardNotice("A reduced service is currently in operation.", null, "warn"), BoardNotice("Second", null, "warn")))
                listOf(
                    row("14:57", "Greater Anglia", "London Liverpool Street", 3, "Busy", "8", past = true, tag = "Departed"),
                    row("15:10", "Greater Anglia", "Cambridge North", 1, "Quiet", "1"),
                    row("15:19", "Great Northern", "London Kings Cross", live = "15:24", cls = "warn", bands = listOf(BoardBand("note", "Points failure", true, false, null))),
                    row("15:51", "Great Northern", "London Kings Cross", x = true, plat = "2", bands = listOf(BoardBand("note", "Stop cancelled", false, false, null), BoardBand("note", "Stops altered - Points failure", true, false, null))),
                    row("18:04", "Greater Anglia", "Ely", 2, "Some seats free", "2").copy(dest = listOf("Ely", "Cambridge"), split = "Divides"),
                    row("16:20", "South Western Railway", "Exeter", 1, "Quiet", "7").copy(dest = listOf("Exeter St Davids", "Yeovil Junction"), split = "Divides"),
                    row("16:00", "CrossCountry", "Birmingham New Street", 2, "Some seats free", "6", bands = listOf(BoardBand("band", "Terminates at Leicester", false, false, null), BoardBand("band", "Fewer stops than planned", false, true, "Not calling at Ely"))),
                ).forEach { BoardCard(it, Modifier.padding(12.dp, 0.dp, 12.dp, 10.dp)) {} }
            }
        }
    }
    private fun train(file: String, dark: Boolean) = paparazzi.snapshot {
        Look.mode = if (dark) "dark" else "light"
        val tree = parseTree(javaClass.classLoader!!.getResource(file)!!.readText())!!
        TrakzTheme { TrainView(tree, {}, {}) }
    }
    private fun page(file: String) = paparazzi.snapshot {
        Look.mode = "light"
        val pg = parsePage(javaClass.classLoader!!.getResource(file)!!.readText())!!
        TrakzTheme { PageBody(pg) { _, _ -> } }
    }
    @Test fun pageStart() = page("page-start.json")
    @Test fun pageHome() = page("page-home.json")
    @Test fun pageResults() = page("page-results.json")
    @Test fun pageDetail() = page("page-detail.json")
    @Test fun pageLeginfo() = page("page-leginfo.json")
    @Test fun trainStops() = train("train-stops.json", false)
    @Test fun trainDivide() = train("train-divide.json", true)
    @Test fun trainCoaches() = train("train-coaches.json", false)
    @Test fun trainCoachesDark() = train("train-coaches.json", true)
    /** Wide digits, at the usual and a larger text size: every time on one line. */
    private fun times(scale: Float) = paparazzi.snapshot {
        Look.mode = "dark"
        val d = androidx.compose.ui.platform.LocalDensity.current
        androidx.compose.runtime.CompositionLocalProvider(androidx.compose.ui.platform.LocalDensity provides androidx.compose.ui.unit.Density(d.density, scale)) {
            TrakzTheme { Column(Modifier.fillMaxSize().background(P.bg)) {
                listOf("21:39", "22:08", "22:26", "20:00", "08:48").forEach { BoardCard(row(it, "Greater Anglia", "Norwich", 1, "Quiet", "2"), Modifier.padding(12.dp, 0.dp, 12.dp, 10.dp)) {} }
                BoardCard(row("22:39", "Greater Anglia", "Norwich", live = "Cancelled", cls = "bad"), Modifier.padding(12.dp, 0.dp)) {}
            } }
        }
    }
    @Test fun timesUsual() = times(1f)
    @Test fun timesLarge() = times(1.3f)
    @Test fun menuHome() { Nav.tab = Tab.HOME; paparazzi.snapshot { TrakzTheme { BottomBar() } } }
    @Test fun menuSaved() { Nav.tab = Tab.SAVED; paparazzi.snapshot { TrakzTheme { BottomBar() } } }
    @Test fun boardLight() = board(false)
    @Test fun boardDark() = board(true)
}
