package app.trakz.journeys.ui

import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The site's pages in the app: the menu, boards and trains, the title that shrinks, Back. A stand-in answers as the site. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w393dp-h800dp", application = android.app.Application::class)
class PagesTest {
    @get:Rule val rule = createComposeRule()
    private val calls = mutableListOf<String>()
    private var at = "#board/CBG/dep"

    private fun text(t: String, x: Int, y: Int, size: Int = 16, w: Int = 100) = """{"t":"$t","l":1,"f":["Inter",$size,600,20,0,0,0],"col":"rgb(0,0,0)","al":"left","mw":0,"x":$x,"y":$y,"w":$w,"h":20}"""
    private fun page(lay: String, kids: String, h: Int = 3000) = """{"bg":"rgb(255,255,255)","h":$h,"w":393,"sy":0,"vh":800,"lay":"$lay","dark":false,"root":{"p":[],"x":0,"y":0,"w":393,"h":$h,"k":[$kids]}}"""
    private fun row(n: Int, t: String) = """{"p":[$n],"c":1,"bg":"rgb(255,255,255)","x":10,"y":${n * 80},"w":373,"h":70,"k":[${text(t, 20, n * 80 + 10)}]}"""
    private fun head(size: Int, h: Int, bx: Int, by: Int, bw: Int, more: String = "") = """{"p":[0],"x":0,"y":0,"w":393,"h":$h,"bg":"rgb(233,237,235)","pos":"sticky","pt":0,"ct":0,"cb":3000,$more"k":[
        {"p":[0,0],"x":16,"y":20,"w":200,"h":36,"k":[${text("14:00 to Ely", 16, if (h > 100) 20 else 12, size)}]},{"p":[0,1],"c":1,"x":$bx,"y":$by,"w":$bw,"h":44,"bg":"rgb(255,255,255)","rad":22,"k":[${text("Map", bx + 40, by + 12)}]}]}"""
    private fun now(): String {
        val p = at.split('/')
        return if (p.size > 3) page("#board:${p[1]}:${p[2]}|${p[3]}||journey||0|", head(28, 156, 16, 100, 104, """"sr":96,"alt":${head(18, 60, 337, 8, 44)},""") + "," + (1..30).joinToString(",") { row(it + 1, "Stop $it") })
        else if (p[0] == "#board") page("#board:${p[1]}:${p[2]}|||||0|", (0..100).joinToString(",") { row(it, "${p[2]} train $it") }, 8100)
        else page("${p[0]}|||||0|", row(1, "Page ${p[0]}"))
    }
    private suspend fun answer(fn: String, args: List<Any?>): String {
        calls += fn + args.joinToString(",", "(", ")")
        when (fn) {
            "pageVersion" -> return at.hashCode().toString()
            "pageGo" -> { val h = args[0] as String; val v = h.takeLast(4); if (!(h.startsWith("#board//") && at.startsWith("#board") && v in at)) at = h.replace("//", "/CBG/").replace("/./", "/CBG/") }
            "pageTap" -> if (at == "#board/CBG/dep") at += "/A1%402026-12-23"
            "pageBack" -> { val p = at.split('/'); if (p.size > 3) { at = p.take(3).joinToString("/"); return "true" }; return "false" }
        }
        return now()
    }
    @Before fun engine() { WebCalls.stand = ::answer; PageCache.pages.clear(); PageCache.scroll.clear(); PageCache.depth = 0; Nav.settings = false; Nav.webPage = null; Nav.want = null; Nav.tab = Tab.HOME; at = "#home" }
    @After fun done() { WebCalls.stand = null; Nav.tab = Tab.HOME; Nav.want = null }
    private fun waitFor(t: String) = rule.waitUntil(8_000) { rule.onAllNodesWithText(t).fetchSemanticsNodes().isNotEmpty() }
    private fun gone(t: String) = rule.waitUntil(8_000) { rule.onAllNodesWithText(t).fetchSemanticsNodes().isEmpty() }
    private var back: androidx.activity.OnBackPressedDispatcher? = null
    private fun app() = rule.setContent {
        back = androidx.activity.compose.LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
        TrakzTheme { androidx.compose.foundation.layout.Box { androidx.compose.runtime.key(Nav.tab) { if (Nav.tab == Tab.MAP) androidx.compose.material3.Text("Map tab") else PageView(Nav.tab.page!!) }
            androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.align(androidx.compose.ui.Alignment.BottomCenter)) { BottomBar() } } }
    }

    /** The menu: Planner, Departures, Arrivals, Saved, Live map, in that order; no Home. */
    @Test fun menu() {
        app()
        rule.onAllNodesWithText("Home").assertCountEquals(0)
        val xs = listOf("Planner", "Departures", "Arrivals", "Saved", "Live map").map { t ->
            rule.onNodeWithText(t).performClick(); rule.waitForIdle()
            assertEquals(t, Nav.tab.label); rule.onNodeWithText(t).fetchSemanticsNode().boundsInRoot.left
        }
        assertEquals(xs.sorted(), xs)
        rule.onNodeWithText("Arrivals").performClick(); waitFor("arr train 1")
        rule.onNodeWithText("Departures").performClick(); waitFor("dep train 1"); gone("arr train 1")
    }

    /** A train opens from the board; Back returns to the board where it was, then goes home. */
    @Test fun trainAndBack() {
        app(); rule.onNodeWithText("Departures").performClick(); waitFor("dep train 1")
        rule.onRoot().performTouchInput { swipeUp(startY = 600 * density, endY = 200 * density, durationMillis = 400) }; rule.waitForIdle()
        val y = rule.onNodeWithText("dep train 9").fetchSemanticsNode().positionInRoot.y
        rule.onNodeWithText("dep train 9").performClick(); waitFor("14:00 to Ely"); gone("dep train 9")
        rule.runOnUiThread { back!!.onBackPressed() }
        waitFor("dep train 9"); gone("14:00 to Ely")
        assertEquals(y, rule.onNodeWithText("dep train 9").fetchSemanticsNode().positionInRoot.y, 2f)
        // Departures again with a train open: the board
        rule.onNodeWithText("dep train 9").performClick(); waitFor("14:00 to Ely")
        rule.onNodeWithText("Departures").performClick(); waitFor("dep train 1"); gone("14:00 to Ely")
    }

    /** A train opened from the live map or a link goes to its own page. */
    @Test fun openAt() {
        app(); rule.runOnUiThread { Nav.board("kgx", key = "B2@2026-12-23") }
        waitFor("14:00 to Ely"); assertEquals("#board/KGX/dep/B2%402026-12-23", at)
    }

    /** Only trains near the screen are drawn, all the way down. */
    @Test fun onlyWhatShows() {
        app(); rule.onNodeWithText("Departures").performClick(); waitFor("dep train 1")
        rule.onAllNodesWithText("dep train 90").assertCountEquals(0)
        repeat(14) { rule.onRoot().performTouchInput { swipeUp(startY = 650 * density, endY = 20 * density, durationMillis = 150) } }; waitFor("dep train 99")
        rule.onAllNodesWithText("dep train 1").assertCountEquals(0)
    }

    /** The title shrinks as you scroll, and Map moves up beside it and still works. */
    @Test fun titleShrinks() {
        app(); rule.runOnUiThread { Nav.board("CBG", key = "B2@2026-12-23") }; waitFor("14:00 to Ely")
        val d = rule.density.density
        fun map() = rule.onNodeWithText("Map").fetchSemanticsNode().boundsInRoot
        fun title() = rule.onNodeWithText("14:00 to Ely").fetchSemanticsNode().boundsInRoot
        val (m0, t0) = map() to title()
        assertEquals(56f, m0.left / d, 3f)
        rule.onRoot().performTouchInput { swipeUp(startY = 600 * density, endY = 200 * density, durationMillis = 400) }; rule.waitForIdle()
        val (m1, t1) = map() to title()
        assertEquals(377f, m1.left / d, 3f); assertTrue("${m0.top} ${m1.top}", m1.top < 40 * d)
        assertEquals(18f / 28f, t1.width / t0.width, .03f)
        calls.clear()
        rule.onRoot().performTouchInput { click(Offset(350f * d, 30f * d)) }; rule.waitForIdle()
        assertTrue("$calls", calls.any { it.startsWith("pageTap([0,1])") })
    }
}
