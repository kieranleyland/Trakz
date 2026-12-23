package app.trakz.journeys.ui

import androidx.compose.material3.Text
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.Assert.assertEquals
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** View section, tapped on the real Departures screen: the other section's page opens, and Back returns. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w393dp-h2400dp", application = android.app.Application::class)
class SectionTap {
    @get:Rule val rule = createComposeRule()

    /** Stands in for the site's engine: answers as the site does, a moment later. */
    private suspend fun answer(fn: String, args: List<Any?>): String {
        kotlinx.coroutines.delay(700)
        val crs = args.firstOrNull() as? String ?: Nav.crs
        return when (fn) {
            "board", "boardModel" -> """{"crs":"$crs","name":"$crs station","view":"dep","live":true,"rows":[{"key":"A1@2026-12-23","mode":"dep","time":"16:35","hc":"1W33","op":"SW","dest":["Weymouth"]}]}"""
            "train", "trainAt" -> if (args.any { "B2@" in it.toString() }) train("1B47 to Poole", null) else train("1W33 to Weymouth", "#board/SOU/dep/B2%402026-12-23")
            else -> "null"
        }
    }
    private fun train(title: String, link: String?): String {
        val cut = """{"t":"div","c":"db-fork db-cut plain","k":[{"t":"div","c":"db-coaches","k":[{"t":"i","c":"","k":[]}]},{"t":"div","c":"db-coaches","k":[{"t":"i","c":"off","k":[]}]},{"t":"p","c":"","k":["Part to Weymouth"]},{"t":"p","c":"part","k":["Part to Poole"]}]}"""
        val card = link?.let { ""","k2":0},{"t":"div","c":"db-divide","k":[{"t":"b","c":"db-divh","k":["Train divides"]},$cut,{"t":"div","c":"db-other db-under","k":[{"t":"a","c":"db-other-open","h":"$it","k":["View section"]}]}]}""" } ?: "}"
        return """{"t":"div","c":"","k":[{"t":"div","c":"db-head","k":[{"t":"h1","c":"","k":["$title"]}]},{"t":"ol","c":"db-calls","k":[{"t":"li","c":"","k":[{"t":"div","c":"db-stop","k":["Southampton Central"]$card]}]}]}"""
    }

    @Before fun engine() {
        WebCalls.stand = ::answer
        Nav.trainBack.clear(); Nav.trainKey = null; Nav.openTrain = null; Nav.settings = false; Nav.webPage = null
    }
    @After fun done() { WebCalls.stand = null }
    private fun waitFor(t: String) = rule.waitUntil(8_000) { rule.onAllNodesWithText(t, substring = true).fetchSemanticsNodes().isNotEmpty() }

    private fun screens() = rule.setContent { TrakzTheme { if (Nav.tab == Tab.DEPARTURES) Departures() else Text("Tab ${Nav.tab}") } }

    /** A time stays whole on one line, whatever its digits and the phone's text size. */
    private fun oneLine(scale: Float) {
        val times = listOf("21:39", "22:08", "22:26", "20:00", "00:06", "08:48")
        rule.setContent {
            androidx.compose.runtime.CompositionLocalProvider(androidx.compose.ui.platform.LocalDensity provides androidx.compose.ui.unit.Density(2.75f, scale)) {
                TrakzTheme { androidx.compose.foundation.layout.Column { times.forEach { BoardCard(BoardRow(it, "dep", it, false, it, "ok", "train", "Greater Anglia", "", null, null, listOf("Norwich"), null, null, null, null, 1, "Quiet", false, "2", false, 5, false, false, false, emptyList()), androidx.compose.ui.Modifier) {} } } }
            }
        }
        for (t in times) for (n in rule.onAllNodesWithText(t, useUnmergedTree = true).fetchSemanticsNodes().also { assertEquals(t, 2, it.size) }) {
            val out = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
            n.config[androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult].action!!(out)
            assertEquals("$t at $scale", 1, out[0].lineCount)
            val (needs, has) = out[0].getLineRight(0) to out[0].layoutInput.constraints.maxWidth
            org.junit.Assert.assertTrue("$t at $scale: needs $needs, has $has", needs > 60f && needs <= has)
        }
    }
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    @Test fun timesOnOneLine() = oneLine(1f)
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    @Test fun timesOnOneLineLargeText() = oneLine(1.5f)

    /** The menu has no Home button, and works from the home page too. */
    @Test fun menuHasNoHome() {
        Nav.tab = Tab.HOME
        rule.setContent { TrakzTheme { BottomBar() } }
        rule.onAllNodesWithText("Home").assertCountEquals(0)
        for (t in Tab.entries - Tab.HOME) { rule.onNodeWithText(t.label).performClick(); assertEquals(t, Nav.tab) }
        rule.runOnIdle { Nav.goHome() }; rule.waitForIdle(); assertEquals(Tab.HOME, Nav.tab)
    }

