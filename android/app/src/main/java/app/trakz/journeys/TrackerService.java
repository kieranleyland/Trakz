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
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import org.json.JSONObject;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Follows your saved journeys with notifications on, from 15 minutes before the first train until you arrive:
 * a pinned notification with where you are and what's next (with a progress bar), and alerts for delays,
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
        Notification.Builder b = builder(this, CH_LIVE)
                .setContentTitle(s[0])
                .setContentText(s[1])
                .setSubText(t.fromName() + " → " + t.toName())
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(open(this, t.key));
        if (progress >= 0) b.setProgress(1000, progress, false);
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
