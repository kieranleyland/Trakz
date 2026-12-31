package app.trakz.journeys;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/**
 * A saved journey and where it stands: live times for each train from National Rail's departure board (the same
 * board the website reads), the changes you can or can't make, and what to tell you. Times are UK clock time
 * written as milliseconds, like the website's ("wall" times).
 */
final class Track {
    static final long MIN = 60_000;
    static final String API = "https://trakz.pages.dev";

    static final class Leg {
        boolean tube, stay;
        String from, to, fromName, toName, hc, dest, op, line, plat, arrPlat;
        long depW, arrW;
        // Live, from the board (only what the board says: nothing is guessed)
        boolean known, depX, arrX, delayed, departed, arrived;
        int depLate, arrLate;
        String livePlat = "", reason = "";
        // Which side the doors open at the stop you get off, by platform (worked out by the site from OpenStreetMap)
        JSONObject doors = new JSONObject();

        JSONObject exits = new JSONObject();

        /** "Where to Alight: Front, doors open on the left" for the platform you're arriving at, only what's known (as the site's alertcore.js). */
        String exit() {
            String p = arrPlat == null ? "" : arrPlat.trim().toUpperCase(Locale.UK);
            String w = doors.optString(p, ""), x = exits.optString(p, "");
            String d = w.equals("either") || w.isEmpty() ? "" : "doors open on the " + w;
            if (x.isEmpty()) return d.isEmpty() ? "" : "D" + d.substring(1);
            return "Where to Alight: " + Character.toUpperCase(x.charAt(0)) + x.substring(1) + (d.isEmpty() ? "" : ", " + d);
        }

        String train() { return name() + " to " + dest; }
        /** Operator and headcode, as notifications name the train ("East Midlands Railway 1F35"). */
        String name() { return op == null || op.isEmpty() ? hc : hc == null || hc.isEmpty() ? op : op + " " + hc; }
        String platNow() { return !livePlat.isEmpty() ? livePlat : plat; }
        boolean x() { return depX || arrX; }
        long expDep() { return tube ? depW : depW + depLate * MIN; }
        long expArr() { return tube ? arrW : arrW + arrLate * MIN; }
    }

    static final class Trip {
        String key;
        long depW, arrW;
        final List<Leg> legs = new ArrayList<>();

        Leg firstTrain() { for (Leg l : legs) if (!l.tube) return l; return legs.get(0); }
        String fromName() { return legs.get(0).fromName; }
        String toName() { return legs.get(legs.size() - 1).toName; }
    }

    static List<Trip> parse(String json) {
        List<Trip> out = new ArrayList<>();
        try {
            JSONArray a = new JSONObject(json).optJSONArray("trips");
            for (int i = 0; a != null && i < a.length(); i++) {
                JSONObject t = a.optJSONObject(i);
                if (t == null) continue;
                Trip trip = new Trip();
                trip.key = t.optString("key");
                trip.depW = t.optLong("depW");
                trip.arrW = t.optLong("arrW");
                JSONArray legs = t.optJSONArray("legs");
                for (int k = 0; legs != null && k < legs.length(); k++) {
                    JSONObject l = legs.optJSONObject(k);
                    Leg g = new Leg();
                    g.tube = "tube".equals(l.optString("kind"));
                    g.stay = l.optBoolean("stay");
                    g.from = l.optString("from");
                    g.to = l.optString("to");
                    g.fromName = l.optString("fromName", g.from);
                    g.toName = l.optString("toName", g.to);
                    g.hc = l.optString("hc");
                    g.dest = l.optString("dest");
                    g.op = l.optString("op");
                    g.line = l.optString("line");
                    g.plat = l.optString("plat");
                    g.arrPlat = l.optString("arrPlat");
                    JSONObject d = l.optJSONObject("doors");
                    if (d != null) g.doors = d;
                    JSONObject x = l.optJSONObject("exits");
                    if (x != null) g.exits = x;
                    g.depW = l.optLong("depW");
                    g.arrW = l.optLong("arrW");
                    trip.legs.add(g);
                }
                if (!trip.legs.isEmpty()) out.add(trip);
            }
        } catch (Exception ignored) { }
        return out;
    }

    // ---- Live times ----

