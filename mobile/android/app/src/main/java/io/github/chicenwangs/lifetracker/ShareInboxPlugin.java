package io.github.chicenwangs.lifetracker;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.UUID;

/**
 * #732 #734: text another app shares waits here, on the device, until the site has saved it as a Keep note.
 * The site reads it with window.Capacitor.Plugins.ShareInbox (app/src/lib/client/share.ts). Never logged.
 */
@CapacitorPlugin(name = "ShareInbox")
public class ShareInboxPlugin extends Plugin {
    private static final String PREFS = "lt_shares";
    private static final String KEY = "queue";

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, 0);
    }

    static synchronized JSONArray list(Context c) {
        try {
            return new JSONArray(prefs(c).getString(KEY, "[]"));
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    static synchronized void add(Context c, String title, String text) {
        try {
            JSONObject share = new JSONObject()
                    .put("id", UUID.randomUUID().toString().replace("-", "").substring(0, 26))
                    .put("title", title == null ? "" : title)
                    .put("text", text == null ? "" : text);
            prefs(c).edit().putString(KEY, list(c).put(share).toString()).commit();
        } catch (JSONException e) {
            throw new IllegalStateException("share not kept"); // only strings are put: cannot happen
        }
    }

    static synchronized void remove(Context c, String id) {
        JSONArray all = list(c), rest = new JSONArray();
        for (int i = 0; i < all.length(); i++) {
            JSONObject s = all.optJSONObject(i);
            if (s != null && !s.optString("id").equals(id)) rest.put(s);
        }
        prefs(c).edit().putString(KEY, rest.toString()).commit();
    }

    static synchronized void wipe(Context c) {
        prefs(c).edit().clear().commit();
    }

    /**
     * A site before this version only reads a share from the address; the new one says so with the lt_share cookie.
     * A long address is refused by the server (16 KB of headers), so it is never used for a long text.
     */
    static boolean byAddress(String cookies, int addressLength) {
        return addressLength <= 8000 && (cookies == null || !cookies.contains("lt_share=1"));
    }

    static boolean sameOrigin(String url, String base) {
        if (url == null) return false;
        Uri a = Uri.parse(url), b = Uri.parse(base);
        return a.getScheme() != null && a.getScheme().equals(b.getScheme())
                && a.getEncodedAuthority() != null && a.getEncodedAuthority().equals(b.getEncodedAuthority());
    }

    /** shares are for the app's own site only; the WebView's address is read on the UI thread */
    private void fromOwnSite(PluginCall call, Runnable run) {
        getActivity().runOnUiThread(() -> {
            if (sameOrigin(getBridge().getWebView().getUrl(), Native.base(getContext()))) run.run();
            else call.reject("not allowed");
        });
    }

    @PluginMethod
    public void pending(PluginCall call) {
        fromOwnSite(call, () -> call.resolve(new JSObject().put("shares", list(getContext()))));
    }

    @PluginMethod
    public void done(PluginCall call) {
        fromOwnSite(call, () -> {
            remove(getContext(), call.getString("id", ""));
            call.resolve();
        });
    }
}
