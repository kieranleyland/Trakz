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
            try { got = new JSONObject(get(API + "/api/ldb/" + crs)); } catch (Exception ignored) { }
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
        if (board == null) { list.addView(note("Live departures aren't available right now. Trying again in a minute.")); return; }
        JSONArray s = board.optJSONArray("s");
        int shown = 0;
        for (int i = 0; s != null && i < s.length() && shown < 12; i++) {
            JSONObject x = s.optJSONObject(i);
            if (x == null || !x.isNull("atd")) continue; // gone already
            list.addView(departure(x));
            shown++;
        }
        if (shown == 0) list.addView(note("No departures in the next 2 hours."));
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
        if (cancelled) { status = "Cancelled"; colour = LATE; }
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