    /** Live times for each train near its time: the board at the station you board it, the train with the same
     *  departure time that calls where you get off. */
    static void refresh(Trip trip) {
        long now = wallNow();
        for (Leg l : trip.legs) {
            if (l.tube) continue;
            long mins = (l.depW - now) / MIN;
            if (mins > 110 || l.arrived) continue; // the board covers 2 hours ahead
            if (now > l.arrW + (l.arrLate + 60) * MIN) continue;
            int offset = (int) Math.max(-120, Math.min(110, mins - 3)); // a short window: a busy station's board is cut at 25 trains
            try {
                JSONArray s = new JSONObject(get(API + "/api/ldb/" + l.from + "?offset=" + offset + "&window=7")).optJSONArray("s");
                JSONObject hit = null;
                String std = hhmm(l.depW);
                for (int i = 0; s != null && i < s.length(); i++) {
                    JSONObject x = s.optJSONObject(i);
                    if (x == null || !std.equals(x.optString("std"))) continue;
                    if (callsAt(x, l.to)) { hit = x; break; }
                }
                if (hit != null) apply(l, hit);
            } catch (Exception ignored) { /* keep what we had: no signal is no news */ }
        }
    }

    private static boolean callsAt(JSONObject x, String crs) {
        JSONArray dc = x.optJSONArray("dc");
        for (int i = 0; dc != null && i < dc.length(); i++) if (crs.equals(dc.optString(i))) return true;
        JSONArray cp = x.optJSONArray("cp");
        for (int i = 0; cp != null && i < cp.length(); i++) {
            JSONArray r = cp.optJSONArray(i);
            if (r != null && crs.equals(r.optString(0))) return true;
        }
        return false;
    }

    private static void apply(Leg l, JSONObject x) {
        l.known = true;
        String etd = str(x, "etd"), atd = str(x, "atd"), std = str(x, "std");
        l.depX = x.optBoolean("x") || "Cancelled".equals(etd);
        l.delayed = "Delayed".equals(etd);
        l.livePlat = str(x, "plat");
        String r = str(x, "r");
        l.reason = r.replaceFirst("^This (train|service) has been (delayed|cancelled) (by|because of) (an? |the )?", "");
        if (!l.reason.isEmpty()) l.reason = Character.toUpperCase(l.reason.charAt(0)) + l.reason.substring(1);
        String dep = isTime(atd) ? atd : isTime(etd) ? etd : "On time".equals(etd) || "On time".equals(atd) ? std : null;
        if (dep != null && isTime(std)) l.depLate = diff(std, dep);
        l.departed = !atd.isEmpty() && !"Cancelled".equals(atd);
        JSONArray cp = x.optJSONArray("cp");
        for (int i = 0; cp != null && i < cp.length(); i++) {
            JSONArray row = cp.optJSONArray(i);
            if (row == null || !l.to.equals(row.optString(0))) continue;
            String st = row.optString(2, ""), et = row.isNull(3) ? "" : row.optString(3, ""), at = row.isNull(4) ? "" : row.optString(4, "");
            if ("Cancelled".equals(et) || "Cancelled".equals(at)) l.arrX = true;
            String a = isTime(at) ? at : isTime(et) ? et : ("On time".equals(et) || "On time".equals(at)) ? st : null;
            if (a != null && isTime(st)) l.arrLate = diff(st, a);
            l.arrived = isTime(at) || "On time".equals(at);
            if (l.departed) l.departed = true;
        }
        // The board stops listing it once it has left; the arrival estimate follows the departure until then
        if (l.arrLate == 0 && l.depLate > 0 && !l.departed) l.arrLate = l.depLate;
    }

    // ---- Where the journey stands ----

    /** Arrival you change from before leg k, and the minutes of walking or Tube in between. */
    static int prevTrain(Trip t, int k) {
        int a = k - 1;
        while (a >= 0 && t.legs.get(a).tube) a--;
        return a;
    }

    static boolean missed(Trip t, int k) {
        Leg l = t.legs.get(k);
        if (k == 0 || l.tube || l.stay) return false;
        int a = prevTrain(t, k);
        if (a < 0) return false;
        return l.expDep() < t.legs.get(a).expArr() + walk(t, a, k);
    }

    static boolean atRisk(Trip t, int k, long minChange) {
        Leg l = t.legs.get(k);
        if (k == 0 || l.tube || l.stay) return false;
        int a = prevTrain(t, k);
        if (a < 0) return false;
        long slack = l.expDep() - (t.legs.get(a).expArr() + walk(t, a, k));
        return slack >= 0 && slack < minChange;
    }

