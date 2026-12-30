package app.trakz.journeys.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** "Update available": Download gets it, Later or a tap beside it puts it off, and each closes the sheet once. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w393dp-h851dp", application = android.app.Application::class)
class UpdateSheetTest {
    @get:Rule val rule = createComposeRule()
    @After fun done() { Updates.offer = null }

    @Test fun buttons() {
        val said = mutableListOf<String>()
        rule.setContent { TrakzTheme { Box(Modifier.fillMaxSize()) { UpdateSheet() } } }
        fun offer() { rule.runOnUiThread { Updates.show(98, 97, { said += "get" }, { said += "later" }) }; rule.waitForIdle(); rule.onNodeWithText("Build 98 · you have 97").assertIsDisplayed() }
        fun gone() { rule.waitForIdle(); rule.onNodeWithText("Update available").assertDoesNotExist() }
        rule.onNodeWithText("Update available").assertDoesNotExist()
        offer(); rule.onNodeWithText("Download").performClick(); gone()
        offer(); rule.onNodeWithText("Later").performClick(); gone()
        offer(); rule.onRoot().performTouchInput { click(Offset(100f, 100f)) }; gone()
        assertEquals(listOf("get", "later", "later"), said)
    }
}
