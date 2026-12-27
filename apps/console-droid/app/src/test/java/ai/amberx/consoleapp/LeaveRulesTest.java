package ai.amberx.consoleapp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Leaving the desktop: a triple tap, the hold menu or voice ({@code leave()}), and Back (desktop-leave@1, Dec 26 2026). */
public class LeaveRulesTest {
    @Test public void theFloatingFullScreenFoldsToItsButton() {
        assertEquals(LeaveRules.FOLD, LeaveRules.how(true, false));
        assertEquals(LeaveRules.FOLD, LeaveRules.how(true, true));
    }

    @Test public void theOrdinaryAppGoesToWhatWasBehindIt() {
        assertEquals(LeaveRules.AWAY, LeaveRules.how(false, true));
    }

    @Test public void nothingOnScreenIsAPlainNo() {
        assertNull(LeaveRules.how(false, false));
        assertTrue(LeaveRules.answer(null).contains("\"ok\":false"));
        assertTrue(LeaveRules.answer(null).contains("nothing to put away"));
        assertEquals("{\"ok\":true,\"left\":\"fold\"}", LeaveRules.answer(LeaveRules.FOLD));
        assertEquals("{\"ok\":true,\"left\":\"away\"}", LeaveRules.answer(LeaveRules.AWAY));
    }

    @Test public void thePagesAnswerIsReadAsABareWord() {
        assertEquals("menu", LeaveRules.pageAnswer("\"menu\""));
        assertEquals("leave", LeaveRules.pageAnswer(" \"leave\" "));
        assertEquals("", LeaveRules.pageAnswer("null"));
        assertEquals("", LeaveRules.pageAnswer(null));
        assertEquals("", LeaveRules.pageAnswer("undefined"));
    }

    @Test public void backClosesWhatTheDesktopHasOpenFirst() {
        // a menu, then a dialog, then the window on top: the page does it, the app does nothing more
        for (String a : new String[] { "menu", "dialog", "window" }) {
            assertEquals(LeaveRules.PAGE, LeaveRules.back(a, true, false));
            assertEquals(LeaveRules.PAGE, LeaveRules.back(a, false, true));
        }
    }

    @Test public void backWithNothingLeftLeavesEitherWay() {
        assertEquals(LeaveRules.AWAY, LeaveRules.back("leave", false, false));
        assertEquals(LeaveRules.FOLD, LeaveRules.back("leave", false, true));
        // the desktop's own history (a window's screen) does not keep Back on the desktop once it has nothing to close
        assertEquals(LeaveRules.AWAY, LeaveRules.back("leave", true, false));
        assertEquals(LeaveRules.FOLD, LeaveRules.back("leave", true, true));
    }

    @Test public void aPageWithNoAnswerKeepsTheAppsOwnBack() {
        // the old console, an older desktop, any other page: one page back, else leave as before
        assertEquals(LeaveRules.BACK, LeaveRules.back("", true, false));
        assertEquals(LeaveRules.BACK, LeaveRules.back("none", true, true));
        assertEquals(LeaveRules.AWAY, LeaveRules.back("", false, false));
        assertEquals(LeaveRules.FOLD, LeaveRules.back(null, false, true));
    }

    @Test public void theBackQuestionIsSafeOnAnyPage() {
        assertTrue(LeaveRules.BACK_JS.contains("typeof window.axfDesktopBack==='function'"));
        assertTrue(LeaveRules.BACK_JS.contains("catch"));
        assertTrue(LeaveRules.BACK_WAIT_MS > 0 && LeaveRules.BACK_WAIT_MS < 1000);
    }
}
