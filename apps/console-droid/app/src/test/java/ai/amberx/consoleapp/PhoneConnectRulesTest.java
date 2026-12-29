package ai.amberx.consoleapp;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import org.junit.Test;

public class PhoneConnectRulesTest {
    @Test public void onlyPhoneConnectAndThisAppMayCall() {
        assertNull(PhoneConnectRules.refuse("ai.amberx.axf.phoneconnect", "open"));
        assertNull(PhoneConnectRules.refuse("ai.amberx.consoleapp", "state"));
        assertEquals(PhoneConnectRules.DENIED, PhoneConnectRules.refuse("com.example.other", "open"));
        assertEquals(PhoneConnectRules.DENIED, PhoneConnectRules.refuse(null, "open"));
        assertEquals(PhoneConnectRules.DENIED, PhoneConnectRules.refuse("", "open"));
    }

    @Test public void onlyKnownMethods() {
        assertEquals(PhoneConnectRules.VALIDATION, PhoneConnectRules.refuse("ai.amberx.axf.phoneconnect", "decide"));
        assertEquals(PhoneConnectRules.VALIDATION, PhoneConnectRules.refuse("ai.amberx.axf.phoneconnect", null));
    }

    @Test public void browserAndNoOverlayGoBackToPhoneConnect() {
        assertNull(PhoneConnectRules.handOff("overlay", true, true));
        assertNull(PhoneConnectRules.handOff("", true, true));
        assertNull(PhoneConnectRules.handOff(null, true, true));
        assertEquals(PhoneConnectRules.BROWSER, PhoneConnectRules.handOff("browser", true, true));
        assertEquals(PhoneConnectRules.NO_OVERLAY, PhoneConnectRules.handOff("overlay", true, false));
        assertEquals(PhoneConnectRules.NO_OVERLAY, PhoneConnectRules.handOff("overlay", false, false));
    }

    /** The permission alone is enough: with the toolbar off the app itself comes to the front, no notification tap. */
    @Test public void permissionWithoutToolbarOpensTheApp() {
        assertNull(PhoneConnectRules.handOff("overlay", false, true));
        assertEquals("console-app", PhoneConnectRules.how(false));
        assertEquals("console-overlay", PhoneConnectRules.how(true));
    }

    /** "Opened" is only said once the page is on screen: a start Android held back is a failure, not a yes. */
    @Test public void openedOnlyWhenOnScreen() {
        assertTrue(PhoneConnectRules.front(true, false));
        assertTrue(PhoneConnectRules.front(false, true));
        assertFalse(PhoneConnectRules.front(false, false));
        assertFalse(PhoneConnectRules.message(PhoneConnectRules.UNAVAILABLE).isEmpty());
    }

    @Test public void everyCodeSaysWhy() {
        for (String code : new String[] { PhoneConnectRules.DENIED, PhoneConnectRules.VALIDATION, PhoneConnectRules.NO_OVERLAY, PhoneConnectRules.BROWSER })
            assertFalse(code, PhoneConnectRules.message(code).isEmpty());
    }

    @Test public void authorityIsThePackagesOwn() {
        assertEquals("ai.amberx.consoleapp.overlay", PhoneConnectRules.AUTHORITY);
        assertTrue(PhoneConnectRules.CALLERS.contains(OverlayContract.PACKAGE));
    }

    /** The manifest registers the provider under the authority Phone Connect calls. */
    @Test public void manifestDeclaresTheProvider() throws Exception {
        String m = read(Paths.get("src/main/AndroidManifest.xml"));
        assertTrue(m.contains("android:name=\".PhoneConnectProvider\""));
        assertTrue(m.contains("android:authorities=\"" + PhoneConnectRules.AUTHORITY + "\""));
    }

