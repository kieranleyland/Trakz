package app.trakz.journeys.watch;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.InputType;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Trakz Journeys on the watch: your stations, and the live departures from each (National Rail's
 * departure board, the same one the website shows). One screen at a time, scrolled with the crown.
 */
public class MainActivity extends Activity {
    private static final String API = "https://trakz.pages.dev";
    private static final String SITE = "https://trakz-journeys.pages.dev";
    private static final int BG = Color.parseColor("#121416");
    private static final int CARD = Color.parseColor("#22262A");
    private static final int TEXT = Color.parseColor("#F2F0EB");
    private static final int DIM = Color.parseColor("#A9AFB4");
    private static final int ACCENT = Color.parseColor("#7FD4C1");
    private static final int OK = Color.parseColor("#6FCF97");
    private static final int WARN = Color.parseColor("#F2C14E");
    private static final int LATE = Color.parseColor("#FF8A80");

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private ScrollView scroll;
    private LinearLayout list;
    private SharedPreferences prefs;
    private JSONArray stations;
    private String boardCrs;
    private String boardName;
    private int boardOffset; // minutes from now: Earlier / Later
    private JSONArray trips; // saved journeys from the phone
    private boolean tripsLoading;
    private final Runnable refresh = () -> { if (boardCrs != null) loadBoard(); };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        prefs = getSharedPreferences("trakz", MODE_PRIVATE);
        scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        scroll.setFillViewport(true);
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        int w = getResources().getDisplayMetrics().widthPixels;
        // Round screens: keep everything inside the circle
        list.setPadding(w / 8, w / 7, w / 8, w / 4);
        scroll.addView(list);
        setContentView(scroll);
        showHome();
    }

    @Override
    protected void onResume() {
        super.onResume();
        scroll.requestFocus(); // the crown scrolls the list
        if (boardCrs != null) loadBoard();
        else if (list.getTag() == null && prefs.getString("token", null) != null) loadTrips();
    }

    @Override
    protected void onPause() {
        super.onPause();
        main.removeCallbacks(refresh);
    }

    @Override
    public void onBackPressed() {
        if (boardCrs != null || list.getTag() != null) { showHome(); return; }
        super.onBackPressed();
    }

    // ---- Screens ----

    private void showHome() {
        boardCrs = null;
        main.removeCallbacks(refresh);
        list.setTag(null);
        list.removeAllViews();
        list.addView(title("Trakz Journeys"));
        String token = prefs.getString("token", null);
        if (token == null) {
            TextView link = button("Link to phone");
            link.setTextColor(ACCENT);
            link.setOnClickListener(v -> showLink());
            list.addView(link);
            list.addView(note("See the journeys you save on the phone. Get a code in My journeys on the phone."));
        } else {
            list.addView(heading("Saved journeys"));
            int shown = 0;
            long now = wallNow();
            for (int i = 0; trips != null && i < trips.length(); i++) {
                JSONObject j = trips.optJSONObject(i);
                if (j == null || j.optLong("arrW") < now) continue;
                list.addView(tripRow(j));
                shown++;
            }
            if (shown == 0) list.addView(note(tripsLoading || trips == null ? "Loading…" : "No saved journeys coming up. Save one on the phone."));
            if (trips == null && !tripsLoading) loadTrips();
        }
        list.addView(heading("Stations"));
        List<String[]> mine = myStations();
        if (mine.isEmpty()) list.addView(note("Add a station to see its live departures."));
        for (String[] s : mine) {
            TextView row = button(s[1]);
            row.setOnClickListener(v -> showBoard(s[0], s[1]));
            row.setOnLongClickListener(v -> { removeStation(s[0]); showHome(); return true; });
            list.addView(row);
        }
        TextView add = button("+ Add station");
        add.setTextColor(ACCENT);
        add.setOnClickListener(v -> showSearch());
        list.addView(add);
        if (!mine.isEmpty()) list.addView(note("Press and hold a station to remove it."));
        if (token != null) {
            TextView off = button("Unlink phone");
            off.setTextColor(DIM);
            off.setOnClickListener(v -> { prefs.edit().remove("token").apply(); trips = null; showHome(); });
            list.addView(off);
        }
        scroll.scrollTo(0, 0);
    }

    private void showSearch() {
        list.setTag("search");
        list.removeAllViews();
        list.addView(title("Add station"));
        EditText q = new EditText(this);
        q.setHint("Station name");
        q.setSingleLine(true);
        q.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS);
        q.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        q.setTextColor(TEXT);
        q.setHintTextColor(DIM);
        q.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        list.addView(q);
        LinearLayout results = new LinearLayout(this);
        results.setOrientation(LinearLayout.VERTICAL);
        list.addView(results);
        q.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            public void onTextChanged(CharSequence s, int a, int b, int c) {}
            public void afterTextChanged(Editable e) { fillMatches(results, e.toString()); }
        });
        if (stations == null) {
            results.addView(note("Loading stations…"));
            io.execute(() -> {
                JSONArray got = loadStations();
                main.post(() -> {
                    stations = got;
                    if (!"search".equals(list.getTag())) return;
                    fillMatches(results, q.getText().toString());
                });
            });
        }
        q.requestFocus();
    }

    private void fillMatches(LinearLayout results, String text) {
        results.removeAllViews();
        if (stations == null) { results.addView(note("Couldn't load the station list. Check your connection.")); return; }
        String t = text.trim().toLowerCase(Locale.UK);
        if (t.length() < 2) return;
        List<JSONObject> starts = new ArrayList<>();
        List<JSONObject> has = new ArrayList<>();
        for (int i = 0; i < stations.length(); i++) {
            JSONObject s = stations.optJSONObject(i);
            if (s == null) continue;
            String n = s.optString("n").toLowerCase(Locale.UK);
            if (s.optString("c").equalsIgnoreCase(t) || n.startsWith(t)) starts.add(s);
            else if (n.contains(t)) has.add(s);
        }
        starts.addAll(has);
        for (int i = 0; i < Math.min(8, starts.size()); i++) {
            JSONObject s = starts.get(i);
            TextView row = button(s.optString("n"));
            row.setOnClickListener(v -> { addStation(s.optString("c"), s.optString("n")); showBoard(s.optString("c"), s.optString("n")); });
            results.addView(row);
        }
        if (starts.isEmpty()) results.addView(note("No stations match."));
    }

    private void showBoard(String crs, String name) {
        boardCrs = crs;
        boardName = name;
        boardOffset = 0;
        list.removeAllViews();
        list.addView(title(name));
        list.addView(note("Loading departures…"));
        scroll.scrollTo(0, 0);
        loadBoard();
    }

    private void loadBoard() {
        final String crs = boardCrs;
        main.removeCallbacks(refresh);
        io.execute(() -> {
            JSONObject got = null;
            try { got = new JSONObject(get(API + "/api/ldb/" + crs + "?offset=" + boardOffset)); } catch (Exception ignored) { }
            final JSONObject board = got;
            main.post(() -> {
                if (!crs.equals(boardCrs)) return;
                drawBoard(board);
                main.postDelayed(refresh, 60_000);
            });
        });
    }

    private void drawBoard(JSONObject board) {
        list.removeAllViews();
        list.addView(title(boardName));
        if (boardOffset > -120) {
            TextView earlier = button("Earlier");
            earlier.setGravity(Gravity.CENTER);
            earlier.setTextColor(ACCENT);
            earlier.setOnClickListener(v -> { boardOffset = Math.max(-120, boardOffset - 60); list.removeAllViews(); list.addView(title(boardName)); list.addView(note("Loading…")); loadBoard(); });
            list.addView(earlier);
        }
        if (boardOffset != 0) {
            TextView now = button("Now");
            now.setGravity(Gravity.CENTER);
            now.setOnClickListener(v -> { boardOffset = 0; list.removeAllViews(); list.addView(title(boardName)); list.addView(note("Loading…")); loadBoard(); });
            list.addView(now);
        }
        if (board == null) { list.addView(note("Live departures aren't available right now. Trying again in a minute.")); return; }
        JSONArray s = board.optJSONArray("s");
        int shown = 0;
        for (int i = 0; s != null && i < s.length() && shown < 12; i++) {
            JSONObject x = s.optJSONObject(i);
            if (x == null || (boardOffset >= 0 && !x.isNull("atd"))) continue; // gone already (Earlier shows them)
            list.addView(departure(x));
            shown++;
        }
        if (shown == 0) list.addView(note("No departures in these 2 hours."));
        if (boardOffset < 60) {
            TextView later = button("Later");
            later.setGravity(Gravity.CENTER);
            later.setTextColor(ACCENT);
            later.setOnClickListener(v -> { boardOffset = Math.min(119, boardOffset + 60); list.removeAllViews(); list.addView(title(boardName)); list.addView(note("Loading…")); scroll.scrollTo(0, 0); loadBoard(); });
            list.addView(later);
        }
        JSONArray msgs = board.optJSONArray("msgs");
        for (int i = 0; msgs != null && i < msgs.length() && i < 2; i++) {
            TextView m = note(android.text.Html.fromHtml(msgs.optString(i), android.text.Html.FROM_HTML_MODE_LEGACY).toString().trim());
            m.setTextColor(WARN);
            list.addView(m);
        }
        list.addView(note("Live times: National Rail"));
    }

    // ---- One departure ----

    private View departure(JSONObject x) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(10), dp(8), dp(10), dp(8));
        card.setBackgroundColor(CARD);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(6);
        card.setLayoutParams(lp);

        boolean cancelled = x.optBoolean("x");
        String std = x.optString("std", "");
        String etd = x.isNull("etd") ? "" : x.optString("etd", "");
        String plat = x.isNull("plat") ? "" : x.optString("plat", "");

        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        TextView time = text(std, 18, TEXT, true);
        if (cancelled) time.setPaintFlags(time.getPaintFlags() | android.graphics.Paint.STRIKE_THRU_TEXT_FLAG);
        top.addView(time, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        if (!plat.isEmpty()) {
            TextView p = text("Pl. " + plat, 13, BG, true);
            p.setPadding(dp(6), dp(1), dp(6), dp(1));
            GradientDrawable g = new GradientDrawable();
            g.setColor(TEXT);
            p.setBackground(g);
            top.addView(p);
        }
        card.addView(top);

        TextView dest = text(x.optString("d", ""), 15, cancelled ? DIM : TEXT, true);
        dest.setMaxLines(2);
        dest.setEllipsize(TextUtils.TruncateAt.END);
        card.addView(dest);

        String status;
        int colour;
        String atd = x.isNull("atd") ? "" : x.optString("atd", "");
        if (cancelled) { status = "Cancelled"; colour = LATE; }
        else if (!atd.isEmpty()) { status = atd.matches("\\d\\d:\\d\\d") ? "Left " + atd : "Departed"; colour = DIM; }
        else if ("On time".equals(etd)) { status = "On time"; colour = OK; }
        else if ("Delayed".equals(etd)) { status = "Delayed"; colour = LATE; }
        else if (etd.matches("\\d\\d:\\d\\d")) {
            int late = minutes(etd) - minutes(std);
            if (late < -720) late += 1440;
            status = "Expected " + etd;
            colour = late >= 5 ? LATE : late > 0 ? WARN : OK;
        } else { status = ""; colour = DIM; }
        if (!status.isEmpty()) card.addView(text(status, 13, colour, false));
        String why = x.isNull("r") ? "" : x.optString("r", "");
        if ((cancelled || "Delayed".equals(etd)) && !why.isEmpty()) {
            TextView r = text(why, 12, DIM, false);
            r.setMaxLines(3);
            r.setEllipsize(TextUtils.TruncateAt.END);
            card.addView(r);
        }
        return card;
    }

    // ---- Saved journeys (from the phone) ----

    private void showLink() {
        list.setTag("link");
        list.removeAllViews();
        list.addView(title("Link to phone"));
        list.addView(note("On the phone, open Trakz Journeys, go to My journeys and tap Link a watch. Enter the code here."));
        EditText q = new EditText(this);
        q.setHint("6-digit code");
        q.setSingleLine(true);
        q.setInputType(InputType.TYPE_CLASS_NUMBER);
        q.setImeOptions(EditorInfo.IME_ACTION_DONE);
        q.setTextColor(TEXT);
        q.setHintTextColor(DIM);
        q.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        q.setGravity(Gravity.CENTER);
        list.addView(q);
        TextView msg = note("");
        TextView go = button("Link");
        go.setGravity(Gravity.CENTER);
        go.setTextColor(ACCENT);
        go.setOnClickListener(v -> {
            String code = q.getText().toString().replaceAll("\\D", "");
            if (code.length() != 6) { msg.setText("Enter the 6 digits."); return; }
            msg.setText("Linking…");
            io.execute(() -> {
                String token = null, err = "Couldn't link. Check the code and your connection.";
                try {
                    JSONObject r = new JSONObject(post(SITE + "/api/watch/pair", new JSONObject().put("code", code).toString()));
                    token = r.optString("token", null);
                    if (token == null && r.has("error")) err = r.optString("error");
                } catch (Exception ignored) { }
                final String t = token, e = err;
                main.post(() -> {
                    if (t == null) { msg.setText(e); return; }
                    prefs.edit().putString("token", t).apply();
                    trips = null;
                    showHome();
                });
            });
        });
        list.addView(go);
        list.addView(msg);
        q.requestFocus();
    }

    private void loadTrips() {
        String token = prefs.getString("token", null);
        if (token == null || tripsLoading) return;
        tripsLoading = true;
        io.execute(() -> {
            JSONArray got = null;
            try {
                got = new JSONObject(post(SITE + "/api/watch/get", new JSONObject().put("token", token).toString())).optJSONArray("trips");
                if (got != null) prefs.edit().putString("trips", got.toString()).apply();
            } catch (Exception ignored) {
                try { got = new JSONArray(prefs.getString("trips", "[]")); } catch (Exception e2) { got = new JSONArray(); } // no signal: the last copy
            }
            final JSONArray t = got;
            main.post(() -> {
                tripsLoading = false;
                trips = sortByDeparture(t);
                if (boardCrs == null && list.getTag() == null) showHome();
            });
        });
    }

    private static JSONArray sortByDeparture(JSONArray a) {
        List<JSONObject> l = new ArrayList<>();
        for (int i = 0; a != null && i < a.length(); i++) if (a.optJSONObject(i) != null) l.add(a.optJSONObject(i));
        l.sort((p, q) -> Long.compare(p.optLong("depW"), q.optLong("depW")));
        return new JSONArray(l);
    }

    private View tripRow(JSONObject j) {
        JSONArray legs = j.optJSONArray("legs");
        JSONObject a = legs.optJSONObject(0), b = legs.optJSONObject(legs.length() - 1);
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(10), dp(8), dp(10), dp(8));
        card.setBackgroundColor(CARD);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(6);
        card.setLayoutParams(lp);
        card.addView(text(hhmm(j.optLong("depW")) + " – " + hhmm(j.optLong("arrW")), 17, TEXT, true));
        card.addView(text(a.optString("fromName") + " → " + b.optString("toName"), 14, TEXT, false));
        int changes = 0;
        for (int i = 1; i < legs.length(); i++) if (!"tube".equals(legs.optJSONObject(i).optString("kind"))) changes++;
        card.addView(text(dayWord(j.optLong("depW")) + " · " + (changes == 0 ? "Direct" : changes == 1 ? "1 change" : changes + " changes"), 12, DIM, false));
        card.setClickable(true);
        card.setOnClickListener(v -> showTrip(j));
        return card;
    }

    /** One saved journey: each train with its live departure, and the walks between. */
    private void showTrip(JSONObject j) {
        list.setTag("trip");
        list.removeAllViews();
        JSONArray legs = j.optJSONArray("legs");
        list.addView(title(legs.optJSONObject(0).optString("fromName") + " → " + legs.optJSONObject(legs.length() - 1).optString("toName")));
        list.addView(note(dayWord(j.optLong("depW")) + " · " + hhmm(j.optLong("depW")) + " – " + hhmm(j.optLong("arrW"))));
        for (int i = 0; i < legs.length(); i++) {
            JSONObject l = legs.optJSONObject(i);
            if ("tube".equals(l.optString("kind"))) {
                String how = l.optString("line");
                list.addView(note((how.isEmpty() ? "Across" : how) + " to " + l.optString("toName")));
                continue;
            }
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setPadding(dp(10), dp(8), dp(10), dp(8));
            card.setBackgroundColor(CARD);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            lp.topMargin = dp(6);
            card.setLayoutParams(lp);
            String op = l.optString("op");
            card.addView(text((op.isEmpty() ? "" : op + " · ") + l.optString("hc") + " to " + l.optString("dest"), 12, DIM, false));
            card.addView(text(hhmm(l.optLong("depW")) + "  " + l.optString("fromName") + (l.optString("plat").isEmpty() ? "" : "  Pl. " + l.optString("plat")), 15, TEXT, true));
            TextView live = text("", 13, DIM, false);
            live.setVisibility(View.GONE);
            card.addView(live);
            card.addView(text(hhmm(l.optLong("arrW")) + "  " + l.optString("toName") + (l.optString("arrPlat").isEmpty() ? "" : "  Pl. " + l.optString("arrPlat")), 15, TEXT, true));
            list.addView(card);
            liveFor(l, live);
        }
        scroll.scrollTo(0, 0);
    }

    /** The train's live departure, from the board at the station you board it (same train time and destination). */
    private void liveFor(JSONObject l, TextView into) {
        long dep = l.optLong("depW");
        long mins = (dep - wallNow()) / 60_000;
        if (mins > 119 || mins < -60) return; // only near the time
        int offset = (int) Math.max(-120, Math.min(119, mins - 5));
        String std = hhmm(dep);
        io.execute(() -> {
            JSONObject hit = null;
            try {
                JSONArray s = new JSONObject(get(API + "/api/ldb/" + l.optString("from") + "?offset=" + offset + "&window=30")).optJSONArray("s");
                for (int i = 0; s != null && i < s.length(); i++) {
                    JSONObject x = s.optJSONObject(i);
                    if (x != null && std.equals(x.optString("std")) && l.optString("dest").equals(x.optString("d"))) { hit = x; break; }
                }
            } catch (Exception ignored) { }
            final JSONObject x = hit;
            main.post(() -> {
                if (x == null || !into.isAttachedToWindow()) return;
                String etd = x.isNull("etd") ? "" : x.optString("etd");
                String plat = x.isNull("plat") ? "" : x.optString("plat");
                String atd = x.isNull("atd") ? "" : x.optString("atd");
                String t;
                int c;
                if (x.optBoolean("x")) { t = "Cancelled"; c = LATE; }
                else if (!atd.isEmpty()) { t = "Left " + atd; c = DIM; }
                else if ("On time".equals(etd)) { t = "On time"; c = OK; }
                else if ("Delayed".equals(etd)) { t = "Delayed"; c = LATE; }
                else if (etd.matches("\\d\\d:\\d\\d")) { int late = minutes(etd) - minutes(std); if (late < -720) late += 1440; t = "Expected " + etd; c = late >= 5 ? LATE : late > 0 ? WARN : OK; }
                else return;
                if (!plat.isEmpty() && !plat.equals(l.optString("plat"))) t += " · now Pl. " + plat;
                into.setText(t);
                into.setTextColor(c);
                into.setVisibility(View.VISIBLE);
            });
        });
    }

    /** UK clock time as milliseconds, like the site's times (UK wall time written as UTC). */
    private static long wallNow() {
        long now = System.currentTimeMillis();
        return now + java.util.TimeZone.getTimeZone("Europe/London").getOffset(now);
    }

    private static String hhmm(long wall) {
        long m = Math.floorMod(wall / 60_000, 1440);
        return String.format(Locale.UK, "%02d:%02d", m / 60, m % 60);
    }

    private static String dayWord(long wall) {
        long d = Math.floorDiv(wall, 86_400_000L) - Math.floorDiv(wallNow(), 86_400_000L);
        if (d == 0) return "Today";
        if (d == 1) return "Tomorrow";
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("EEE d MMM", Locale.UK);
        f.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
        return f.format(new java.util.Date(wall));
    }

    // ---- Data ----

    private List<String[]> myStations() {
        List<String[]> out = new ArrayList<>();
        for (String s : prefs.getString("stations", "").split("\n")) {
            int bar = s.indexOf('|');
            if (bar > 0) out.add(new String[] { s.substring(0, bar), s.substring(bar + 1) });
        }
        return out;
    }

    private void saveStations(List<String[]> all) {
        StringBuilder b = new StringBuilder();
        for (String[] s : all) b.append(s[0]).append('|').append(s[1]).append('\n');
        prefs.edit().putString("stations", b.toString()).apply();
    }

    private void addStation(String crs, String name) {
        List<String[]> all = myStations();
        for (String[] s : all) if (s[0].equals(crs)) return;
        all.add(new String[] { crs, name });
        saveStations(all);
    }

    private void removeStation(String crs) {
        List<String[]> all = myStations();
        all.removeIf(s -> s[0].equals(crs));
        saveStations(all);
    }

    /** The station list, kept on the watch for a week. */
    private JSONArray loadStations() {
        File f = new File(getFilesDir(), "stations.json");
        try {
            if (!f.exists() || System.currentTimeMillis() - f.lastModified() > 7L * 86_400_000) {
                String body = get(API + "/data/stations.json");
                try (FileOutputStream o = new FileOutputStream(f)) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
            }
        } catch (Exception ignored) { /* use the copy we have */ }
        try (FileInputStream in = new FileInputStream(f)) { return new JSONArray(read(in)); } catch (Exception e) { return null; }
    }

    private static String get(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10_000);
        c.setReadTimeout(15_000);
        c.setRequestProperty("Accept", "application/json");
        try (InputStream in = c.getInputStream()) {
            if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
            return read(in);
        } finally { c.disconnect(); }
    }

    private static String post(String url, String body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10_000);
        c.setReadTimeout(15_000);
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        try {
            c.getOutputStream().write(body.getBytes(StandardCharsets.UTF_8));
            InputStream in = c.getResponseCode() < 400 ? c.getInputStream() : c.getErrorStream();
            try (InputStream i = in) { return read(i); }
        } finally { c.disconnect(); }
    }

    private static String read(InputStream in) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
        return b.toString("UTF-8");
    }

    private static int minutes(String hhmm) {
        return Integer.parseInt(hhmm.substring(0, 2)) * 60 + Integer.parseInt(hhmm.substring(3, 5));
    }

    // ---- Views ----

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private TextView text(String s, int sp, int colour, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(colour);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private TextView title(String s) {
        TextView t = text(s, 17, TEXT, true);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, 0, 0, dp(6));
        return t;
    }

    private TextView heading(String s) {
        TextView t = text(s.toUpperCase(Locale.UK), 11, DIM, true);
        t.setPadding(dp(4), dp(12), 0, 0);
        t.setLetterSpacing(0.06f);
        return t;
    }

    private TextView note(String s) {
        TextView t = text(s, 12, DIM, false);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, dp(8), 0, 0);
        return t;
    }

    private TextView button(String s) {
        TextView t = text(s, 15, TEXT, true);
        t.setPadding(dp(12), dp(12), dp(12), dp(12));
        t.setBackgroundColor(CARD);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(6);
        t.setLayoutParams(lp);
        t.setClickable(true);
        t.setFocusable(true);
        return t;
    }
}
