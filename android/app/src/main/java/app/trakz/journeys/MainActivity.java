package app.trakz.journeys;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * Trakz for Android. Screens not yet rebuilt natively come from the website inside the app; the app
 * itself follows your saved journeys (TrackerService) and sends the notifications.
 */
public class MainActivity extends androidx.activity.ComponentActivity {
    static final String SITE = "https://trakz.pages.dev";
    private static final int ASK_NOTIFY = 1, ASK_PLACE = 2;
    private WebView web;
    private androidx.swiperefreshlayout.widget.SwipeRefreshLayout pull;
    private volatile boolean refreshBlocked;
    private GeolocationPermissions.Callback placeCallback;
    private String placeOrigin;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#121416"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setUserAgentString(s.getUserAgentString() + " TrakzJourneysApp/1");
        web.addJavascriptInterface(new Bridge(), "TrakzNative");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView v, String url) { if (pull != null) pull.setRefreshing(false); }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                String host = u.getHost() == null ? "" : u.getHost();
                if ("https".equals(u.getScheme()) && (host.equals("trakz-journeys.pages.dev") || host.equals("trakz.pages.dev"))) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
                return true; // other sites open in the browser
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
                if (Build.VERSION.SDK_INT < 23 || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) { cb.invoke(origin, true, false); return; }
                placeCallback = cb;
                placeOrigin = origin;
                requestPermissions(new String[] { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }, ASK_PLACE);
            }
        });
        // Pull down at the top of a page to reload it (not while you're dragging a map)
        pull = new androidx.swiperefreshlayout.widget.SwipeRefreshLayout(this);
        pull.addView(web, new android.view.ViewGroup.LayoutParams(-1, -1));
        // No pull-to-refresh on the home page
        pull.setOnChildScrollUpCallback((parent, child) -> refreshBlocked || web.getScrollY() > 0 || app.trakz.journeys.ui.Nav.INSTANCE.getAtHome());
        pull.setOnRefreshListener(() -> web.reload());
        pull.setColorSchemeColors(Color.parseColor("#4FD1BD"));
        pull.setProgressBackgroundColorSchemeColor(Color.parseColor("#1C1F22"));
        // The app's own menu and native screens (Departures and train pages), with the website for the rest
        app.trakz.journeys.ui.NativeShell.install(this, pull, web);
        if (saved != null) web.restoreState(saved);
        else web.loadUrl(urlFrom(getIntent()));
        TrackerService.channels(this);
    }

    private static String urlFrom(Intent i) {
        Uri d = i == null ? null : i.getData();
        if (d != null && "https".equals(d.getScheme()) && ("trakz.pages.dev".equals(d.getHost()) || "trakz-journeys.pages.dev".equals(d.getHost()))) return d.toString();
        return SITE + "/#home";
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.getData() != null) web.loadUrl(urlFrom(intent));
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        TrackerService.schedule(this); // in the foreground the app may start following a journey that's near
        Updater.check(this, false);
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code == ASK_PLACE && placeCallback != null) {
            boolean ok = res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED;
            placeCallback.invoke(placeOrigin, ok, false);
            placeCallback = null;
        }
    }

    /** What the website calls inside the app. */
    private final class Bridge {
        /** Your saved journeys with notifications on (JSON from the site), whenever that list changes. */
        @JavascriptInterface
        public void setTrips(String json) {
            getSharedPreferences(TrackerService.PREFS, MODE_PRIVATE).edit().putString("trips", json == null ? "{}" : json).apply();
            runOnUiThread(() -> {
                boolean any = json != null && json.contains("\"legs\"");
                if (any && Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, ASK_NOTIFY);
                TrackerService.schedule(MainActivity.this);
            });
        }

        @JavascriptInterface
        public int version() { return 2; }

        /** An answer to a question the app's own screens asked the site (see ui/WebCalls). */
        @JavascriptInterface
        public void reply(String id, String json) { app.trakz.journeys.ui.WebCalls.resolve(id, json); }

        /** The app draws its own menu: the site hides its tab bar. */
        @JavascriptInterface
        public boolean nativeTabs() { return true; }

        /** Departures, Arrivals and trains are drawn from the site's pages, with a title that shrinks as you scroll. */
        @JavascriptInterface
        public boolean boardPages() { return true; }
        /** Options come as a pop-up, which this app draws over the page. */
        @JavascriptInterface
        public boolean popups() { return true; }

        /** Rows of a list (Customise home) can be dragged. */
        @JavascriptInterface
        public boolean dragList() { return true; }

        /** The site moved to a page (home, route, trips, map, settings, boards): the app shows the matching tab. */
        @JavascriptInterface
        public void page(String kind, String arg) { runOnUiThread(() -> app.trakz.journeys.ui.NativeShell.fromWeb(kind == null ? "" : kind, arg)); }

        /** The site says a touch started on something that drags (a map), so pulling down mustn't reload. */
        @JavascriptInterface
        public void holdRefresh(boolean hold) { refreshBlocked = hold; }

        /** "Check for updates" on the site's My journeys page. */
        @JavascriptInterface
        public void share(String text) {
            // Android's share sheet (the web view has none)
            runOnUiThread(() -> {
                android.content.Intent send = new android.content.Intent(android.content.Intent.ACTION_SEND).setType("text/plain").putExtra(android.content.Intent.EXTRA_TEXT, text == null ? "" : text);
                startActivity(android.content.Intent.createChooser(send, "Share journey"));
            });
        }
        @JavascriptInterface
        public void checkUpdate() { runOnUiThread(() -> Updater.check(MainActivity.this, true)); }
    }
}
