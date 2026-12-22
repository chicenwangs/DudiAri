package io.github.chicenwangs.lifetracker;

import android.Manifest;
import android.app.DownloadManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.webkit.WebBackForwardList;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

/** The app = the server's own pages in a WebView (Capacitor), plus widgets, reminder alarms and self-update. */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle state) {
        registerPlugin(UpdaterPlugin.class);
        registerPlugin(HapticsPlugin.class);
        registerPlugin(ThemeBarsPlugin.class);
        registerPlugin(SessionPlugin.class);
        registerPlugin(OfflineStorePlugin.class);
        registerPlugin(Speech.class);
        registerPlugin(NotifyPlugin.class);
        super.onCreate(state);
        String themeCookie = CookieManager.getInstance().getCookie(Native.base(this));
        boolean dark = themeCookie != null && themeCookie.contains("lt_theme=light") ? false
                : themeCookie != null && themeCookie.contains("lt_theme=dark") ? true
                : Theme.of(this, Native.cached(this)).dark;
        ThemeBarsPlugin.apply(this, dark);
        WebView w = getBridge().getWebView();

        // Back = web history back: closes the top sheet / dialog / menu first, then the page (#91, layers.ts).
        // Enabled only while there is web history, so at the first page the system takes Back and shows the
        // predictive back-to-home preview (enableOnBackInvokedCallback in the manifest).
        // #585: history.back() from the page, not canGoBack()/goBack(): those can ignore a sheet's pushState entry
        // on a cold start.
        OnBackPressedCallback back = new OnBackPressedCallback(false) {
            @Override
            public void handleOnBackPressed() {
                w.evaluateJavascript("history.back()", null);
            }
        };
        getOnBackPressedDispatcher().addCallback(this, back);
        getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
            @Override
            public void doUpdateVisitedHistory(WebView v, String url, boolean reload) {
                super.doUpdateVisitedHistory(v, url, reload);
                WebBackForwardList h = v.copyBackForwardList(); // pushState (sheets, dialogs) lands here too
                int i = h.getCurrentIndex();
                back.setEnabled(i >= 0 && canBack(i, h.getItemAtIndex(i).getUrl(),
                        i > 0 ? h.getItemAtIndex(i - 1).getUrl() : null, getBridge().getErrorUrl()));
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                if (isRetry(req.getUrl().toString(), getBridge().getErrorUrl())) { // #564: "Try again"
                    v.loadUrl(getBridge().getAppUrl());
                    return true;
                }
                return super.shouldOverrideUrlLoading(v, req);
            }

            @Override
            public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse res) {
                // #604: Capacitor shows the offline page for any HTTP error; a 4xx has the server's own page
                if (showOffline(res.getStatusCode())) super.onReceivedHttpError(v, req, res);
            }
        });

        // attachment downloads (the WebView ignores them by default); the session cookie goes along
        w.setDownloadListener((url, ua, disposition, mime, length) -> {
            try {
                DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url))
                        .addRequestHeader("User-Agent", ua)
                        .setMimeType(mime)
                        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                        .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, URLUtil.guessFileName(url, disposition, mime));
                String ck = CookieManager.getInstance().getCookie(url);
                if (ck != null) r.addRequestHeader("Cookie", ck);
                getSystemService(DownloadManager.class).enqueue(r);
                Toast.makeText(this, "Downloading…", Toast.LENGTH_SHORT).show();
            } catch (Exception e) { // Android 8–9 without storage permission
                Toast.makeText(this, "Couldn't download. Open it in a browser instead.", Toast.LENGTH_LONG).show();
            }
        });

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 1);
        Reminders.channel(this);
        SyncWorker.schedule(this);
        openPath(getIntent());
    }

    /** offline.html's button goes to "retry" beside itself */
    static boolean isRetry(String url, String errorUrl) {
        return errorUrl != null && url.equals(errorUrl.substring(0, errorUrl.lastIndexOf('/') + 1) + "retry");
    }

    /** is Back ours? Not at the first page, and never from or to the offline page (the system goes home) */
    static boolean canBack(int index, String url, String previousUrl, String errorUrl) {
        return index > 0 && !url.equals(errorUrl) && !previousUrl.equals(errorUrl);
    }

    static boolean showOffline(int status) {
        return status >= 500;
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        openPath(i);
    }

    @Override
    public void onResume() {
        super.onResume();
        // text follows the system font size (Settings › Display › Font size), also when changed while away (#116)
        getBridge().getWebView().getSettings()
                .setTextZoom(Math.round(getResources().getConfiguration().fontScale * 100));
        Updater.maybePrompt(this);
    }

    @Override
    public void onPause() {
        super.onPause();
        CookieManager.getInstance().flush(); // the worker reads the session cookie from disk
        SyncWorker.now(this); // widgets + alarms pick up what was just changed
    }

    /** widget / notification / shortcut taps carry a server path; ACTION_SEND shares text/link into Keep (#117) */
    private void openPath(Intent i) {
        if (i == null) return;
        if (Intent.ACTION_SEND.equals(i.getAction()) && "text/plain".equals(i.getType())) {
            String subj = i.getStringExtra(Intent.EXTRA_SUBJECT);
            String txt = i.getStringExtra(Intent.EXTRA_TEXT);
            i.setAction(Intent.ACTION_MAIN);
            Uri.Builder b = Uri.parse(Native.base(this) + "/keep").buildUpon().appendQueryParameter("share", "1");
            if (subj != null && !subj.isEmpty()) b.appendQueryParameter("title", subj);
            if (txt != null && !txt.isEmpty()) b.appendQueryParameter("text", txt);
            WebView w = getBridge().getWebView();
            final String url = b.build().toString();
            w.post(() -> w.loadUrl(url));
            return;
        }
        String p = i.getStringExtra("path");
        if (p == null || !p.startsWith("/") || p.startsWith("//")) return;
        i.removeExtra("path");
        WebView w = getBridge().getWebView();
        w.post(() -> w.loadUrl(Native.base(this) + p));
    }
}