    private static long walk(Trip t, int a, int k) {
        long w = 0;
        for (int i = a + 1; i < k; i++) w += t.legs.get(i).arrW - t.legs.get(i).depW;
        return w;
    }

    /** What to tell you now: {id, value, title, body}. Each is sent again only when its value changes. */
    static List<String[]> events(Trip t, long now, long minChange) {
        List<String[]> out = new ArrayList<>();
        Leg first = t.firstTrain();
        String yours = "For your journey from " + t.fromName() + " to " + t.toName() + " at " + hhmm(first.depW);
        for (int k = 0; k < t.legs.size(); k++) {
            Leg l = t.legs.get(k);
            if (l.tube) continue;
            String why = l.reason.isEmpty() ? "" : " Reason: " + Character.toLowerCase(l.reason.charAt(0)) + l.reason.substring(1) + ".";
            if (l.depX) out.add(new String[] { "x" + k, "1", "Trip is not possible", yours + ", the " + hhmm(l.depW) + " " + l.train() + " won't stop at " + l.fromName + " today." + why });
            if (l.arrX) out.add(new String[] { "ax" + k, "1", "Trip is not possible", yours + ", the " + hhmm(l.depW) + " " + l.train() + " won't stop at " + l.toName + " today." + why });
            if (l.x()) continue;
            if (now > l.expDep() && now < l.expArr() && l.arrLate >= 5)
                out.add(new String[] { "a" + k, String.valueOf(l.arrLate / 5), l.name() + ": arrival is delayed by " + l.arrLate + " min.", "Arrival today at " + hhmm(l.expArr()) + " instead of " + hhmm(l.arrW) + " in " + l.toName + "." + why });
            if (now > l.expDep()) continue;
            if (l.depLate >= 5)
                out.add(new String[] { "d" + k, String.valueOf(l.depLate / 5), l.name() + ": departure is delayed by " + l.depLate + " min.", "Departure today at " + hhmm(l.expDep()) + " instead of " + hhmm(l.depW) + " from " + l.fromName + "." + why });
            if (!l.livePlat.isEmpty() && !l.plat.isEmpty() && !l.livePlat.equals(l.plat))
                out.add(new String[] { "p" + k, l.livePlat, "Your platform has changed", yours + ", the " + l.train() + " leaves " + l.fromName + " today from platform " + l.livePlat + " (instead of " + l.plat + ")." });
            if (missed(t, k))
                out.add(new String[] { "m" + k, "1", "Your connection can't be made", yours + ", the " + l.train() + " leaves " + l.fromName + " at " + hhmm(l.expDep()) + ", before you arrive. Look for an alternative." });
            else if (atRisk(t, k, minChange)) {
                Leg a = t.legs.get(prevTrain(t, k));
                out.add(new String[] { "r" + k, "1", "Your connection is at risk", "Only " + Math.max(0, (l.expDep() - a.expArr()) / MIN) + " min to change at " + l.fromName + " for the " + hhmm(l.expDep()) + " " + l.train() + plat(" from platform ", l.platNow()) + "." });
            }
            if (k == indexOf(t, first) && now >= l.expDep() - 10 * MIN)
                out.add(new String[] { "go", "1", l.train() + ": departure in " + Math.max(0, (l.expDep() - now) / MIN) + " min.", "Departure today at " + hhmm(l.expDep()) + " from " + l.fromName + plat(", platform ", l.platNow()) + "." });
        }
        for (int k = 0; k < t.legs.size(); k++) {
            Leg l = t.legs.get(k);
            if (l.tube || l.x()) continue;
            if (now >= l.expArr() - 5 * MIN && now < l.expArr()) {
                boolean last = k == t.legs.size() - 1;
                String arr = "Arrival at " + hhmm(l.expArr()) + plat(" on platform ", l.arrPlat) + "." + (l.exit().isEmpty() ? "" : " " + l.exit() + ".");
                out.add(new String[] { "c" + k, "1", last ? l.name() + ": arriving at " + l.toName : "Change at " + l.toName, last ? arr : arr + " " + next(t, k + 1, l) });
            }
        }
        return out;
    }

    private static int indexOf(Trip t, Leg l) { return t.legs.indexOf(l); }

    private static String next(Trip t, int n, Leg from) {
        if (n >= t.legs.size()) return "";
        Leg x = t.legs.get(n);
        if (x.tube) return "Then " + (x.line.isEmpty() ? "across" : x.line.toLowerCase(Locale.UK).equals("walk") ? "walk" : x.line) + " to " + x.toName + ".";
        return "Next: " + x.train() + " at " + hhmm(x.expDep()) + plat(" from platform ", x.platNow()) + ", " + Math.max(0, (x.expDep() - from.expArr()) / MIN) + " min to change.";
    }

