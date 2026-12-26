package ai.amberx.consoleapp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class UpdateRulesTest {
    @Test public void findsTheEntryBundle() {
        assertEquals("/assets/index-AbC123.js", UpdateRules.entry("<head><script type=\"module\" crossorigin src=\"/assets/index-AbC123.js\"></script></head>"));
        assertEquals("/assets/index-Z.js", UpdateRules.entry("<script src='/assets/index-Z.js' type='module'></script>"));
        assertEquals("", UpdateRules.entry("<script src=\"/legacy.js\"></script>"));
        assertEquals("", UpdateRules.entry(null));
    }

    @Test public void comparesPathsNotUrls() {
        assertEquals("/assets/x.js", UpdateRules.path("https://console.amberxai.com/assets/x.js?v=2#a"));
        assertEquals("/assets/x.js", UpdateRules.path("assets/x.js"));
        assertEquals("", UpdateRules.path(null));
    }

    @Test public void checksAreSpaced() {
        assertTrue(UpdateRules.due(1000, 0, false));
        assertFalse(UpdateRules.due(UpdateRules.MIN_GAP_MS, 1, false));
        assertTrue(UpdateRules.due(UpdateRules.MIN_GAP_MS + 1, 1, false));
        assertTrue(UpdateRules.due(2, 1, true));
    }

    @Test public void reloadsOnlyWhenNobodyIsLooking() {
        assertEquals(UpdateRules.NONE, UpdateRules.action("/a.js", "/a.js", false));
        assertEquals(UpdateRules.NONE, UpdateRules.action("", "/a.js", false));
        assertEquals(UpdateRules.NONE, UpdateRules.action("/a.js", "", false));
        assertEquals(UpdateRules.RELOAD, UpdateRules.action("/a.js", "/b.js", false));
        assertEquals(UpdateRules.NOTIFY, UpdateRules.action("/a.js", "/b.js", true));
    }

    // Brett, Dec 26 2026: the check reads the old console's entry bundle and must not reload the desktop for it
    @Test public void onlyTheOldConsoleIsCheckedAndReloaded() {
        assertTrue(UpdateRules.watches("https://console.amberxai.com/"));
        assertTrue(UpdateRules.watches("https://console.amberxai.com/builds?x=1"));
        assertFalse(UpdateRules.watches("https://devconsole.amberxai.com/"));
        assertFalse(UpdateRules.watches("https://devconsole.amberxai.com/?window=build-studio"));
        assertFalse(UpdateRules.watches("https://axhub.amberxai.com/auth/admin/approvals"));
        assertFalse(UpdateRules.watches("file:///android_asset/offline.html#to=https%3A%2F%2Fdevconsole.amberxai.com%2F"));
        assertFalse(UpdateRules.watches(""));
        assertFalse(UpdateRules.watches(null));
        // the choice makes no difference: the desktop is never measured against the old console's bundle
        OpensRules.current = OpensRules.CONSOLE;
        try { assertFalse(UpdateRules.watches("https://devconsole.amberxai.com/")); }
        finally { OpensRules.current = OpensRules.DEFAULT; }
        // a page that is not watched has no bundle on record, so nothing is ever decided for it
        assertEquals(UpdateRules.NONE, UpdateRules.action("", "/assets/index-AbC123.js", false));
        assertEquals(UpdateRules.NONE, UpdateRules.action("", "/assets/index-AbC123.js", true));
        // the desktop's own entry module is not one the check understands as a new version of anything
        assertEquals("/main.mjs", UpdateRules.entry("<script type=\"module\" src=\"main.mjs\"></script>"));
        assertTrue(UpdateRules.NOT_WATCHED.contains("old console"));
    }

    @Test public void verbs() {
        assertTrue(UpdateRules.verb("check"));
        assertTrue(UpdateRules.verb("reload"));
        assertTrue(UpdateRules.verb("state"));
        assertFalse(UpdateRules.verb("install"));
    }
}
