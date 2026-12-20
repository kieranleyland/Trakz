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
public class MainActivity extends Activity {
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
        // Android 15 draws apps edge to edge, and a WebView ignores its own padding: the frame around it keeps
        // the site clear of the status and navigation bars (and the keyboard)
        android.widget.FrameLayout root = new android.widget.FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#121416"));
        // Pull down at the top of a page to reload it (not while you're dragging a map)
        pull = new androidx.swiperefreshlayout.widget.SwipeRefreshLayout(this);
        pull.addView(web, new android.view.ViewGroup.LayoutParams(-1, -1));
        pull.setOnChildScrollUpCallback((parent, child) -> refreshBlocked || web.getScrollY() > 0);
        pull.setOnRefreshListener(() -> web.reload());
        pull.setColorSchemeColors(Color.parseColor("#4FD1BD"));
        pull.setProgressBackgroundColorSchemeColor(Color.parseColor("#1C1F22"));
        root.addView(pull, new android.widget.FrameLayout.LayoutParams(-1, -1));
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets b = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                v.setPadding(b.left, b.top, b.right, b.bottom);
                return WindowInsets.CONSUMED; // handled here: the site mustn't add the same space again
            }
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        if (Build.VERSION.SDK_INT < 35) { getWindow().setStatusBarColor(Color.parseColor("#121416")); getWindow().setNavigationBarColor(Color.parseColor("#121416")); }
        setContentView(root);
        root.requestApplyInsets();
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
    public void onBackPressed() {
        // The site closes the page on top, then goes to Home; only Back on Home leaves the app
        web.evaluateJavascript("window.trakzBack ? window.trakzBack() : null", (v) -> {
            if ("true".equals(v)) return;
            if ("null".equals(v) && web.canGoBack()) web.goBack(); // a page without it, such as Trakz's map
            else finish();
        });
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
        public int version() { return 1; }

        /** The site says a touch started on something that drags (a map), so pulling down mustn't reload. */
        @JavascriptInterface
        public void holdRefresh(boolean hold) { refreshBlocked = hold; }

        /** "Check for updates" on the site's My journeys page. */
        @JavascriptInterface
        public void checkUpdate() { runOnUiThread(() -> Updater.check(MainActivity.this, true)); }
    }
}
