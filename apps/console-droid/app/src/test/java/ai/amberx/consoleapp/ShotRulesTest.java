package ai.amberx.consoleapp;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import org.junit.Test;

/** The screenshot call (Brett, Dec 24 2026: "the phone app has no screenshot call"). */
public class ShotRulesTest {
    @Test public void aRequestKeepsItsIdAndAWidthInsideTheLimits() {
        ShotRules.Request r = ShotRules.request("shot-ab12_Z", 1600);
        assertEquals("shot-ab12_Z", r.id);
        assertEquals(1600, r.maxWidth);
        assertEquals(ShotRules.MAX_WIDTH, ShotRules.request("", 0).maxWidth);
        assertEquals(ShotRules.MAX_WIDTH, ShotRules.request(null, -5).maxWidth);
        assertEquals(ShotRules.MAX_WIDTH, ShotRules.request("a", 99999).maxWidth);
        assertEquals(ShotRules.MIN_WIDTH, ShotRules.request("a", 10).maxWidth);
        assertEquals(800, ShotRules.request("a", 800).maxWidth);
    }

    @Test public void anIdThatCouldBreakTheAnswerIsDropped() {
        assertEquals("", ShotRules.id(null));
        assertEquals("", ShotRules.id(""));
        assertEquals("", ShotRules.id("a\"}),alert(1)//"));
        assertEquals("", ShotRules.id("has space"));
        assertEquals("", ShotRules.id(new String(new char[ShotRules.MAX_ID + 1]).replace('\0', 'a')));
        assertEquals("ok_1-2", ShotRules.id("ok_1-2"));
    }

    @Test public void thePictureIsNeverWiderThanAskedAndKeepsItsShape() {
        assertArrayEquals(new int[] { 1080, 2200 }, ShotRules.size(1080, 2200, 1600));
        assertArrayEquals(new int[] { 1600, 1600 }, ShotRules.size(1600, 1600, 1600));
        assertArrayEquals(new int[] { 720, 1560 }, ShotRules.size(1440, 3120, 720));
        assertArrayEquals(new int[] { 1600, 800 }, ShotRules.size(3200, 1600, 0));
        assertArrayEquals(new int[] { 240, 1 }, ShotRules.size(4000, 2, 240));
    }

    @Test public void onlyThePageOnScreenIsCaptured() {
        assertEquals("", ShotRules.problem(true, true, true, 1080, 2200, false));
        assertEquals(ShotRules.NOT_ON_SCREEN, ShotRules.problem(false, true, true, 1080, 2200, false));
        assertEquals(ShotRules.NOT_SHOWN, ShotRules.problem(true, false, false, 1080, 2200, false));
        assertEquals(ShotRules.NOT_SHOWN, ShotRules.problem(true, true, false, 1080, 2200, false));
        assertEquals(ShotRules.NO_SIZE, ShotRules.problem(true, true, true, 0, 2200, false));
        assertEquals(ShotRules.NO_SIZE, ShotRules.problem(true, true, true, 1080, 0, false));
        assertEquals(ShotRules.BUSY, ShotRules.problem(true, true, true, 1080, 2200, true));
    }

    @Test public void theAnswersAreWhatTheConsoleReads() {
        assertEquals("{\"ok\":true,\"pending\":true,\"id\":\"shot-1\"}", ShotRules.pending("shot-1"));
        assertEquals("{\"ok\":true,\"pending\":true,\"id\":\"\"}", ShotRules.pending(null));
        assertEquals("{\"ok\":true,\"id\":\"shot-1\",\"png\":\"iVBOR\",\"width\":720,\"height\":1560}", ShotRules.done("shot-1", "iVBOR", 720, 1560));
        assertEquals("{\"ok\":true,\"png\":\"iVBOR\",\"width\":1,\"height\":2}", ShotRules.done("", "iVBOR", 1, 2));
        assertEquals("{\"ok\":false,\"id\":\"shot-1\",\"error\":\"no \\\"window\\\"\"}", ShotRules.failed("shot-1", "no \"window\""));
        assertEquals("{\"ok\":false,\"error\":\"the screen could not be captured\"}", ShotRules.failed("", null));
    }

    @Test public void theBridgeCarriesTheCallAndAnnouncesIt() throws IOException {
        String bridge = source("NativeBridge.java");
        assertTrue(bridge.contains("@JavascriptInterface public String screenshot(String json)"));
        assertTrue(bridge.contains("ShotRules.FEATURE"));
        assertEquals("screenshot", ShotRules.FEATURE);
        assertEquals("screenshot", ShotRules.EVENT);
    }

    /** Never stored on the phone: the capture writes no file, keeps no preference and adds nothing to the gallery. */
    @Test public void thePictureIsNeverStoredOnThePhone() throws IOException {
        for (String file : new String[] { "ScreenShot.java", "ShotRules.java" }) {
            String code = source(file);
            for (String store : new String[] { "java.io.File", "FileOutputStream", "FileWriter", "openFileOutput", "getCacheDir", "getFilesDir",
                "getExternal", "MediaStore", "SharedPreferences", "SQLite", "ContentValues", "ClipboardManager", "java.nio.file" }) {
                assertFalse(file + " must not use " + store, code.contains(store));
            }
        }
    }

    private static String source(String name) throws IOException {
        Path dir = Paths.get("src/main/java/ai/amberx/consoleapp");
        if (!Files.isDirectory(dir)) dir = Paths.get("app/src/main/java/ai/amberx/consoleapp");
        return new String(Files.readAllBytes(dir.resolve(name)), StandardCharsets.UTF_8);
    }
}
