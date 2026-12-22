package io.github.chicenwangs.lifetracker;

import java.util.regex.Pattern;

/**
 * Where the in-app updater looks for releases, and which APK links it trusts. Plain Java (no Android classes) so
 * a JVM unit test can check it.
 *
 * The repo was renamed from chicenwangs/lifetracker to chicenwangs/DudiAri (2026-12). GitHub now returns asset
 * links under the new name. Phones from before the rename ask the old name and follow GitHub's redirect; they
 * cannot get this fix by themselves (install 4.1.1 by hand once).
 */
final class ReleaseSource {
    private ReleaseSource() {}

    /** Repository id 1447937925 = chicenwangs/DudiAri. The numeric path survives a rename, the name path does not. */
    static final String LATEST = "https://api.github.com/repositories/1447937925/releases/latest";

    /** GitHub's own release download host (it redirects to its file CDN). Old and new repo name. */
    private static final String[] DOWNLOAD_PREFIXES = {
        "https://github.com/chicenwangs/DudiAri/releases/download/",
        "https://github.com/chicenwangs/lifetracker/releases/download/",
    };

    /** after a prefix: exactly "<tag>/<file>.apk", no "..", no query, no extra path */
    private static final Pattern REST = Pattern.compile("[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\\.apk");

    /** true only for a release APK link of this app's repository, under the old or the new name */
    static boolean isReleaseApk(String url) {
        if (url == null) return false;
        for (String p : DOWNLOAD_PREFIXES) {
            if (!url.startsWith(p)) continue;
            String rest = url.substring(p.length());
            return REST.matcher(rest).matches() && !rest.contains("..");
        }
        return false;
    }
}
