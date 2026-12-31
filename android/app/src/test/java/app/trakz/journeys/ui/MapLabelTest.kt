package app.trakz.journeys.ui

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Test

/** The live map's train labels say what the website's do (test/maplabel.test.js has the same cases). */
class MapLabelTest {
    private val names = mapOf("YRK" to "York", "NCL" to "Newcastle", "EDB" to "Edinburgh")
    private val entry = """["KGX","EDB",["YRK",616,"9","NCL",675,"3","EDB",770,""]]"""
    private fun at(h: Int, m: Int = 0) = (h * 60 + m) * 60_000L
    private fun say(now: Long, late: Int? = 0, loc: String? = null, prec: String? = null, x: Boolean = false, e: String? = entry): List<String> {
        val t = LiveTrain("a", "1S08", 0.0, 0.0, prec, loc, null, late, x, "C1", "1970-01-01", true)
        val l = MapLabels.label(t, e?.let { JSONArray(it) }, 0L, now) { names[it] ?: it }
        return listOf(l.ends, l.next + l.late)
    }
    @Test fun next() {
        assertEquals(listOf("1S08 KGX–EDB", "York 10:16 · Pl. 9"), say(at(9)))
        assertEquals(listOf("1S08 KGX–EDB", "Newcastle 11:15 · Pl. 3"), say(at(10, 20)))
        assertEquals("York 10:16 · Pl. 9 · 7 late", say(at(10, 20), late = 7)[1])
        assertEquals("Edinburgh 12:50", say(at(12))[1])
        assertEquals("", say(at(13))[1])
        assertEquals("Cancelled", say(at(9), x = true)[1])
        assertEquals(listOf("1S08", ""), say(0, e = null))
    }
    @Test fun position() {
        assertEquals("Newcastle 11:15 · Pl. 3", say(at(12), loc = "York", prec = "berth")[1])
        assertEquals("Newcastle 11:15 · Pl. 3", say(at(10), loc = "Newcastle", prec = "berth")[1])
        assertEquals("York 10:16 · Pl. 9", say(at(9), loc = "Newcastle", prec = "approx")[1])
        assertEquals("Newcastle 11:15 · Pl. 3", say(at(9), loc = "York – Newcastle", prec = "estimated")[1])
    }
    @Test fun divides() {
        val e = """["EUS","INV",["EDB",260,"","INV",525,""],[260,"ABD","FTW"]]"""
        assertEquals("1S08 EUS–INV/ABD/FTW", say(at(3), e = e)[0])
        assertEquals("1S08 EUS–INV", say(at(5), e = e)[0])
    }
    @Test fun day() = assertEquals("2026-12-31", MapLabels.day(1798700756000))
}
