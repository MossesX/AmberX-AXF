package ai.amberx.consoleapp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/**
 * A tap on the floating toolbar (Brett, Nov 23 2026: "When there's notifications on the overlay and I click it, it
 * should bring me to the approvals, not to the console"): the approvals page while something waits, the page that was
 * showing when nothing does. The way back from the approvals page is the start page of the Opens choice (Brett,
 * Dec 26 2026: the desktop, or the old console).
 */
public class OverlayTapTest {
    private static final String APPROVALS = "https://axhub.amberxai.com/auth/admin/approvals";
    private static final String DESKTOP = "https://devconsole.amberxai.com/";
    private static final String CONSOLE = "https://console.amberxai.com/";

    @Before public void theDefaultChoice() { OpensRules.current = OpensRules.DEFAULT; }
    @After public void backToTheDefault() { OpensRules.current = OpensRules.DEFAULT; }

    @Test public void aTapWithSomethingWaitingOpensTheApprovalsPage() {
        assertEquals("approvals", OverlayRules.tapVerb(OverlayRules.TOOLBAR, 2));
        assertEquals("approvals", OverlayRules.tapVerb(OverlayRules.APPROVALS, 1));
        // the verb opens the overlay on axHub's approvals page, one of Brett's own sites
        assertEquals(OverlayRules.EXPANDED, OverlayRules.verb(OverlayRules.TOOLBAR, OverlayRules.tapVerb(OverlayRules.TOOLBAR, 2)));
        assertEquals(APPROVALS, OverlayContract.APPROVALS_URL);
        assertEquals(APPROVALS, OverlayRules.approvalsPage(DESKTOP));
        assertEquals(APPROVALS, OverlayRules.approvalsPage(CONSOLE));
        assertEquals(APPROVALS, OverlayRules.approvalsPage(""));
        assertEquals(APPROVALS, OverlayRules.approvalsPage(null));
        assertTrue(ShellRules.staysInside(OverlayContract.APPROVALS_URL));
    }

    @Test public void aTapWithNothingWaitingOpensThePageThatWasShowing() {
        assertEquals("expand", OverlayRules.tapVerb(OverlayRules.TOOLBAR, 0));
        assertEquals("expand", OverlayRules.tapVerb(OverlayRules.TOOLBAR, -1));
        // whatever page shows stays, on either place
        assertNull(OverlayRules.homePage(DESKTOP));
        assertNull(OverlayRules.homePage(CONSOLE));
        assertNull(OverlayRules.homePage(CONSOLE + "?axf-open=settings.plugins"));
        assertNull(OverlayRules.homePage("https://console.amberxai.com/builds"));
    }

    @Test public void theWayBackFromTheApprovalsPageIsWhatTheAppOpens() {
        assertEquals(DESKTOP, OverlayRules.homePage(APPROVALS));
        assertEquals(DESKTOP, OverlayRules.homePage(APPROVALS + "/3bd88d9d-1c6d-47cb-b3ea-5fc29cb166cb"));
        OpensRules.current = OpensRules.CONSOLE;
        assertEquals(CONSOLE, OverlayRules.homePage(APPROVALS));
        assertEquals(CONSOLE, OverlayRules.homePage(APPROVALS + "?tab=held"));
    }

    // approvals and vetoes keep reaching him with the desktop showing: the list is the hub's, so the card is the hub's page
    @Test public void aCardOpensOnTheHubsPageWithTheDesktopAndInTheOldConsoleOtherwise() {
        assertEquals(OverlayRules.CARD_HUB, OverlayRules.cardOpens(OpensRules.DESKTOP, DESKTOP));
        assertEquals(OverlayRules.CARD_HUB, OverlayRules.cardOpens(OpensRules.DESKTOP, "file:///android_asset/offline.html"));
        assertEquals(OverlayRules.CARD_HUB, OverlayRules.cardOpens(OpensRules.DESKTOP, APPROVALS));
        assertEquals(OverlayRules.CARD_HUB, OverlayRules.cardOpens(OpensRules.DESKTOP, ""));
        assertEquals(OverlayRules.CARD_HUB, OverlayRules.cardOpens(OpensRules.DESKTOP, null));
        // an old console page that is showing keeps its own card, with no reload, whatever is chosen
        assertEquals(OverlayRules.CARD_EVENT, OverlayRules.cardOpens(OpensRules.DESKTOP, "https://console.amberxai.com/builds"));
        assertEquals(OverlayRules.CARD_EVENT, OverlayRules.cardOpens(OpensRules.CONSOLE, CONSOLE));
        // the old console chosen but not showing: its link loads it on the card
        assertEquals(OverlayRules.CARD_CONSOLE, OverlayRules.cardOpens(OpensRules.CONSOLE, DESKTOP));
        assertEquals(OverlayRules.CARD_CONSOLE, OverlayRules.cardOpens(OpensRules.CONSOLE, "file:///android_asset/offline.html"));
        assertEquals(CONSOLE + "?axf-open=approvals.view", ShellRules.deepLink(OverlayContract.approvalsLink()));
    }

    @Test public void aTapOnTheExpandedOverlayFoldsItWhateverWaits() {
        assertEquals("collapse", OverlayRules.tapVerb(OverlayRules.EXPANDED, 0));
        assertEquals("collapse", OverlayRules.tapVerb(OverlayRules.EXPANDED, 3));
        assertEquals(OverlayRules.TOOLBAR, OverlayRules.verb(OverlayRules.EXPANDED, OverlayRules.tapVerb(OverlayRules.EXPANDED, 3)));
    }

    @Test public void theApprovalsPageAlreadyShowingKeepsItsPlace() {
        assertNull(OverlayRules.approvalsPage(APPROVALS));
        assertNull(OverlayRules.approvalsPage(APPROVALS + "?tab=held"));
        assertNull(OverlayRules.approvalsPage(APPROVALS + "/3bd88d9d-1c6d-47cb-b3ea-5fc29cb166cb"));
        assertTrue(OverlayRules.onApprovalsPage(APPROVALS + "#top"));
        // look-alikes are not the approvals page
        assertFalse(OverlayRules.onApprovalsPage(APPROVALS + "-old"));
        assertFalse(OverlayRules.onApprovalsPage("https://axhub.amberxai.com/auth/admin"));
        assertFalse(OverlayRules.onApprovalsPage("https://evil.example/auth/admin/approvals"));
    }
}
