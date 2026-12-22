package io.github.chicenwangs.lifetracker;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

/** Every 15 min (and when the app goes to the background): fetch /api/native, redraw widgets, set reminder alarms. */
public class SyncWorker extends Worker {
    public SyncWorker(@NonNull Context c, @NonNull WorkerParameters p) {
        super(c, p);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context c = getApplicationContext();
        Reminders.flushQueue(c);
        Native.Reply r = Native.fetch(Native.base(c) + "/api/native", true);
        Answer a = judge(r.status, r.body);
        // signed out: nothing private stays (#201). The queued actions wait for the next sign-in (#742).
        if (a == Answer.SIGNED_OUT) SessionPlugin.wipe(c, true);
        else if (a == Answer.GOOD) {
            c.getSharedPreferences(Native.PREFS, 0).edit().putString("sync", r.body.toString()).putBoolean("signedOut", false).apply();
            Reminders.schedule(c, r.body.optJSONArray("reminders"), r.body.optJSONObject("digest"));
        }
        // anything else: widgets keep the last copy, alarms already set stay set (#738)
        Widgets.updateAll(c);
        return Result.success();
    }

    enum Answer { GOOD, SIGNED_OUT, KEEP }

    static Answer judge(int status, JSONObject body) {
        if (status == 401) return Answer.SIGNED_OUT;
        boolean whole = body != null && body.has("day") && body.optJSONArray("reminders") != null;
        return status == 200 && whole ? Answer.GOOD : Answer.KEEP;
    }

    private static Constraints online() {
        return new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
    }

    /** the 15-min heartbeat (Android's shortest period) */
    static void schedule(Context c) {
        PeriodicWorkRequest r = new PeriodicWorkRequest.Builder(SyncWorker.class, 15, TimeUnit.MINUTES).setConstraints(online()).build();
        WorkManager.getInstance(c).enqueueUniquePeriodicWork("sync", ExistingPeriodicWorkPolicy.KEEP, r);
    }

    /** one extra run soon, e.g. after edits in the app */
    static void now(Context c) {
        OneTimeWorkRequest r = new OneTimeWorkRequest.Builder(SyncWorker.class).setConstraints(online()).build();
        WorkManager.getInstance(c).enqueueUniqueWork("sync-now", ExistingWorkPolicy.REPLACE, r);
    }
}
