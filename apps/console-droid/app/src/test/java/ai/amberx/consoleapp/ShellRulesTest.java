package ai.amberx.consoleapp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

public class ShellRulesTest {
    private static final String DESKTOP = "https://devconsole.amberxai.com/";
    private static final String CONSOLE = "https://console.amberxai.com/";

    @Before public void theDefaultChoice() { OpensRules.current = OpensRules.DEFAULT; }
    @After public void backToTheDefault() { OpensRules.current = OpensRules.DEFAULT; }

    // Brett, Dec 26 2026: "the phone app points to the desktop, not to the console"
    @Test public void theAppStartsOnTheDesktopUnlessTheOldConsoleIsChosen() {
        assertEquals(DESKTOP, ShellRules.home());
        OpensRules.current = OpensRules.CONSOLE;
        assertEquals(CONSOLE, ShellRules.home());
        assertEquals(CONSOLE, ShellRules.CONSOLE);
    }

    @Test public void ownSitesStayInside() {
        assertTrue(ShellRules.staysInside("https://console.amberxai.com/"));
        assertTrue(ShellRules.staysInside("https://devconsole.amberxai.com/"));
        assertTrue(ShellRules.staysInside("https://axhub.amberxai.com/auth/login?next=https%3A%2F%2Fdevconsole.amberxai.com%2F"));
        assertTrue(ShellRules.staysInside("https://amberxai.com/x"));
        assertTrue(ShellRules.staysInside("https://hub.amberxai.com:443/a?b=c"));
    }

    @Test public void otherSitesGoOutside() {
        assertFalse(ShellRules.staysInside("https://evil.com/"));
        assertFalse(ShellRules.staysInside("https://amberxai.com.evil.com/"));
        assertFalse(ShellRules.staysInside("https://evilamberxai.com/"));
        assertFalse(ShellRules.staysInside("https://devconsole.amberxai.com.evil.com/"));
        assertFalse(ShellRules.staysInside("http://devconsole.amberxai.com/"));
        assertFalse(ShellRules.staysInside("https://devconsole.amberxai.com:8443/"));
        assertFalse(ShellRules.staysInside("http://console.amberxai.com/"));
        assertFalse(ShellRules.staysInside("https://user:pw@console.amberxai.com/"));
        assertFalse(ShellRules.staysInside("https://console.amberxai.com:8443/"));
        assertFalse(ShellRules.staysInside("javascript:alert(1)"));
        assertFalse(ShellRules.staysInside(""));
        assertFalse(ShellRules.staysInside(null));
    }

    @Test public void allowedSaysWhy() {
        try { ShellRules.allowed("https://example.com/"); fail(); }
        catch (IllegalArgumentException e) { assertTrue(e.getMessage().contains("example.com")); }
    }

    @Test public void bridgeOnlyOnOwnSites() {
        assertTrue(ShellRules.bridgeAllowed("https://console.amberxai.com/?a=1"));
        // the new desktop's address gets the bridge exactly as the old console's does
        assertTrue(ShellRules.bridgeAllowed("https://devconsole.amberxai.com/"));
        assertTrue(ShellRules.bridgeAllowed("https://devconsole.amberxai.com/?x=1#top"));
        assertFalse(ShellRules.bridgeAllowed("file:///android_asset/offline.html"));
        assertFalse(ShellRules.bridgeAllowed("file:///android_asset/offline.html#to=https%3A%2F%2Fdevconsole.amberxai.com%2F"));
        assertFalse(ShellRules.bridgeAllowed("https://example.com/"));
        // and no address outside amberxai.com, however it is dressed up
        assertFalse(ShellRules.bridgeAllowed("https://devconsole.amberxai.com.example.com/"));
        assertFalse(ShellRules.bridgeAllowed("https://example.com/?next=https://devconsole.amberxai.com/"));
        assertFalse(ShellRules.bridgeAllowed("https://devconsole.amberxai.com@example.com/"));
        assertFalse(ShellRules.bridgeAllowed("http://devconsole.amberxai.com/"));
        assertFalse(ShellRules.bridgeAllowed("https://devconsole-amberxai.com/"));
    }

    @Test public void aLinkThatNamesNoAddressGoesWhereTheChoiceSays() {
        for (String opens : OpensRules.VALUES) {
            OpensRules.current = opens;
            String home = OpensRules.home(opens);
            assertEquals(home, ShellRules.deepLink(null));
            assertEquals(home, ShellRules.deepLink(""));
            assertEquals(home, ShellRules.deepLink("  "));
            assertEquals(home, ShellRules.deepLink("axf-console://nothing"));
            assertEquals(home, ShellRules.deepLink("axf-console://open/"));
            assertEquals(home, ShellRules.deepLink("https://example.com/"));
        }
    }

