package app.trakz.journeys;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Updates from the latest GitHub build. The Android workflow publishes each build's APKs and latest.json to
 * trakz-app.pages.dev (the GitHub repository is private, so the app can't read its releases itself). When a
 * newer build is there, the app offers it and opens the download in your browser; Android's own installer
 * installs it. The new build is signed with the same key, so it installs over this one and keeps your data.
 */
public final class Updater {
    static final String HOST = "https://trakz-app.pages.dev";
    private static final long EVERY = 2 * 60 * 1000L, SNOOZE = 24 * 60 * 60 * 1000L;

    /** Looks for a newer build at most once an hour (always when asked from the site). */
    public static void check(Activity a, boolean asked) {
        if (a.getPackageName().endsWith(".preview")) return; // the preview build is installed by hand, not updated
        SharedPreferences p = a.getSharedPreferences("update", Context.MODE_PRIVATE);
        long now = System.currentTimeMillis();
        // Each time the app comes to the front (not more than every couple of minutes); a failed check doesn't count
        if (!asked && now - p.getLong("checked", 0) < EVERY) return;
        new Thread(() -> {
            try {
                JSONObject j = new JSONObject(new String(get(HOST + "/latest.json?t=" + now), "UTF-8"));
                p.edit().putLong("checked", now).apply();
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
                        .setPositiveButton("Download", (d, w) -> start(a, apk))
                        .setNegativeButton("Later", (d, w) -> p.edit().putInt("snoozed", build).putLong("snoozedAt", System.currentTimeMillis()).apply())
                        .show();
                });
            } catch (Exception e) {
                if (asked) a.runOnUiThread(() -> toast(a, "Couldn't check for updates. Try again when you're online."));
            }
        }).start();
    }

    /** Opens the new build in the browser: it downloads there, and Android's own installer installs it. */
    private static void start(Activity a, String apk) {
        try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(apk))); }
        catch (Exception e) { toast(a, "Open trakz-app.pages.dev in your browser to download the update."); }
        toast(a, "When the download finishes, open it to install the update.");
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