    /** Phone Connect's twin (ConsoleOverlay.kt) and manifest use the same names, so the hand-off can't drift. */
    @Test public void phoneConnectTwinMatches() throws Exception {
        Path pc = Paths.get("../../phone-connect/app/src/main");
        String kt = read(pc.resolve("kotlin/ai/amberx/axf/phoneconnect/watch/ConsoleOverlay.kt"));
        assertTrue(kt.contains("AUTHORITY = \"" + PhoneConnectRules.AUTHORITY + "\""));
        assertTrue(kt.contains("OPEN = \"" + PhoneConnectRules.OPEN + "\""));
        assertTrue(kt.contains("EXTRA_WHERE = \"" + PhoneConnectRules.EXTRA_WHERE + "\""));
        assertTrue(kt.contains("\"" + PhoneConnectRules.K_OK + "\"") && kt.contains("\"" + PhoneConnectRules.K_JSON + "\""));
        assertTrue(kt.contains("STATE = \"" + PhoneConnectRules.STATE + "\""));
        assertTrue(kt.contains("NO_OVERLAY = \"" + PhoneConnectRules.NO_OVERLAY + "\""));
        assertTrue(kt.contains("ACTIVITY = \"" + OverlayContract.PACKAGE + ".ConsoleActivity\""));
        String rules = read(pc.resolve("kotlin/ai/amberx/axf/phoneconnect/link/LinkRules.kt"));
        assertTrue(rules.contains("\"" + PhoneConnectRules.HOW_OVERLAY + "\"") && rules.contains("\"" + PhoneConnectRules.HOW_APP + "\""));
        String manifest = read(pc.resolve("AndroidManifest.xml"));
        assertTrue(manifest.contains("<package android:name=\"" + OverlayContract.PACKAGE + "\""));
        String gradle = read(Paths.get("../../phone-connect/app/build.gradle.kts"));
        assertTrue(gradle.contains("applicationId = \"" + PhoneConnectRules.PHONE_CONNECT + "\""));
    }

    // ---- the road back: the bubble stays on top of the floating full screen (Brett, Dec 26 2026) ---------------------

    /** Phone Connect's side of the road back uses the same names, declares the provider, and lets only this app in. */
    @Test public void roadBackTwinMatches() throws Exception {
        assertEquals("ai.amberx.axf.phoneconnect.console", PhoneConnectRules.ROAD_AUTHORITY);
        Path pc = Paths.get("../../phone-connect/app/src/main");
        String kt = read(pc.resolve("kotlin/ai/amberx/axf/phoneconnect/watch/ConsoleOverlay.kt"));
        assertTrue(kt.contains("ROAD_AUTHORITY = \"" + PhoneConnectRules.ROAD_AUTHORITY + "\""));
        assertTrue(kt.contains("FRONT = \"" + PhoneConnectRules.FRONT + "\""));
        assertTrue(kt.contains("EXTRA_EXPANDED = \"" + PhoneConnectRules.EXTRA_EXPANDED + "\""));
        assertTrue(kt.contains("K_BUBBLE = \"" + PhoneConnectRules.K_BUBBLE + "\""));
        assertTrue(kt.contains("K_TOOLBAR = \"" + PhoneConnectRules.K_TOOLBAR + "\""));
        assertTrue(kt.contains("PACKAGE = \"" + OverlayContract.PACKAGE + "\""));
        assertTrue("only the console app may call", kt.contains("callingPackage != ConsoleOverlay.PACKAGE"));
        String manifest = read(pc.resolve("AndroidManifest.xml"));
        assertTrue(manifest.contains("android:name=\".watch.ConsoleRoad\""));
        assertTrue(manifest.contains("android:authorities=\"" + PhoneConnectRules.ROAD_AUTHORITY + "\""));
    }

    /** Android 11+ hides other apps: without this entry the call would find no provider and nothing would be told. */
    @Test public void manifestMaySeePhoneConnect() throws Exception {
        String m = read(Paths.get("src/main/AndroidManifest.xml"));
        assertTrue(m.contains("<package android:name=\"" + PhoneConnectRules.PHONE_CONNECT + "\""));
    }

    /** The full-screen window is added first and Phone Connect told right after, so its bubble lands above it. */
    @Test public void toldAfterTheWindowIsAdded() throws Exception {
        String svc = read(Paths.get("src/main/java/ai/amberx/consoleapp/OverlayService.java"));
        int opened = svc.indexOf("if (OverlayRules.EXPANDED.equals(state)) openFull(); else closeFull();");
        int told = svc.indexOf("PhoneConnectRoad.tell(this, OverlayRules.EXPANDED.equals(state))");
        assertTrue(opened > 0 && told > opened);
    }

    @Test public void boxesGoOverTheRoadAsText() {
        assertEquals("10,20,30,40", PhoneConnectRules.box(10, 20, 30, 40));
        assertEquals("", PhoneConnectRules.box(10, 20, 0, 40));
        assertEquals("", PhoneConnectRules.box(10, 20, 30, -1));
        assertArrayEquals(new int[] { 10, 20, 30, 40 }, PhoneConnectRules.box("10,20,30,40"));
        assertArrayEquals(new int[] { -5, 20, 30, 40 }, PhoneConnectRules.box(" -5, 20 ,30,40 ")); // tucked half off the edge
        for (String bad : new String[] { null, "", "1,2,3", "1,2,3,4,5", "a,b,c,d", "1,2,0,4", "1,2,3,0", "1.5,2,3,4" })
            assertNull(String.valueOf(bad), PhoneConnectRules.box(bad));
    }

    private static String read(Path p) throws Exception {
        return new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
    }
}
