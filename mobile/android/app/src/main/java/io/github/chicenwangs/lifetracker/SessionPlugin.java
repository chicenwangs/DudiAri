package io.github.chicenwangs.lifetracker;

import android.content.Context;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

/** #201: sign-out on a shared phone leaves nothing private behind (alarms, cached sync, queued taps, widgets). */
@CapacitorPlugin(name = "Session")
public class SessionPlugin extends Plugin {
    static void wipe(Context c) {
        Reminders.schedule(c, new JSONArray(), null); // cancels every alarm set (including the digest)
        NotificationManagerCompat.from(c).cancelAll();
        c.getSharedPreferences(Native.PREFS, 0).edit().remove("sync").remove("remQueue").putBoolean("signedOut", true).apply();
        OfflineStorePlugin.wipe(c);
        Widgets.updateAll(c);
    }

    @PluginMethod
    public void signOut(PluginCall call) {
        wipe(getContext());
        // not in wipe(): the background worker runs that while signed out, and a share made then must wait (#734)
        ShareInboxPlugin.wipe(getContext());
        call.resolve();
    }
}
