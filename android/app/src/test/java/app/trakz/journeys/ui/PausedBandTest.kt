package app.trakz.journeys.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import org.junit.Rule
import org.junit.Test

/** The live map's "positions paused" banner draws in light and dark. */
class PausedBandTest {
    @get:Rule val paparazzi = Paparazzi(deviceConfig = DeviceConfig.PIXEL_5)
    private fun shot(mode: String) {
        paparazzi.snapshot("paused-$mode") {
            Look.mode = mode
            TrakzTheme { Column(Modifier.background(P.bg).padding(12.dp)) { PausedBand(1798697306070); PausedBand(0) } }
        }
    }
    @Test fun light() = shot("light")
    @Test fun dark() = shot("dark")
}