    /** The leg you're on, or the next one to catch (legs.size() once you've arrived). */
    static int current(Trip t, long now) {
        for (int k = 0; k < t.legs.size(); k++) if (now < t.legs.get(k).expArr()) return k;
        return t.legs.size();
    }

    /** How far through a leg (0-1000): 0 until it leaves, by its live times. */
    static int legProgress(Leg l, long now) {
        long a = l.expDep(), b = Math.max(a + MIN, l.expArr());
        if (now <= a) return 0;
        return (int) Math.min(1000, (now - a) * 1000 / (b - a));
    }

    /** The pinned notification while you travel: {title, text, leg progress 0-1000}. */
    static String[] now(Trip t, long now) {
        int k = current(t, now);
        if (k < t.legs.size()) {
            Leg l = t.legs.get(k);
            String progress = String.valueOf(legProgress(l, now));
            if (now < l.expDep()) {
                if (l.tube) return new String[] { (l.line.isEmpty() ? "Across" : l.line) + " to " + l.toName, "Leave " + l.fromName + " by " + hhmm(l.depW), progress };
                String status = l.depX ? "Cancelled" : l.delayed ? "Delayed" : l.depLate > 0 ? "Expected " + hhmm(l.expDep()) : l.known ? "On time" : "";
                String where = k == 0 || prevTrain(t, k) < 0 ? "Leaves " + l.fromName : "Change at " + l.fromName;
                long mins = (l.expDep() - now) / MIN;
                return new String[] { hhmm(l.depW) + " " + l.train(), where + (mins <= 60 ? " in " + mins + " min" : " at " + hhmm(l.expDep())) + plat(" · Pl. ", l.platNow()) + (status.isEmpty() ? "" : " · " + status), progress };
            }
            if (l.tube) return new String[] { (l.line.isEmpty() ? "Across" : l.line) + " to " + l.toName, "Arrive by " + hhmm(l.arrW), progress };
            String late = l.arrLate > 0 ? " (+" + l.arrLate + ")" : "";
            String exit = l.expArr() - now <= 5 * MIN ? l.exit() : "";
            if (!exit.isEmpty()) return new String[] { (k == t.legs.size() - 1 ? "Get off at " : "Change at ") + l.toName + " · " + hhmm(l.expArr()) + late + plat(" · Pl. ", l.arrPlat), exit, progress };
            return new String[] { "On " + l.train(), "Arrive " + l.toName + " " + hhmm(l.expArr()) + late + plat(" · Pl. ", l.arrPlat), progress };
        }
        Leg last = t.legs.get(t.legs.size() - 1);
        return new String[] { "Arrived at " + last.toName, hhmm(last.expArr()), "1000" };
    }

    // ---- Helpers ----

    static long wallNow() {
        long now = System.currentTimeMillis();
        return now + TimeZone.getTimeZone("Europe/London").getOffset(now);
    }

    /** A wall time back to real time (for alarms). */
    static long toEpoch(long wall) {
        return wall - TimeZone.getTimeZone("Europe/London").getOffset(wall);
    }

    static String hhmm(long wall) {
        long m = Math.floorMod(wall / MIN, 1440);
        return String.format(Locale.UK, "%02d:%02d", m / 60, m % 60);
    }

    private static String plat(String lead, String p) { return p == null || p.isEmpty() ? "" : lead + p; }
    private static String str(JSONObject x, String k) { return x.isNull(k) ? "" : x.optString(k, ""); }
    private static boolean isTime(String s) { return s != null && s.matches("\\d\\d:\\d\\d"); }

    private static int diff(String a, String b) {
        int d = (Integer.parseInt(b.substring(0, 2)) * 60 + Integer.parseInt(b.substring(3))) - (Integer.parseInt(a.substring(0, 2)) * 60 + Integer.parseInt(a.substring(3)));
        if (d < -720) d += 1440;
        if (d > 720) d -= 1440;
        return d;
    }

    static String get(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10_000);
        c.setReadTimeout(15_000);
        c.setRequestProperty("Accept", "application/json");
        try (InputStream in = c.getInputStream()) {
            if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
            return b.toString("UTF-8");
        } finally { c.disconnect(); }
    }
}
