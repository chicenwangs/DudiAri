package io.github.chicenwangs.lifetracker;

import android.content.Context;
import android.content.SharedPreferences;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** #671: synchronous-commit SharedPreferences mirror for the offline queue so a force-stop never loses queued edits. */
@CapacitorPlugin(name = "OfflineStore")
public class OfflineStorePlugin extends Plugin {
    static final String PREFS = "lt_offline_queue";

    static void wipe(Context c) {
        c.getSharedPreferences(PREFS, 0).edit().clear().commit();
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, 0);
    }

    @PluginMethod
    public void set(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || value == null) {
            call.reject("key and value required");
            return;
        }
        prefs().edit().putString(key, value).commit();
        call.resolve();
    }

    @PluginMethod
    public void get(PluginCall call) {
        String key = call.getString("key");
        JSObject out = new JSObject();
        out.put("value", key != null ? prefs().getString(key, null) : null);
        call.resolve(out);
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String key = call.getString("key");
        if (key != null) prefs().edit().remove(key).commit();
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        wipe(getContext());
        call.resolve();
    }
}
