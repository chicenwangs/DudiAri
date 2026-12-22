package io.github.chicenwangs.lifetracker;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** #623: window.Capacitor.Plugins.Notify for Settings › Notifications: may reminders show, and the system page. */
@CapacitorPlugin(name = "Notify")
public class NotifyPlugin extends Plugin {
    /** false = a reminder would not show: permission or app switch off, or the Reminders channel off */
    static boolean enabled(Context c) {
        if (!NotificationManagerCompat.from(c).areNotificationsEnabled()) return false;
        NotificationChannel ch = c.getSystemService(NotificationManager.class).getNotificationChannel(Reminders.CHANNEL);
        return ch == null || ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(new JSObject().put("enabled", enabled(getContext())));
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
        getActivity().startActivity(i);
        call.resolve();
    }
}
