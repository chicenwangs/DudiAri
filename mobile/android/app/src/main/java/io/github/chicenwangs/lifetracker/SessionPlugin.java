package io.github.chicenwangs.lifetracker;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

/** #201: sign-out on a shared phone leaves nothing private behind (alarms, cached sync, queued taps, widgets). */
@CapacitorPlugin(name = "Session")
public class SessionPlugin extends Plugin {
    static void wipe(Context c, boolean keepQueue) {
        Reminders.schedule(c, new JSONArray(), null); // cancels every alarm set (including the digest)
        NotificationManagerCompat.from(c).cancelAll();
        SharedPreferences.Editor e = c.getSharedPreferences(Native.PREFS, 0).edit().remove("sync").putBoolean("signedOut", true);
        if (!keepQueue) e.remove("remQueue"); // only ids and "done"/"snooze"; the server drops another account's
        e.apply();
        if (!keepQueue) OfflineStorePlugin.wipe(c);
        Widgets.updateAll(c);
    }

    @PluginMethod
    public void signOut(PluginCall call) {
        wipe(getContext(), false);
        // not in wipe(): the background worker runs that while signed out, and a share made then must wait (#734)
        ShareInboxPlugin.wipe(getContext());
        call.resolve();
    }
}