    @Test public void aLinkThatNamesAnAddressOpensThatAddressWhateverTheChoice() {
        for (String opens : OpensRules.VALUES) {
            OpensRules.current = opens;
            assertEquals("https://console.amberxai.com/builds", ShellRules.deepLink("https://console.amberxai.com/builds"));
            assertEquals(CONSOLE, ShellRules.deepLink(CONSOLE));
            assertEquals(DESKTOP, ShellRules.deepLink(DESKTOP));
            assertEquals("https://devconsole.amberxai.com/?window=build-studio", ShellRules.deepLink("https://devconsole.amberxai.com/?window=build-studio"));
            assertEquals("https://axhub.amberxai.com/apps", ShellRules.deepLink("https://axhub.amberxai.com/apps"));
        }
    }

    // only the old console understands these, so they go there even with the desktop chosen
    @Test public void theOldConsolesOwnLinksGoToTheOldConsole() {
        for (String opens : OpensRules.VALUES) {
            OpensRules.current = opens;
            assertEquals(CONSOLE + "?axf-open=settings.plugins", ShellRules.deepLink("axf-console://open/settings.plugins"));
            assertEquals(CONSOLE + "?axf-open=view%3Aapprovals", ShellRules.deepLink("axf-console://open/view:approvals/"));
            assertEquals(CONSOLE + "?axf-cmd=search&q=plan%20studio", ShellRules.deepLink("axf-console://search/plan%20studio"));
            assertEquals(CONSOLE + "?axf-cmd=search&q=a%2Bb", ShellRules.deepLink("AXF-CONSOLE://search/a+b"));
        }
    }

    @Test public void whichLinksOnlyTheOldConsoleUnderstands() {
        assertTrue(ShellRules.oldConsoleOnly("axf-console://open/settings.plugins"));
        assertTrue(ShellRules.oldConsoleOnly("AXF-CONSOLE://search/a+b"));
        assertTrue(ShellRules.oldConsoleOnly("https://console.amberxai.com/?axf-open=view:approvals"));
        assertTrue(ShellRules.oldConsoleOnly("https://console.amberxai.com/?x=1&axf-cmd=cq-19ab"));
        // a plain old console page is just an address; the desktop, the hub, tabs and the Opens link are not console links
        assertFalse(ShellRules.oldConsoleOnly("https://console.amberxai.com/builds"));
        assertFalse(ShellRules.oldConsoleOnly(CONSOLE));
        assertFalse(ShellRules.oldConsoleOnly("https://devconsole.amberxai.com/?axf-open=view:approvals"));
        assertFalse(ShellRules.oldConsoleOnly("https://axhub.amberxai.com/auth/admin/approvals"));
        assertFalse(ShellRules.oldConsoleOnly("axf-console://tab/new"));
        assertFalse(ShellRules.oldConsoleOnly("axf-console://opens/console"));
        assertFalse(ShellRules.oldConsoleOnly("axf-console://open/"));
        assertFalse(ShellRules.oldConsoleOnly("https://example.com/?axf-open=x"));
        assertFalse(ShellRules.oldConsoleOnly(""));
        assertFalse(ShellRules.oldConsoleOnly(null));
    }

    @Test public void theShellSaysSoWhenALinkHadToGoToTheOldConsole() {
        String link = "axf-console://open/settings.plugins";
        assertEquals(OpensRules.OLD_CONSOLE_ONLY, ShellRules.notice(OpensRules.DESKTOP, link));
        assertEquals(OpensRules.OLD_CONSOLE_ONLY, ShellRules.notice(OpensRules.DESKTOP, "https://console.amberxai.com/?axf-cmd=cq-1"));
        assertTrue(OpensRules.OLD_CONSOLE_ONLY.contains("old console"));
        // nothing to say when the old console is what he chose, or the link is an ordinary address
        assertEquals(null, ShellRules.notice(OpensRules.CONSOLE, link));
        assertEquals(null, ShellRules.notice(OpensRules.DESKTOP, "https://console.amberxai.com/builds"));
        assertEquals(null, ShellRules.notice(OpensRules.DESKTOP, DESKTOP));
        assertEquals(null, ShellRules.notice(OpensRules.DESKTOP, null));
    }

