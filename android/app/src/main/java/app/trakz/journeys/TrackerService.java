package app.trakz.journeys;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.ForegroundColorSpan;
import android.text.style.StyleSpan;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.widget.RemoteViews;

import org.json.JSONObject;

import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Follows your saved journeys with notifications on, from 15 minutes before the first train until you arrive:
 * a pinned notification with where you are and what's next (with a bar for the current leg), and alerts for delays,
 * platform changes, connections at risk, cancellations, and when to change or get off.
 */
public class TrackerService extends Service {
    static final String PREFS = "trakz";
    static final String CH_LIVE = "journey";
    static final String CH_ALERT = "alerts";
    private static final int ONGOING = 1;
    static final long LEAD = 15 * Track.MIN;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private String tripsJson = "";
    private List<Track.Trip> trips;
    private boolean busy;
    private final Runnable tick = this::tick;

    // ---- Starting and scheduling ----

    /** Start following now if a journey is near, else set an alarm for 15 min before the next one. */
    static void schedule(Context c) {
        List<Track.Trip> all = Track.parse(c.getSharedPreferences(PREFS, MODE_PRIVATE).getString("trips", "{}"));
        long now = Track.wallNow();
        Track.Trip next = null;
        for (Track.Trip t : all) if (t.arrW + 10 * Track.MIN > now && (next == null || t.depW < next.depW)) next = t;
        AlarmManager am = (AlarmManager) c.getSystemService(ALARM_SERVICE);
        PendingIntent alarm = PendingIntent.getBroadcast(c, 0, new Intent(c, AlarmReceiver.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        am.cancel(alarm);
        if (next == null) { c.stopService(new Intent(c, TrackerService.class)); return; }
        if (now >= next.depW - LEAD) { start(c, next); return; }
        long at = Track.toEpoch(next.depW - LEAD);
        if (Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarm);
        else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarm);
    }

    private static void start(Context c, Track.Trip t) {
        try {
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(new Intent(c, TrackerService.class));
            else c.startService(new Intent(c, TrackerService.class));
        } catch (Exception notAllowed) {
            // Android didn't let us start from the background: ask you to tap instead
            channels(c);
            Notification n = builder(c, CH_ALERT)
                    .setContentTitle("Your journey starts soon")
                    .setContentText(Track.hhmm(t.depW) + " " + t.fromName() + " to " + t.toName() + ". Tap to follow it live.")
                    .setContentIntent(open(c, t.key))
                    .setAutoCancel(true)
                    .build();
            c.getSystemService(NotificationManager.class).notify(("soon" + t.key).hashCode(), n);
        }
    }

    // ---- The service ----

    @Override
    public void onCreate() {
        super.onCreate();
        channels(this);
        Notification n = builder(this, CH_LIVE).setContentTitle("Following your journey").setOngoing(true).setContentIntent(open(this, null)).build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(ONGOING, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        else startForeground(ONGOING, n);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        main.removeCallbacks(tick);
        main.post(tick);
        return START_STICKY;
    }

    @Override
    public void onTimeout(int startId, int fgsType) { stopSelf(); } // Android's daily limit for this kind of service

    @Override
    public void onDestroy() {
        main.removeCallbacks(tick);
        io.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    private void tick() {
        if (busy) return;
        busy = true;
        io.execute(() -> {
            SharedPreferences p = getSharedPreferences(PREFS, MODE_PRIVATE);
            String json = p.getString("trips", "{}");
            if (!json.equals(tripsJson)) { tripsJson = json; trips = Track.parse(json); } // keep live times between checks
            long minChange = 5;
            try { minChange = Math.max(1, new JSONObject(json).optInt("minChange", 5)); } catch (Exception ignored) { }
            long now = Track.wallNow();
            Track.Trip active = null;
            for (Track.Trip t : trips) {
                long end = t.legs.get(t.legs.size() - 1).expArr();
                if (now >= t.depW - LEAD && now < Math.max(t.arrW, end) + 5 * Track.MIN && (active == null || t.depW < active.depW)) active = t;
            }
            if (active != null) Track.refresh(active);
            final Track.Trip t = active;
            final long mc = minChange * Track.MIN;
            main.post(() -> {
                busy = false;
                if (t == null) { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); schedule(this); return; }
                show(t, mc);
                long wait = Track.wallNow() < t.legs.get(0).expDep() - 30 * Track.MIN ? 2 * Track.MIN : 30_000;
                main.postDelayed(tick, wait);
            });
        });
    }

    private void show(Track.Trip t, long minChange) {
        long now = Track.wallNow();
        NotificationManager nm = getSystemService(NotificationManager.class);
        String[] s = Track.now(t, now);
        int progress = Integer.parseInt(s[2]);
        int k = Math.min(Track.current(t, now), t.legs.size() - 1);
        Track.Leg l = t.legs.get(k);
        boolean done = Track.current(t, now) >= t.legs.size();
        String leg = done ? "Journey complete" : t.legs.size() == 1 ? "Direct" : "Leg " + (k + 1) + " of " + t.legs.size();
        int col = done ? FILL : statusColour(l, now);
        Bitmap bar = legBar(progress, l.tube, now >= l.expDep(), col);
        CharSequence text = tint(s[1], col);
        RemoteViews small = new RemoteViews(getPackageName(), R.layout.notif_journey);
        small.setTextViewText(R.id.nj_title, s[0]);
        small.setTextViewText(R.id.nj_text, text);
        small.setImageViewBitmap(R.id.nj_bar, bar);
        RemoteViews big = new RemoteViews(getPackageName(), R.layout.notif_journey_big);
        big.setTextViewText(R.id.nj_leg, leg);
        big.setTextViewText(R.id.nj_title, s[0]);
        big.setTextViewText(R.id.nj_text, text);
        big.setImageViewBitmap(R.id.nj_bar, bar);
        big.setTextViewText(R.id.nj_from, Track.hhmm(l.expDep()) + " " + l.fromName);
        big.setTextViewText(R.id.nj_to, l.toName + " " + Track.hhmm(l.expArr()));
        Notification.Builder b = builder(this, CH_LIVE)
                .setContentTitle(s[0])
                .setContentText(text)
                .setSubText(leg)
                .setColor(col)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setStyle(new Notification.DecoratedCustomViewStyle())
                .setCustomContentView(small)
                .setCustomBigContentView(big)
                .setContentIntent(open(this, t.key));
        nm.notify(ONGOING, b.build());

        // Alerts: each told once, again only when it changes (a delay by 5 min more, a new platform)
        SharedPreferences p = getSharedPreferences(PREFS, MODE_PRIVATE);
        JSONObject sent;
        try { sent = new JSONObject(p.getString("sent", "{}")); } catch (Exception e) { sent = new JSONObject(); }
        JSONObject mine = sent.optJSONObject(t.key);
        if (mine == null) mine = new JSONObject();
        boolean changed = false;
        for (String[] e : Track.events(t, now, minChange)) {
            if (e[1].equals(mine.optString(e[0], null))) continue;
            try { mine.put(e[0], e[1]); } catch (Exception ignored) { }
            changed = true;
            Notification a = builder(this, CH_ALERT)
                    .setContentTitle(e[2])
                    .setContentText(e[3])
                    .setStyle(new Notification.BigTextStyle().bigText(e[3]))
                    .setContentIntent(open(this, t.key))
                    .setAutoCancel(true)
                    .build();
            nm.notify((t.key + "|" + e[0]).hashCode(), a);
        }
        if (changed) {
            try { sent.put(t.key, mine); } catch (Exception ignored) { }
            p.edit().putString("sent", sent.toString()).apply();
        }
    }

    /** The current leg as a bar: start and end stops, filled up to where the train is (by its live times). */
    static final int FILL = 0xFF2F86D6, GREEN = 0xFF1E9E4A, AMBER = 0xFFE8890C, RED = 0xFFD93025;

    /** Green on time, amber late, red cancelled; blue while there's no live word yet. */
    static int statusColour(Track.Leg l, long now) {
        if (l.tube) return FILL;
        if (l.x()) return RED;
        int late = now < l.expDep() ? l.depLate : l.arrLate;
        if (l.delayed || late > 0) return AMBER;
        return l.known ? GREEN : FILL;
    }

    /** Colours the status words in the line: On time, Delayed, Expected 12:34, (+5), Cancelled. */
    static CharSequence tint(String s, int col) {
        if (col == FILL) return s;
        SpannableString out = new SpannableString(s);
        Matcher m = Pattern.compile("On time|Delayed|Cancelled|Expected \\d\\d:\\d\\d|\\(\\+\\d+\\)").matcher(s);
        while (m.find()) {
            out.setSpan(new ForegroundColorSpan(col), m.start(), m.end(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            out.setSpan(new StyleSpan(Typeface.BOLD), m.start(), m.end(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        return out;
    }

    static Bitmap legBar(int progress, boolean tube, boolean moving, int fill) {
        int w = 1000, h = 44, y = h / 2, r0 = 12, x0 = r0 + 4, x1 = w - r0 - 4;
        int rest = 0x66909090;
        Bitmap bm = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bm);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setStrokeCap(Paint.Cap.ROUND);
        p.setStrokeWidth(10);
        p.setColor(rest);
        if (tube) p.setPathEffect(new DashPathEffect(new float[] { 18, 14 }, 0));
        c.drawLine(x0, y, x1, y, p);
        float at = x0 + (x1 - x0) * progress / 1000f;
        if (progress > 0) { p.setColor(fill); c.drawLine(x0, y, at, y, p); }
        p.setPathEffect(null);
        // Stops at each end
        p.setStyle(Paint.Style.FILL);
        p.setColor(progress > 0 ? fill : rest);
        c.drawCircle(x0, y, 9, p);
        p.setColor(progress >= 1000 ? fill : rest);
        c.drawCircle(x1, y, 9, p);
        // Where you are now
        if (moving && progress < 1000) {
            p.setColor(0xFFFFFFFF);
            c.drawCircle(Math.max(x0, at), y, r0 + 4, p);
            p.setColor(fill);
            c.drawCircle(Math.max(x0, at), y, r0, p);
        }
        return bm;
    }

    // ---- Notifications ----

    static void channels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel live = new NotificationChannel(CH_LIVE, "Journey in progress", NotificationManager.IMPORTANCE_LOW);
        live.setDescription("Where you are on a saved journey and what's next");
        live.setShowBadge(false);
        nm.createNotificationChannel(live);
        NotificationChannel alerts = new NotificationChannel(CH_ALERT, "Journey alerts", NotificationManager.IMPORTANCE_HIGH);
        alerts.setDescription("Delays, platform changes, connections and when to change or get off");
        nm.createNotificationChannel(alerts);
    }

    static Notification.Builder builder(Context c, String channel) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, channel) : new Notification.Builder(c);
        return b.setSmallIcon(R.drawable.ic_stat_train).setColor(0xFF0061A4).setShowWhen(true);
    }

    static PendingIntent open(Context c, String tripKey) {
        Intent i = new Intent(c, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .setData(Uri.parse(MainActivity.SITE + (tripKey == null ? "/#trips" : "/#trips?trip=" + Uri.encode(tripKey))));
        return PendingIntent.getActivity(c, tripKey == null ? 0 : tripKey.hashCode(), i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
