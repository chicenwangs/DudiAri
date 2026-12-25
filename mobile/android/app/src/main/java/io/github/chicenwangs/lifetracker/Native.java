package io.github.chicenwangs.lifetracker;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.webkit.CookieManager;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Shared bits: server address, GET with the WebView's sign-in cookie, cached sync, open-a-page intents. */
final class Native {
    private Native() {}

    static final String PREFS = "lt";

    static String base(Context c) {
        return c.getString(R.string.server_url);
    }

    /** status 0 = no answer; body = null unless it was a 200 with a JSON object */
    static final class Reply {
        int status;
        JSONObject body;
    }

    /** GET a JSON object. Server calls carry the WebView session cookie. null = offline, signed out or error. */
    static JSONObject get(Context c, String url, boolean signedIn) {
        return fetch(url, signedIn).body;
    }

    static Reply fetch(String url, boolean signedIn) {
        Reply r = new Reply();
        HttpURLConnection h = null;
        try {
            h = (HttpURLConnection) new URL(url).openConnection();
            h.setConnectTimeout(10_000);
            h.setReadTimeout(20_000);
            h.setRequestProperty("Accept", "application/json");
            if (signedIn) {
                String ck = CookieManager.getInstance().getCookie(url);
                if (ck != null) h.setRequestProperty("Cookie", ck);
            }
            r.status = h.getResponseCode();
            if (r.status != 200) return r;
            try (InputStream in = h.getInputStream()) {
                r.body = new JSONObject(new String(readAll(in), StandardCharsets.UTF_8));
            }
        } catch (Exception e) {
            // no answer, or a cut-off / non-JSON one: body stays null
        } finally {
            if (h != null) h.disconnect();
        }
        return r;
    }

    static boolean ok(int status) {
        return status >= 200 && status < 300;
    }

    /** PATCH a JSON body as the signed-in user (widget ticks). Origin = the server, as its write check wants. */
    static boolean patch(Context c, String path, JSONObject body) {
        return ok(send(c, "PATCH", path, body));
    }

    /** POST a JSON body as the signed-in user (reminder notification actions, #112). */
    static int post(Context c, String path, JSONObject body) {
        return send(c, "POST", path, body);
    }

    /** the HTTP status, 0 = no answer. A redirect (to sign in) is not followed: it is not a success. */
    private static int send(Context c, String method, String path, JSONObject body) {
        HttpURLConnection h = null;
        try {
            String url = base(c) + path;
            h = (HttpURLConnection) new URL(url).openConnection();
            h.setRequestMethod(method);
            h.setInstanceFollowRedirects(false);
            h.setConnectTimeout(10_000);
            h.setReadTimeout(20_000);
            h.setDoOutput(true);
            h.setRequestProperty("Content-Type", "application/json");
            h.setRequestProperty("Origin", base(c));
            String ck = CookieManager.getInstance().getCookie(url);
            if (ck != null) h.setRequestProperty("Cookie", ck);
            try (java.io.OutputStream out = h.getOutputStream()) {
                out.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            return h.getResponseCode();
        } catch (Exception e) {
            return 0;
        } finally {
            if (h != null) h.disconnect();
        }
    }

    static void saveCache(Context c, JSONObject j) {
        c.getSharedPreferences(PREFS, 0).edit().putString("sync", j.toString()).apply();
    }

    static byte[] readAll(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        return out.toByteArray();
    }

    /** last /api/native answer (widgets draw from it); empty object = never synced */
    static JSONObject cached(Context c) {
        try {
            return new JSONObject(c.getSharedPreferences(PREFS, 0).getString("sync", "{}"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    /** tap target: opens the app on a server path, e.g. /today or /keep?note=… */
    static PendingIntent open(Context c, String path, int requestCode) {
        Intent i = new Intent(c, MainActivity.class)
                .setAction(Intent.ACTION_VIEW)
                .putExtra("path", path)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, requestCode, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
