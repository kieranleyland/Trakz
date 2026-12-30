package app.trakz.journeys.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The Options pop-up: over the page, its buttons work, a tap beside it presses the site's dimmed part, and it goes away. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w393dp-h851dp", application = android.app.Application::class)
class PopUpTest {
    @get:Rule val rule = createComposeRule()

    private fun page(open: Boolean): PPage {
        val pop = """,{"p":[-1,3],"pop":1,"c":1,"x":0,"y":0,"w":393,"h":851,"vy":0,"pos":"fixed","bg":"rgba(0, 0, 0, 0.5)","k":[
            {"p":[-1,3,0],"x":0,"y":500,"w":393,"h":351,"bg":"rgb(255,255,255)","rads":[28,28,0,0],"k":[
              {"t":"Options","x":28,"y":520,"w":100,"h":24,"l":1,"col":"rgb(0,0,0)"},
              {"p":[-1,3,0,1],"c":1,"x":24,"y":780,"w":345,"h":50,"bg":"rgb(0,0,0)","k":[{"t":"Accept","x":170,"y":795,"w":60,"h":20,"l":1,"col":"rgb(255,255,255)"}]},
              {"p":[-1,3,0,2],"whl":0,"syh":480,"x":100,"y":560,"w":72,"h":192,"k":[{"t":"00","x":10,"y":72,"w":40,"h":48,"l":1,"col":"rgb(0,0,0)"}]}]}]}"""
        return parsePage("""{"bg":"rgb(230,230,230)","h":851,"w":393,"sy":0,"vh":851,"lay":"#route","pop":"${if (open) "opts" else ""}","root":{"p":[],"x":0,"y":0,"w":393,"h":851,"k":[
            {"t":"Planner","x":20,"y":40,"w":100,"h":24,"l":1,"col":"rgb(0,0,0)"}${if (open) pop else ""}]}}""")!!
    }

    @Test fun opensTapsAndCloses() {
        val cur = mutableStateOf(page(false))
        val calls = mutableListOf<String>()
        val act: (String, Array<Any?>) -> Unit = { fn, a -> calls += "$fn ${a.joinToString(" ")}" }
        rule.setContent { TrakzTheme { Box(Modifier.fillMaxSize()) { PageBody(cur.value, act); PopUp(cur.value, act) } } }
        rule.onNodeWithText("Options").assertDoesNotExist()
        cur.value = page(true)
        rule.waitForIdle()
        rule.onNodeWithText("Planner").assertExists()
        val d = rule.density.density
        fun tap(x: Float, y: Float) { rule.onRoot().performTouchInput { click(Offset(x * d, y * d)) }; rule.waitForIdle() }
        tap(200f, 805f)
        tap(300f, 530f) // the panel itself: nothing
        tap(200f, 200f)
        assertEquals(listOf("pageTap [-1,3,0,1]", "pageTap [-1,3]"), calls)
        calls.clear()
        rule.onRoot().performTouchInput { down(Offset(136f * d, 700f * d)); repeat(10) { moveBy(Offset(0f, -10f * d)); advanceEventTime(40) }; advanceEventTime(400); up() }
        rule.mainClock.advanceTimeBy(1000)
        rule.waitForIdle()
        assertEquals(listOf("pageScroll [-1,3,0,2] 96"), calls)
        cur.value = page(false)
        rule.waitForIdle()
        rule.onNodeWithText("Options").assertDoesNotExist()
    }
}
