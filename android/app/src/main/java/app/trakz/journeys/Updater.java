package app.trakz.journeys;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Updates from the latest GitHub build. The Android workflow publishes each build's APKs and latest.json to
 * trakz-app.pages.dev (the GitHub repository is private, so the app can't read its releases itself). When a
 * newer build is there, the app offers it, downloads it and hands it to Android's installer, which asks you
 * to confirm. The new build is signed with the same key, so it installs over this one and keeps your data.
 */
final class Updater {
    static final String HOST = "https://trakz-app.pages.dev";
    private static final long EVERY = 60 * 60 * 1000L, SNOOZE = 24 * 60 * 60 * 1000L;
    private static boolean busy;

    /** Looks for a newer build at most once an hour (always when asked from the site). */
    static void check(Activity a, boolean asked) {
        SharedPreferences p = a.getSharedPreferences("update", Context.MODE_PRIVATE);
        long now = System.currentTimeMillis();
        if (busy) return;
        if (p.getBoolean("pending", false) && canInstall(a)) { p.edit().putBoolean("pending", false).apply(); install(a, p.getString("apk", null)); return; }
        if (!asked && now - p.getLong("checked", 0) < EVERY) return;
        p.edit().putLong("checked", now).apply();
        new Thread(() -> {
            try {
                JSONObject j = new JSONObject(new String(get(HOST + "/latest.json?t=" + now), "UTF-8"));
                int build = j.getInt("build");
                String apk = HOST + "/" + j.getString("apk");
                long mine = current(a);
                if (build <= mine) { if (asked) a.runOnUiThread(() -> toast(a, "Trakz is up to date (build " + mine + ").")); return; }
                if (!asked && p.getInt("snoozed", 0) == build && now - p.getLong("snoozedAt", 0) < SNOOZE) return;
                a.runOnUiThread(() -> {
                    if (a.isFinishing()) return;
                    new AlertDialog.Builder(a)
                        .setTitle("Update available")
                        .setMessage("Trakz build " + build + " is ready (you have build " + mine + "). It installs over this one and keeps your saved journeys.")
                        .setPositiveButton("Update", (d, w) -> start(a, apk))
                        .setNegativeButton("Later", (d, w) -> p.edit().putInt("snoozed", build).putLong("snoozedAt", System.currentTimeMillis()).apply())
                        .show();
                });
            } catch (Exception e) {
                if (asked) a.runOnUiThread(() -> toast(a, "Couldn't check for updates. Try again when you're online."));
            }
        }).start();
    }

    private static void start(Activity a, String apk) {
        if (!canInstall(a)) {
            // Android asks once for permission to install updates from Trakz; the update carries on when you come back
            a.getSharedPreferences("update", Context.MODE_PRIVATE).edit().putBoolean("pending", true).putString("apk", apk).apply();
            toast(a, "Allow Trakz to install updates, then go back.");
            a.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + a.getPackageName())));
            return;
        }
        install(a, apk);
    }

    private static boolean canInstall(Context c) {
        return Build.VERSION.SDK_INT < 26 || c.getPackageManager().canRequestPackageInstalls();
    }

    private static void install(Activity a, String apk) {
        if (apk == null || busy) return;
        busy = true;
        toast(a, "Downloading the update…");
        new Thread(() -> {
            try {
                byte[] bytes = get(apk);
                PackageInstaller pi = a.getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                sp.setAppPackageName(a.getPackageName());
                int id = pi.createSession(sp);
                try (PackageInstaller.Session s = pi.openSession(id)) {
                    try (OutputStream o = s.openWrite("trakz.apk", 0, bytes.length)) { o.write(bytes); s.fsync(o); }
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                    PendingIntent done = PendingIntent.getBroadcast(a, 7, new Intent(a, UpdateReceiver.class), flags);
                    s.commit(done.getIntentSender());
                }
            } catch (Exception e) {
                a.runOnUiThread(() -> toast(a, "The update didn't download. Try again later."));
            } finally {
                busy = false;
            }
        }).start();
    }

    private static long current(Context c) throws Exception {
        PackageInfo i = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
        return Build.VERSION.SDK_INT >= 28 ? i.getLongVersionCode() : i.versionCode;
    }

    private static byte[] get(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(60000);
        c.setUseCaches(false);
        try (InputStream in = c.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
            byte[] b = new byte[16384];
            for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
            return out.toByteArray();
        } finally {
            c.disconnect();
        }
    }

    static void toast(Context c, String s) { Toast.makeText(c, s, Toast.LENGTH_LONG).show(); }
}