    @Test fun fromDepartures() {
        Nav.crs = "WAT"; Nav.tab = Tab.DEPARTURES
        screens()
        waitFor("Weymouth"); rule.onAllNodesWithText("Weymouth", substring = true)[0].performClick()
        repeat(2) { // and again after coming back
            waitFor("View section"); rule.onNodeWithText("View section").performClick()
            waitFor("1B47"); assertEquals("SOU", Nav.crs)
            rule.waitUntil(8_000) { rule.onAllNodesWithText("View section").fetchSemanticsNodes().isEmpty() }
            rule.onNodeWithContentDescription("Back", substring = true).performClick()
            waitFor("1W33 to"); assertEquals("WAT", Nav.crs)
        }
    }

    @Test fun fromAJourney() {
        Nav.crs = "KGX"; Nav.tab = Tab.PLANNER
        screens()
        repeat(2) {
            rule.runOnUiThread { Nav.fromWeb("board", "SOU@B2@2026-12-23") }
            waitFor("1B47"); assertEquals(Tab.DEPARTURES, Nav.tab)
            rule.onNodeWithContentDescription("Back", substring = true).performClick()
            waitFor("Tab PLANNER")
        }
    }

    /** The banner stays where it is while the stops scroll. */
    @Test @Config(qualifiers = "w393dp-h700dp") fun bannersStay() {
        val stops = (1..40).joinToString(",") { """{"t":"li","c":"","k":[{"t":"div","c":"db-stop","k":["Stop $it"]}]}""" }
        val tree = parseTree("""{"t":"div","c":"","k":[{"t":"div","c":"db-infotop","k":[{"t":"p","c":"db-msg","k":["Divides at Southampton Central"]}]},{"t":"ol","c":"db-calls","k":[$stops]}]}""")!!
        rule.setContent { TrakzTheme { TrainView(tree, {}, {}) } }
        val was = rule.onNodeWithTag("pinned").fetchSemanticsNode().boundsInRoot
        rule.onNodeWithTag("stops").performTouchInput { swipeUp() }
        rule.waitForIdle()
        rule.onNodeWithText("Divides at", substring = true).assertIsDisplayed()
        rule.onNodeWithText("Stop 1").assertIsNotDisplayed()
        assertEquals(was, rule.onNodeWithTag("pinned").fetchSemanticsNode().boundsInRoot)
    }

    /** The (i) on a row shows the drawing, and hides it when pressed again, without opening the train. */
    @Test fun infoShowsAndHides() {
        val row = parseBoard("""{"rows":[{"key":"A1@2026-12-23","mode":"dep","time":"16:35","dest":["Weymouth","Poole"],"split":"Divides on the way"}]}""")!!.rows[0]
        WebCalls.stand = { fn, _ -> kotlinx.coroutines.delay(300); if (fn == "splitCards") """{"t":"div","k":[{"t":"p","c":"db-splitat","k":["Southampton Central"]},{"t":"div","c":"db-divide","k":[{"t":"b","c":"db-divh","k":["Train divides"]}]}]}""" else "null" }
        var opened = false
        rule.setContent { TrakzTheme { BoardCard(row, androidx.compose.ui.Modifier) { opened = true } } }
        repeat(2) {
            rule.onNodeWithContentDescription("Show where the train changes").performClick()
            waitFor("Southampton Central"); rule.onNodeWithText("Train divides").assertIsDisplayed()
            rule.onNodeWithContentDescription("Hide where the train changes").performClick()
            rule.waitUntil(8_000) { rule.onAllNodesWithText("Train divides").fetchSemanticsNodes().isEmpty() }
        }
        assertEquals(false, opened)
    }

    /** The (i) in a train's title asks for the drawing. */
    @Test @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE) fun titleInfoTaps() {
        val tree = parseTree("""{"t":"div","c":"","k":[{"t":"header","c":"db-head jd-head","k":[{"t":"h2","c":"","k":["1W33 16:35 to Weymouth and Poole",{"t":"span","c":"bd-i","k":["i"]}]}]},{"t":"ol","c":"db-calls","k":[]}]}""")!!
        var tab = ""
        rule.setContent { TrakzTheme { TrainView(tree, {}, { tab = it }) } }
        rule.onNodeWithContentDescription("Show where the train changes", useUnmergedTree = true).performClick()
        assertEquals("split", tab)
    }
}
