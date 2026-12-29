package ai.amberx.consoleapp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.HashMap;
import java.util.Map;
import org.junit.Test;

public class OverlayRulesTest {
    @Test public void configReadsFullAndShortKeysAndClamps() {
        Map<String, Object> m = new HashMap<>();
        m.put("approvals-banner.overlay.on", "off");
        m.put("edge", "start");
        m.put("approvals-banner.overlay.top", 140);
        m.put("size", "LARGE");
        m.put("expand", "held");
        m.put("idleOpacity", "10");
        OverlayRules.Config c = OverlayRules.config(m);
        assertFalse(c.on);
        assertEquals("start", c.edge);
        assertEquals(90, c.top);
        assertEquals("large", c.size);
        assertEquals("held", c.expand);
        assertEquals(40, c.idleOpacity);
    }

    @Test public void configDefaults() {
        OverlayRules.Config c = OverlayRules.config(null);
        assertTrue(c.on);
        assertEquals("end", c.edge);
        assertEquals(30, c.top);
        assertEquals("every", c.expand);
        Map<String, Object> m = new HashMap<>();
        m.put("edge", "weird"); m.put("expand", "weird"); m.put("size", "huge"); m.put("top", "x");
        c = OverlayRules.config(m);
        assertEquals("end", c.edge);
        assertEquals("every", c.expand);
        assertEquals("small", c.size);
        assertEquals(30, c.top);
    }

    @Test public void barPopsPerSetting() {
        assertTrue(OverlayRules.popsBar("every", 1, 0));
        assertFalse(OverlayRules.popsBar("every", 0, 0));
        assertFalse(OverlayRules.popsBar("held", 2, 0));
        assertTrue(OverlayRules.popsBar("held", 2, 1));
        assertFalse(OverlayRules.popsBar("never", 5, 5));
    }

    @Test public void approvalsNeverFoldTheExpandedConsole() {
        OverlayRules.Config c = new OverlayRules.Config();
        assertEquals(OverlayRules.EXPANDED, OverlayRules.afterApprovals(OverlayRules.EXPANDED, c, 0, 0));
        assertEquals(OverlayRules.APPROVALS, OverlayRules.afterApprovals(OverlayRules.TOOLBAR, c, 1, 0));
        assertEquals(OverlayRules.TOOLBAR, OverlayRules.afterApprovals(OverlayRules.APPROVALS, c, 0, 0));
    }

    @Test public void texts() {
        assertEquals("", OverlayRules.barText(0, "x"));
        assertEquals("1 approval waits", OverlayRules.barText(1, ""));
        assertEquals("3 approvals wait", OverlayRules.barText(3, null));
        assertEquals("Run deploy", OverlayRules.barText(1, "Run deploy"));
        assertEquals("Run deploy — 2 more", OverlayRules.barText(3, " Run deploy "));
        assertEquals(60, OverlayRules.barText(1, "x".repeat(100)).length());
        assertEquals("", OverlayRules.badge(0));
        assertEquals("4", OverlayRules.badge(4));
        assertEquals("9+", OverlayRules.badge(12));
    }

    @Test public void dragAndPosition() {
        assertEquals("start", OverlayRules.edgeAfterDrag(100, 1080));
        assertEquals("end", OverlayRules.edgeAfterDrag(900, 1080));
        assertEquals(50, OverlayRules.topAfterDrag(1000, 2000));
        assertEquals(90, OverlayRules.topAfterDrag(1990, 2000));
        assertEquals(30, OverlayRules.topAfterDrag(5, 0));
        // never above the status bar / camera cutout
        assertEquals(120, OverlayRules.topPx(0, 2000, 120));
        assertEquals(600, OverlayRules.topPx(30, 2000, 120));
    }

