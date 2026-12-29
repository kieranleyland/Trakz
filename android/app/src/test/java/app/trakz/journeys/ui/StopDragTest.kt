package app.trakz.journeys.ui

import androidx.compose.runtime.mutableStateOf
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

/** Two stopovers: dragging one past the other by its handle presses the site's swap; a short drag doesn't. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w393dp-h851dp", application = android.app.Application::class)
class StopDragTest {
    @get:Rule val rule = createComposeRule()
    @After fun done() = StopDrag.clear()

    private fun page(a: String, b: String): PPage {
        fun block(n: Int, y: Int, t: String) = """{"p":[0,$n],"via":$n,"x":0,"y":$y,"w":393,"h":100,"bg":"rgb(30,33,36)","k":[
            {"t":"$t","x":50,"y":${y + 20},"w":100,"h":20,"l":1,"col":"rgb(255,255,255)"},
            {"p":[0,$n,0],"drag":$n,"c":1,"x":340,"y":${y + 10},"w":44,"h":44,"k":[]}]}"""
        return parsePage("""{"bg":"rgb(0,0,0)","h":851,"w":393,"sy":0,"vh":851,"lay":"#route","root":{"p":[],"x":0,"y":0,"w":393,"h":851,"k":[${block(1, 100, a)},${block(2, 220, b)}]}}""")!!
    }

    @Test fun swaps() {
        val cur = mutableStateOf(page("Leeds", "Sheffield"))
        val calls = mutableListOf<String>()
        rule.setContent { TrakzTheme { PageBody(cur.value) { fn, args -> calls += "$fn ${args[0]}" } } }
        val d = rule.density.density
        fun top(t: String) = rule.onNodeWithText(t).fetchSemanticsNode().positionInRoot.y / d
        fun drag(fromY: Float, by: Float, up: Boolean = true) = rule.onRoot().performTouchInput {
            down(Offset(362f * d, fromY * d)); repeat(10) { moveBy(Offset(0f, by * d / 10)) }; if (up) up()
        }
        val (l0, s0) = top("Leeds") to top("Sheffield")
        drag(132f, 30f)
        rule.waitForIdle()
        assertEquals(emptyList<String>(), calls)
        assertEquals(l0, top("Leeds"), 1f)
        drag(132f, 150f)
        rule.waitForIdle()
        assertEquals(listOf("pageTap [0,1,0]"), calls)
        // Held in the new order until the site's page comes back
        assertEquals(s0, top("Leeds"), 1f); assertEquals(l0, top("Sheffield"), 1f)
        cur.value = page("Sheffield", "Leeds")
        rule.waitForIdle()
        assertEquals(s0, top("Leeds"), 1f); assertEquals(l0, top("Sheffield"), 1f)
    }
}
