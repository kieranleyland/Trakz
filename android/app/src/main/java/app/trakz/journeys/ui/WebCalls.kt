package app.trakz.journeys.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Questions for the website's own engine (the journey planner, saved journeys), so the app's screens give the
 * same answers as the site. The site answers through the bridge's reply(id, json).
 */
object WebCalls {
    private val waiting = ConcurrentHashMap<String, CompletableDeferred<String>>()
    private val ids = AtomicInteger()

    @JvmStatic fun resolve(id: String?, json: String?) { waiting.remove(id ?: return)?.complete(json ?: "null") }

    /** Tests answer in the site's place. */
    internal var stand: (suspend (String, List<Any?>) -> String)? = null

    /** Calls trakzApp's fn with these arguments (as JSON) and returns its answer (JSON text). */
    suspend fun call(fn: String, vararg args: Any?, timeoutMs: Long = 60_000): String {
        stand?.let { return it(fn, args.toList()) }
        val web = Nav.web ?: error("The app isn't ready yet")
        val id = "c${ids.incrementAndGet()}"
        val d = CompletableDeferred<String>()
        waiting[id] = d
        val argJson = JSONArray(args.map { it ?: JSONObject.NULL }).toString()
        try {
            return withTimeout(timeoutMs) {
                // The site may still be starting: wait until its planner is there
                while (true) {
                    val ready = CompletableDeferred<Boolean>()
                    withContext(Dispatchers.Main) { web.evaluateJavascript("!!window.trakzApp") { ready.complete(it == "true") } }
                    if (ready.await()) break
                    delay(300)
                }
                withContext(Dispatchers.Main) { web.evaluateJavascript("window.trakzApp.run(${JSONObject.quote(id)}, ${JSONObject.quote(fn)}, $argJson)", null) }
                d.await()
            }
        } finally { waiting.remove(id) }
    }
}
