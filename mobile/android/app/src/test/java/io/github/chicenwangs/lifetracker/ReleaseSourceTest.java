package io.github.chicenwangs.lifetracker;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** The in-app updater must keep working after the repo rename (lifetracker -> DudiAri) and trust nothing else. */
public class ReleaseSourceTest {
    @Test
    public void latestUsesTheRepositoryIdNotTheName() {
        assertEquals("https://api.github.com/repositories/1447937925/releases/latest", ReleaseSource.LATEST);
    }

    @Test
    public void acceptsNewRepoName() {
        assertTrue(ReleaseSource.isReleaseApk("https://github.com/chicenwangs/DudiAri/releases/download/v4.1.0/life-tracker-4.1.0.apk"));
        assertTrue(ReleaseSource.isReleaseApk("https://github.com/chicenwangs/DudiAri/releases/download/v4.1.1/life-tracker-4.1.1.apk"));
    }

    @Test
    public void acceptsOldRepoName() {
        assertTrue(ReleaseSource.isReleaseApk("https://github.com/chicenwangs/lifetracker/releases/download/v4.0.0/life-tracker-4.0.0.apk"));
    }

    @Test
    public void rejectsOtherOwnerRepoOrHost() {
        String[] bad = {
            null,
            "",
            "https://github.com/evil/DudiAri/releases/download/v4.1.1/life-tracker-4.1.1.apk",
            "https://github.com/chicenwangs/other/releases/download/v4.1.1/life-tracker-4.1.1.apk",
            "https://github.com/chicenwangs/DudiAri2/releases/download/v4.1.1/life-tracker-4.1.1.apk",
            "https://github.com/chicenwangs/lifetracker-fork/releases/download/v4.1.1/x.apk",
            "https://github.com.evil.example/chicenwangs/DudiAri/releases/download/v4.1.1/x.apk",
            "https://evil.example/chicenwangs/DudiAri/releases/download/v4.1.1/x.apk",
            "https://objects.githubusercontent.com/chicenwangs/DudiAri/releases/download/v4.1.1/x.apk",
            "http://github.com/chicenwangs/DudiAri/releases/download/v4.1.1/life-tracker-4.1.1.apk",
            "https://api.github.com/repos/chicenwangs/DudiAri/releases/download/v4.1.1/x.apk",
        };
        for (String u : bad) assertFalse(String.valueOf(u), ReleaseSource.isReleaseApk(u));
    }

    @Test
    public void rejectsTricksAfterTheRightPrefix() {
        String p = "https://github.com/chicenwangs/DudiAri/releases/download/";
        String[] bad = {
            p,
            p + "life-tracker-4.1.1.apk",
            p + "../../../evil/repo/releases/download/v1/x.apk",
            p + "v4.1.1/../x.apk",
            p + "../v4.1.1/x.apk",
            p + "v4.1.1/sub/x.apk",
            p + "v4.1.1/x.apk?x=1",
            p + "v4.1.1/x.apk#frag",
            p + "v4.1.1/x%2Fy.apk",
            p + "v4.1.1/x.zip",
        };
        for (String u : bad) assertFalse(u, ReleaseSource.isReleaseApk(u));
    }
}
