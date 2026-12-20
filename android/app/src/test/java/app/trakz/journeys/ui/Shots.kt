package app.trakz.journeys.ui

import androidx.compose.material3.Text
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import org.junit.Rule
import org.junit.Test

class Shots {
    @get:Rule val paparazzi = Paparazzi(deviceConfig = DeviceConfig.PIXEL_5)
    @Test fun hello() { paparazzi.snapshot { TrakzTheme { Text("Hello", style = text(20, 700)) } } }
}
