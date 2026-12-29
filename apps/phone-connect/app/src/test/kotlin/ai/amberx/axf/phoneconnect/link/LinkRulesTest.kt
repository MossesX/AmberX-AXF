package ai.amberx.axf.phoneconnect.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkRulesTest {
    @Test fun codes() {
        assertEquals("R6HUG9C9", LinkRules.normalizeCode("r6hu-g9c9"))
        assertNull(LinkRules.normalizeCode("R6HUG9C0")) // 0 is never in a code
        assertNull(LinkRules.normalizeCode("SHORT"))
    }

    @Test fun origins() {
        assertEquals("https://console.amberxai.com", LinkRules.normalizeOrigin(" https://console.amberxai.com/ "))
        assertNull(LinkRules.normalizeOrigin("http://console.amberxai.com"))
        assertNull(LinkRules.normalizeOrigin("https://user@console.amberxai.com"))
        assertNull(LinkRules.normalizeOrigin("https://console.amberxai.com/path"))
    }

    @Test fun overlayUnlessBrowser() {
        assertTrue(LinkRules.wantsOverlay("overlay"))
        assertTrue(LinkRules.wantsOverlay(""))
        assertTrue(LinkRules.wantsOverlay(null))
        assertFalse(LinkRules.wantsOverlay("browser"))
    }

    @Test fun howAPageOpened() {
        assertEquals("console-overlay", LinkRules.consoleHow(true))
        assertEquals("console-app", LinkRules.consoleHow(false))
        // the tap-to-open notification is only the fallback, and it says why
        assertEquals("no-permission", LinkRules.notifiedWhy(false))
        assertEquals("launch-failed", LinkRules.notifiedWhy(true))
    }

    @Test fun whereAnApprovalShows() {
        assertEquals("overlay", LinkRules.approvalShown(card = true, notification = true))
        assertEquals("overlay", LinkRules.approvalShown(card = true, notification = false))
        assertEquals("notification", LinkRules.approvalShown(card = false, notification = true))
        assertNull(LinkRules.approvalShown(card = false, notification = false))
        assertEquals(listOf("Approve", "Deny", "Shelve"), LinkRules.DECISIONS.map { LinkRules.decisionLabel(it) })
    }

    @Test fun openable() {
        assertTrue(LinkRules.openable("https://console.amberxai.com/?x=1"))
        assertFalse(LinkRules.openable("intent://scan/#Intent;end"))
        assertFalse(LinkRules.openable("javascript:alert(1)"))
        assertFalse(LinkRules.openable("https://a:b@console.amberxai.com/"))
    }

    @Test fun backoff() {
        assertEquals(listOf(5, 15, 30, 60, 60), (1..5).map { LinkRules.backoffSeconds(it) })
    }

    /** The same cases as framework/spec/fixtures/phone-connect.json → link (the engine's linkVerdict). */
    @Test fun rejectedTokenEndsTheRetryLoop() {
        assertEquals(LinkRules.Verdict.OK, LinkRules.verdict(200, ""))
        assertEquals(LinkRules.Verdict.OK, LinkRules.verdict(204, ""))
        assertEquals(LinkRules.Verdict.REJECTED, LinkRules.verdict(403, "denied"))
        assertEquals(LinkRules.Verdict.REJECTED, LinkRules.verdict(410, "revoked"))
        assertEquals(LinkRules.Verdict.REJECTED, LinkRules.verdict(409, "unpaired"))
        // a bare 401 / 403 (a proxy or the wall, no wire code) ends it only after three in a row
        assertEquals(LinkRules.Verdict.RETRY, LinkRules.verdict(401, "", 0))
        assertEquals(LinkRules.Verdict.RETRY, LinkRules.verdict(401, "", 1))
        assertEquals(LinkRules.Verdict.REJECTED, LinkRules.verdict(401, "", 2))
        assertEquals(LinkRules.Verdict.REJECTED, LinkRules.verdict(403, "", 2))
    }

    @Test fun everythingElseBacksOffAndRetries() {
        assertEquals(LinkRules.Verdict.HELLO, LinkRules.verdict(404, ""))
        assertEquals(LinkRules.Verdict.RETRY, LinkRules.verdict(503, "unavailable"))
        assertEquals(LinkRules.Verdict.RETRY, LinkRules.verdict(0, "unavailable"))
        assertEquals(LinkRules.Verdict.RETRY, LinkRules.verdict(400, "invalid"))
        assertEquals(LinkRules.Verdict.RETRY, LinkRules.verdict(302, ""))
    }

    @Test fun rejectedWords() {
        assertTrue(LinkRules.rejectedWhy("revoked").contains("revoked"))
        assertTrue(LinkRules.rejectedWhy("").contains("no longer accepts"))
    }

    @Test fun chromeOnlyWhenAsked() {
        assertTrue(LinkRules.wantsChrome("chrome"))
        assertFalse(LinkRules.wantsChrome("default"))
        assertFalse(LinkRules.wantsChrome(""))
        assertFalse(LinkRules.wantsChrome(null))
    }

    @Test fun consoleApproval() {
        assertEquals("https://console.amberxai.com/?axf-open=hub.review:7a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
            LinkRules.consoleApproval("https://console.amberxai.com/", "7a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d"))
        assertNull(LinkRules.consoleApproval("https://console.amberxai.com", "x&axf-open=evil"))
        assertTrue(LinkRules.openable(LinkRules.pairPage("https://console.amberxai.com")))
    }

    @Test fun decisionOutcome() {
        assertEquals("Approved.", LinkRules.decisionOutcome("approve", true))
        assertEquals("Denied.", LinkRules.decisionOutcome("deny", true, "ignored"))
        assertEquals("That request expired. Tap to open it in the console.", LinkRules.decisionOutcome("approve", false, "That request expired."))
        // no answer or a prompt that already ended: never reads as decided
        assertTrue(LinkRules.decisionOutcome("approve", null).contains("Nothing was decided"))
        assertTrue(LinkRules.decisionOutcome("deny", null, "Can't reach the console.").startsWith("Can't reach the console."))
    }

    @Test fun approvalPage() {
        assertEquals("https://axhub.amberxai.com/auth/admin/approvals/7a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
            LinkRules.approvalPage("https://axhub.amberxai.com/", "7a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d"))
        assertNull(LinkRules.approvalPage("https://axhub.amberxai.com", "../../evil"))
    }

    /** Where the bubble and the console app's toolbar are goes between the two apps as text (twin: console-droid's PhoneConnectRules.box). */
    @Test fun boxesGoBetweenTheAppsAsText() {
        assertEquals("10,20,30,40", LinkRules.box(10, 20, 30, 40))
        assertEquals("", LinkRules.box(10, 20, 0, 40))
        assertEquals("", LinkRules.box(10, 20, 30, -1))
        assertEquals(listOf(10, 20, 30, 40), LinkRules.box("10,20,30,40")?.toList())
        assertEquals(listOf(-5, 20, 30, 40), LinkRules.box(" -5, 20 ,30,40 ")?.toList())
        for (bad in listOf(null, "", "1,2,3", "1,2,3,4,5", "a,b,c,d", "1,2,0,4", "1,2,3,0", "1.5,2,3,4")) assertNull(bad, LinkRules.box(bad))
    }

    /** The bubble never sits on the console app's floating toolbar: it settles on the nearer side that has room (twin: SafeArea.clear). */
    @Test fun theBubbleSettlesBesideTheToolbar() {
        assertEquals(608, LinkRules.clear(500, 100, 450, 600, 8, 110, 2337)) // below is nearer
        assertEquals(292, LinkRules.clear(420, 100, 400, 600, 8, 110, 2337)) // above is nearer
        assertEquals(300, LinkRules.clear(300, 100, 400, 600, 8, 110, 2337)) // not meeting: it stays
        assertEquals(600, LinkRules.clear(600, 100, 400, 600, 8, 110, 2337)) // touching is not meeting
        assertEquals(708, LinkRules.clear(150, 100, 120, 700, 8, 110, 2337)) // no room above
        assertEquals(1992, LinkRules.clear(2200, 100, 2100, 2300, 8, 110, 2337)) // no room below
        assertEquals(500, LinkRules.clear(500, 100, 150, 2300, 8, 110, 2337)) // no room at all: nothing jumps
        assertTrue(LinkRules.meets(500, 100, 450, 600))
        assertFalse(LinkRules.meets(500, 100, 600, 700))
        assertFalse(LinkRules.meets(608, 100, 450, 600))
    }
}
