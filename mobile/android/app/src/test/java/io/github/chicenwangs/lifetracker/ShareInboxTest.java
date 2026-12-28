package io.github.chicenwangs.lifetracker;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;

import androidx.test.core.app.ApplicationProvider;

import org.json.JSONArray;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/** #732 #734: shares wait on the device until the site has saved them. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class ShareInboxTest {
    final Context c = ApplicationProvider.getApplicationContext();

    @Test
    public void keepsSharesInOrderUntilDone() throws Exception {
        ShareInboxPlugin.add(c, "subject", "first");
        ShareInboxPlugin.add(c, null, "first");
        JSONArray q = ShareInboxPlugin.list(c);
        assertEquals(2, q.length());
        String id = q.getJSONObject(0).getString("id");
        assertTrue(("kn_" + id).matches("kn_[0-9a-z]{8,40}"));
        assertEquals("subject", q.getJSONObject(0).getString("title"));
        assertEquals("", q.getJSONObject(1).getString("title"));
        ShareInboxPlugin.remove(c, id);
        assertEquals(1, ShareInboxPlugin.list(c).length());
        ShareInboxPlugin.wipe(c);
        assertEquals(0, ShareInboxPlugin.list(c).length());
    }

    @Test
    public void theBackgroundSignedOutCleanupKeepsAWaitingShare() {
        ShareInboxPlugin.add(c, null, "shared while signed out");
        SessionPlugin.wipe(c, true);
        assertEquals(1, ShareInboxPlugin.list(c).length());
    }

    @Test
    public void backgroundWipeKeepsOfflineQueueAndSignOutClearsIt() {
        c.getSharedPreferences(OfflineStorePlugin.PREFS, 0).edit().putString("q", "[{\"id\":1}]").commit();
        SessionPlugin.wipe(c, true);
        assertEquals("[{\"id\":1}]", c.getSharedPreferences(OfflineStorePlugin.PREFS, 0).getString("q", null));
        SessionPlugin.wipe(c, false);
        assertNull(c.getSharedPreferences(OfflineStorePlugin.PREFS, 0).getString("q", null));
    }

    @Test
    public void onlyTheAppsOwnSiteIsTheSameOrigin() {
        String base = "https://planner.example.org";
        assertTrue(ShareInboxPlugin.sameOrigin(base + "/keep", base));
        assertFalse(ShareInboxPlugin.sameOrigin("https://planner.example.org.evil.test/", base));
        assertFalse(ShareInboxPlugin.sameOrigin("http://planner.example.org/", base));
        assertFalse(ShareInboxPlugin.sameOrigin("http://localhost/offline.html", base));
        assertFalse(ShareInboxPlugin.sameOrigin(null, base));
    }

    @Test
    public void theAddressIsOnlyUsedForAnOlderSiteAndAShortText() {
        assertTrue(ShareInboxPlugin.byAddress("lt_theme=dark", 500));
        assertTrue(ShareInboxPlugin.byAddress(null, 500));
        assertFalse(ShareInboxPlugin.byAddress("lt_theme=dark; lt_share=1", 500));
        assertFalse(ShareInboxPlugin.byAddress(null, 20_000));
    }
}
