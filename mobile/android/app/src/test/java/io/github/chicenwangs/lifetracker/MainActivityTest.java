package io.github.chicenwangs.lifetracker;

import static org.junit.Assert.assertEquals;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.os.Bundle;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.ServiceWorkerWebSettings;

import androidx.test.core.app.ApplicationProvider;
import androidx.work.Configuration;
import androidx.work.WorkManager;

import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowWebView;

/** A share is taken once: Capacitor hands the launch intent to onNewIntent from inside super.onCreate. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35, shadows = MainActivityTest.NoServiceWorkers.class)
public class MainActivityTest {
    /** Capacitor's Bridge asks for this and Robolectric has no WebView provider */
    @Implements(ServiceWorkerController.class)
    public static class NoServiceWorkers {
        @Implementation
        protected static ServiceWorkerController getInstance() {
            return new ServiceWorkerController() {
                @Override
                public ServiceWorkerWebSettings getServiceWorkerWebSettings() {
                    return null;
                }

                @Override
                public void setServiceWorkerClient(ServiceWorkerClient client) {}
            };
        }
    }

    final Context c = ApplicationProvider.getApplicationContext();

    @Before
    public void whatTheBridgeNeeds() {
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        try {
            WorkManager.initialize(c, new Configuration.Builder().build()); // onCreate schedules the sync
        } catch (IllegalStateException alreadyDone) {
            // one instance per test JVM
        }
    }

    private Intent share() {
        return new Intent(c, MainActivity.class).setAction(Intent.ACTION_SEND).setType("text/plain")
                .putExtra(Intent.EXTRA_TEXT, "x".repeat(9000)); // too long for an address: waits in the inbox
    }

    private int waiting(Intent launch, Bundle state) {
        Robolectric.buildActivity(MainActivity.class, launch).create(state);
        return ShareInboxPlugin.list(c).length();
    }

    @Test
    public void aFreshShareIsTakenOnce() {
        assertEquals(1, waiting(share(), null));
    }

    @Test
    public void aShareReopenedFromRecentsIsNotTakenAgain() {
        assertEquals(0, waiting(share().addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY), null));
    }

    @Test
    public void aRecreatedActivityDoesNotTakeItsShareAgain() {
        assertEquals(0, waiting(share(), new Bundle()));
    }

    @Test
    public void aWidgetPathStillOpensAsBefore() {
        Intent tap = new Intent(c, MainActivity.class).putExtra("path", "/keep")
                .addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY);
        MainActivity a = Robolectric.buildActivity(MainActivity.class, tap).create(null).visible().get(); // post() waits for the window
        Shadows.shadowOf(a.getMainLooper()).idle();
        assertEquals(Native.base(c) + "/keep",
                Shadows.shadowOf(a.getBridge().getWebView()).getLastLoadedUrl());
    }
}
