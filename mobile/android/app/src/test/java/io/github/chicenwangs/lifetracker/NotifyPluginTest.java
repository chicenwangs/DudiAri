package io.github.chicenwangs.lifetracker;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;

import androidx.test.core.app.ApplicationProvider;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/** #623: what Settings > Notifications is told about this phone */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class NotifyPluginTest {
    private final Context c = ApplicationProvider.getApplicationContext();
    private final NotificationManager nm = c.getSystemService(NotificationManager.class);

    @Test
    public void saysWhenAndroidBlocksTheApp() {
        shadowOf(nm).setNotificationsEnabled(true);
        assertTrue(NotifyPlugin.enabled(c));
        shadowOf(nm).setNotificationsEnabled(false);
        assertFalse(NotifyPlugin.enabled(c));
    }

    @Test
    public void saysWhenTheReminderChannelIsOff() {
        shadowOf(nm).setNotificationsEnabled(true);
        nm.createNotificationChannel(new NotificationChannel(Reminders.CHANNEL, "Reminders", NotificationManager.IMPORTANCE_NONE));
        assertFalse(NotifyPlugin.enabled(c));
    }
}
