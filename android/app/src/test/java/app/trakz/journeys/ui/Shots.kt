package app.trakz.journeys.ui

import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import org.junit.Rule
import org.junit.Test

/** Pictures of the site's pages as the app draws them, from pages the site laid out (src/test/resources). */
class Shots {
    @get:Rule val paparazzi = Paparazzi(deviceConfig = DeviceConfig.PIXEL_5)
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
    @Test fun menuHome() { Nav.tab = Tab.HOME; paparazzi.snapshot { TrakzTheme { BottomBar() } } }
    @Test fun menuDepartures() { Nav.tab = Tab.DEPARTURES; paparazzi.snapshot { TrakzTheme { BottomBar() } } }
}