    // console-open-no-reload (Nov 23 2026): a wake or a show for a console that is already loaded never reloads it
    @Test public void aLoadedConsoleOpensItsOwnLinksWithoutAReload() {
        String on = "https://console.amberxai.com/";
        assertTrue(ShellRules.inPage(on, "https://console.amberxai.com/?axf-cmd=cq-19ab-0c1d2e&axf-open=view:axhub-apps"));
        assertTrue(ShellRules.inPage(on, "https://console.amberxai.com/?axf-open=view%3Aplan-studio-2"));
        assertTrue(ShellRules.inPage("https://console.amberxai.com/?x=1#top", "https://console.amberxai.com/?axf-cmd=cq-1"));
        assertTrue(ShellRules.inPage(on, ShellRules.deepLink("axf-console://open/approvals.view")));
        assertTrue(ShellRules.inPage(on, ShellRules.CONSOLE));
    }

    @Test public void everythingElseIsLoaded() {
        String on = "https://console.amberxai.com/";
        String wake = "https://console.amberxai.com/?axf-cmd=cq-1&axf-open=view:axhub-apps";
        // no console showing: the offline page, the hub's approvals page, nothing yet
        assertFalse(ShellRules.inPage("file:///android_asset/offline.html", wake));
        assertFalse(ShellRules.inPage("https://axhub.amberxai.com/auth/admin/approvals", wake));
        assertFalse(ShellRules.inPage("", wake));
        assertFalse(ShellRules.inPage(null, wake));
        // not a console link, or one that asks for a load
        assertFalse(ShellRules.inPage(on, "https://axhub.amberxai.com/auth/admin/approvals"));
        assertFalse(ShellRules.inPage(on, "https://console.amberxai.com/docs/guide"));
        assertFalse(ShellRules.inPage(on, "https://console.amberxai.com/?axf-cmd=search&q=plan"));
        assertFalse(ShellRules.inPage(on, "https://console.amberxai.com/?axf-refresh=abc"));
        assertFalse(ShellRules.inPage(on, "https://example.com/"));
        assertFalse(ShellRules.inPage(on, null));
        // the desktop takes no hand-off: a link is loaded there, and the desktop's own address is never the console's
        assertFalse(ShellRules.inPage(DESKTOP, wake));
        assertFalse(ShellRules.inPage(DESKTOP, DESKTOP));
        assertFalse(ShellRules.inPage(on, DESKTOP));
    }

    @Test public void theHandOffScriptCarriesTheLinkSafely() {
        String s = ShellRules.handOffScript("https://console.amberxai.com/?axf-open=view:a\"b</script>\n");
        assertTrue(s.contains("window.axfNative.open(\"https://console.amberxai.com/?axf-open=view:a\\\"b\\u003c/script>\\u000a\")"));
        assertFalse(s.contains("</script>"));
        assertEquals("\"\"", ShellRules.jsString(null));
        assertEquals("\"a\\\\b\"", ShellRules.jsString("a\\b"));
    }

    @Test public void backLeavesOnlyWithoutHistory() {
        assertEquals("back", ShellRules.back(true));
        assertEquals("leave", ShellRules.back(false));
    }

    @Test public void onlyTheConsoleItselfRunsConsoleActions() {
        assertTrue(ShellRules.onConsole("https://console.amberxai.com/"));
        assertTrue(ShellRules.onConsole("https://console.amberxai.com"));
        assertTrue(ShellRules.onConsole("https://console.amberxai.com/?axf-open=approvals.view"));
        assertTrue(ShellRules.onConsole("https://console.amberxai.com/builds#x"));
        // the hub's own pages stay inside the app but don't run the console's actions
        assertFalse(ShellRules.onConsole("https://axhub.amberxai.com/auth/admin/approvals"));
        // nor does the desktop: it is not the console, whichever is chosen
        assertFalse(ShellRules.onConsole(DESKTOP));
        OpensRules.current = OpensRules.CONSOLE;
        assertFalse(ShellRules.onConsole(DESKTOP));
        assertTrue(ShellRules.onConsole(CONSOLE));
        OpensRules.current = OpensRules.DESKTOP;
        assertTrue(ShellRules.onConsole(CONSOLE));
        assertFalse(ShellRules.onConsole("https://console.amberxai.com.evil.example/"));
        assertFalse(ShellRules.onConsole("file:///android_asset/offline.html"));
        assertFalse(ShellRules.onConsole(""));
        assertFalse(ShellRules.onConsole(null));
    }
}
