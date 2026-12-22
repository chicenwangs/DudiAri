package io.github.chicenwangs.lifetracker;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/** The decisions of the Android shell, as plain functions. */
@RunWith(RobolectricTestRunner.class) // real org.json
@Config(sdk = 35)
public class AppShellTest {
    private static final String ERR = "https://localhost/offline.html";
    private static final String APP = "https://app.example/today";

    @Test // #564
    public void offlinePageRetryIsRecognised() {
        assertTrue(MainActivity.isRetry("https://localhost/retry", ERR));
        assertFalse(MainActivity.isRetry(ERR, ERR));
        assertFalse(MainActivity.isRetry("https://app.example/retry", ERR));
        assertFalse(MainActivity.isRetry("https://localhost/retry", null));
    }

    @Test // #585
    public void backFollowsTheHistoryListNotCanGoBack() {
        assertTrue(MainActivity.canBack(1, APP, APP, ERR)); // a sheet's entry on the first page
        assertFalse(MainActivity.canBack(0, APP, null, ERR)); // first page: the system takes Back
        assertFalse(MainActivity.canBack(1, APP, ERR, ERR)); // after "Try again": not back to the offline page
        assertFalse(MainActivity.canBack(1, ERR, APP, ERR)); // on the offline page: leave the app
    }

    @Test // #604
    public void onlyServerErrorsShowTheOfflinePage() {
        for (int code : new int[] {400, 401, 403, 404, 410, 429}) assertFalse("" + code, MainActivity.showOffline(code));
        for (int code : new int[] {500, 502, 503, 530}) assertTrue("" + code, MainActivity.showOffline(code));
    }

    @Test // #741
    public void widgetTickTakesPlainAndRepeatingIds() {
        assertEquals("/api/items/itm_ab12", Widgets.tickPath("item", "itm_ab12"));
        assertEquals("/api/items/itm_ab12%402026-12-15", Widgets.tickPath("item", "itm_ab12@2026-12-15"));
        assertEquals("/api/blocks/blk_ab12%402026-12-15", Widgets.tickPath("block", "blk_ab12@2026-12-15"));
        for (String bad : new String[] {"", "itm_ab12@", "itm_ab12@today", "itm_ab12@2026-12-15/x", "../x", "itm_ab12?a=1"})
            assertNull(bad, Widgets.tickPath("item", bad));
    }

    @Test // #742
    public void reminderQueueKeepsOnlyWhatCanStillSucceed() {
        for (int code : new int[] {200, 201, 204, 400, 403, 404, 409, 410, 422})
            assertFalse("" + code, Reminders.keepQueued(code));
        for (int code : new int[] {0, 303, 401, 408, 429, 500, 502, 503})
            assertTrue("" + code, Reminders.keepQueued(code));
    }

    @Test // #738
    public void onlyACompleteAnswerReplacesAndOnly401SignsOut() throws Exception {
        org.json.JSONObject good = new org.json.JSONObject("{\"day\":\"2026-12-15\",\"reminders\":[]}");
        assertEquals(SyncWorker.Answer.GOOD, SyncWorker.judge(200, good));
        assertEquals(SyncWorker.Answer.SIGNED_OUT, SyncWorker.judge(401, null));
        assertEquals(SyncWorker.Answer.KEEP, SyncWorker.judge(200, null)); // not JSON
        assertEquals(SyncWorker.Answer.KEEP, SyncWorker.judge(200, new org.json.JSONObject("{}")));
        for (int code : new int[] {0, 303, 403, 404, 408, 429, 500, 502, 503})
            assertEquals("" + code, SyncWorker.Answer.KEEP, SyncWorker.judge(code, null));
    }
}
