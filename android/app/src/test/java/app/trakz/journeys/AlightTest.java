package app.trakz.journeys;

import static org.junit.Assert.assertEquals;
import org.json.JSONObject;
import org.junit.Test;

/** Where to Alight in the app's notifications says what the website's do (journeys/test/alerts.test.js). */
public class AlightTest {
    private static String say(String doors, String exits, String plat) throws Exception {
        Track.Leg l = new Track.Leg();
        l.arrPlat = plat; l.doors = new JSONObject(doors); l.exits = new JSONObject(exits);
        return l.exit();
    }
    @Test public void wording() throws Exception {
        assertEquals("Where to Alight: Front, doors open on the left", say("{\"9\":\"left\"}", "{\"9\":\"front\"}", "9"));
        assertEquals("Doors open on the right", say("{\"9A\":\"right\"}", "{}", "9a"));
        assertEquals("Where to Alight: Middle and rear", say("{}", "{\"9\":\"middle and rear\"}", "9"));
        assertEquals("", say("{\"9\":\"left\"}", "{\"9\":\"front\"}", "4"));
    }
}