    @Test public void verbs() {
        assertEquals(OverlayRules.EXPANDED, OverlayRules.verb(OverlayRules.TOOLBAR, "expand"));
        assertEquals(OverlayRules.TOOLBAR, OverlayRules.verb(OverlayRules.EXPANDED, "collapse"));
        assertEquals(OverlayRules.TOOLBAR, OverlayRules.verb(OverlayRules.EXPANDED, "toggle"));
        assertEquals(OverlayRules.EXPANDED, OverlayRules.verb(OverlayRules.APPROVALS, "approvals"));
        assertEquals(OverlayRules.APPROVALS, OverlayRules.verb(OverlayRules.APPROVALS, "nonsense"));
        assertEquals(100, OverlayRules.opacity(new OverlayRules.Config(), 2));
        assertEquals(85, OverlayRules.opacity(new OverlayRules.Config(), 0));
    }

    @Test public void dismissedBarStaysClosedUntilANewApprovalArrives() {
        OverlayRules.Config c = new OverlayRules.Config();
        // two wait, the bar was dismissed at two: closed
        assertEquals(OverlayRules.TOOLBAR, OverlayRules.afterApprovals(OverlayRules.TOOLBAR, c, 2, 0, 2));
        // one decided: still closed, and the dismissed count follows it down
        assertEquals(1, OverlayRules.dismissedAfter(2, 1));
        assertEquals(OverlayRules.TOOLBAR, OverlayRules.afterApprovals(OverlayRules.TOOLBAR, c, 1, 0, 1));
        // a new one arrives: the bar pops again
        assertEquals(OverlayRules.APPROVALS, OverlayRules.afterApprovals(OverlayRules.TOOLBAR, c, 2, 0, 1));
        // the expanded console is never folded by an update
        assertEquals(OverlayRules.EXPANDED, OverlayRules.afterApprovals(OverlayRules.EXPANDED, c, 5, 0, 0));
        assertEquals(0, OverlayRules.dismissedAfter(3, 0));
    }

    @Test public void dismissVerbFoldsTheBarButNotTheConsole() {
        assertEquals(OverlayRules.TOOLBAR, OverlayRules.verb(OverlayRules.APPROVALS, "dismiss"));
        assertEquals(OverlayRules.EXPANDED, OverlayRules.verb(OverlayRules.EXPANDED, "dismiss"));
    }

    /**
     * Brett, Dec 26 2026: the Phone Connect bubble did not show over the console. The floating full screen is a
     * window over other apps; over the app's own screen it covered everything floating above the app and stayed.
     */
    @Test public void theFloatingFormNeverGoesUpOverTheAppsOwnScreen() {
        for (String now : new String[] { OverlayRules.TOOLBAR, OverlayRules.APPROVALS })
            for (String verb : new String[] { "expand", "toggle", "approvals" }) {
                assertEquals(now + " " + verb, now, OverlayRules.verb(now, verb, true));
                assertEquals(now + " " + verb, OverlayRules.EXPANDED, OverlayRules.verb(now, verb, false)); // over another app: as before
            }
        // everything else is the same with the app in front
        assertEquals(OverlayRules.TOOLBAR, OverlayRules.verb(OverlayRules.APPROVALS, "dismiss", true));
        assertEquals(OverlayRules.TOOLBAR, OverlayRules.verb(OverlayRules.APPROVALS, "collapse", true));
        // one that is already up can still be folded, and is not folded by a verb that keeps it up
        assertEquals(OverlayRules.TOOLBAR, OverlayRules.verb(OverlayRules.EXPANDED, "collapse", true));
        assertEquals(OverlayRules.TOOLBAR, OverlayRules.verb(OverlayRules.EXPANDED, "toggle", true));
        assertEquals(OverlayRules.EXPANDED, OverlayRules.verb(OverlayRules.EXPANDED, "expand", true));
        assertEquals(OverlayRules.EXPANDED, OverlayRules.verb(OverlayRules.EXPANDED, "approvals", true));
    }

    /** Every way in goes through the rule: the service asks it with whether the app's own screen is in front. */
    @Test public void theServiceAsksWithTheAppInFront() throws Exception {
        String svc = new String(java.nio.file.Files.readAllBytes(java.nio.file.Paths.get("src/main/java/ai/amberx/consoleapp/OverlayService.java")), java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(svc.contains("running.show(OverlayRules.verb(state, verb, ContentUpdate.appVisible));"));
        assertFalse(svc.contains("OverlayRules.verb(state, verb)"));
    }
}
