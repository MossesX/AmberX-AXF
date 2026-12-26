package ai.amberx.consoleapp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/**
 * The Opens setting (Brett, Dec 26 2026: "the phone app points to the desktop, not to the console"): the new desktop
 * by default, one switch back to the old console, and every place the choice decides.
 */
public class OpensRulesTest {
    private static final String DESKTOP = "https://devconsole.amberxai.com/";
    private static final String CONSOLE = "https://console.amberxai.com/";

    @Before public void theDefaultChoice() { OpensRules.current = OpensRules.DEFAULT; }
    @After public void backToTheDefault() { OpensRules.current = OpensRules.DEFAULT; }

    @Test public void theDesktopIsTheDefault() {
        assertEquals(OpensRules.DESKTOP, OpensRules.DEFAULT);
        assertEquals(DESKTOP, OpensRules.home());
        assertEquals(DESKTOP, OpensRules.home(OpensRules.DESKTOP));
        assertEquals(CONSOLE, OpensRules.home(OpensRules.CONSOLE));
        assertEquals(2, OpensRules.VALUES.length);
    }

    @Test public void anythingThatIsNotTheOldConsoleIsTheDesktop() {
        assertEquals(OpensRules.CONSOLE, OpensRules.normal("console"));
        assertEquals(OpensRules.CONSOLE, OpensRules.normal(" Console "));
        assertEquals(OpensRules.DESKTOP, OpensRules.normal("desktop"));
        assertEquals(OpensRules.DESKTOP, OpensRules.normal(null));
        assertEquals(OpensRules.DESKTOP, OpensRules.normal(""));
        assertEquals(OpensRules.DESKTOP, OpensRules.normal("something else"));
        assertEquals(DESKTOP, OpensRules.home("something else"));
        assertTrue(OpensRules.known("desktop"));
        assertTrue(OpensRules.known("console"));
        assertFalse(OpensRules.known("Console"));
        assertFalse(OpensRules.known(null));
    }

    @Test public void theChoiceIsOneFlipEitherWay() {
        assertEquals(OpensRules.CONSOLE, OpensRules.other(OpensRules.DESKTOP));
        assertEquals(OpensRules.DESKTOP, OpensRules.other(OpensRules.CONSOLE));
        OpensRules.current = OpensRules.CONSOLE;
        assertEquals(CONSOLE, OpensRules.home());
        assertEquals(CONSOLE, ShellRules.home());
        OpensRules.current = OpensRules.DESKTOP;
        assertEquals(DESKTOP, ShellRules.home());
    }

    // words follow the choice, and the desktop is never called the console
    @Test public void theWordsFollowTheChoice() {
        assertEquals("New desktop", OpensRules.name(OpensRules.DESKTOP));
        assertEquals("Old console", OpensRules.name(OpensRules.CONSOLE));
        assertEquals("Desktop", OpensRules.button(OpensRules.DESKTOP));
        assertEquals("Console", OpensRules.button(OpensRules.CONSOLE));
        assertEquals("The app opens the desktop now", OpensRules.chosen(OpensRules.DESKTOP));
        assertEquals("The app opens the old console now", OpensRules.chosen(OpensRules.CONSOLE));
        for (String words : new String[] { OpensRules.name(OpensRules.DESKTOP), OpensRules.button(OpensRules.DESKTOP),
            OpensRules.place(OpensRules.DESKTOP), OpensRules.chosen(OpensRules.DESKTOP), OpensRules.placeOf(DESKTOP) })
            assertFalse(words, words.toLowerCase().contains("console"));
        assertEquals("Opens", OpensRules.TITLE);
    }

    @Test public void anAddressIsNamedForItsPlace() {
        assertEquals("the desktop", OpensRules.placeOf(DESKTOP));
        assertEquals("the desktop", OpensRules.placeOf("https://devconsole.amberxai.com/?window=build-studio"));
        assertEquals("the old console", OpensRules.placeOf(CONSOLE));
        assertEquals("the old console", OpensRules.placeOf("https://console.amberxai.com/builds"));
        assertEquals("axhub.amberxai.com", OpensRules.placeOf("https://axhub.amberxai.com/auth/admin/approvals"));
        // no address at all: the place of the choice now
        assertEquals("the desktop", OpensRules.placeOf(""));
        OpensRules.current = OpensRules.CONSOLE;
        assertEquals("the old console", OpensRules.placeOf(null));
    }

    @Test public void theLinkAndTheShortcutsCarryTheChoice() {
        assertEquals("axf-console://opens/desktop", OpensRules.link(OpensRules.DESKTOP));
        assertEquals("axf-console://opens/console", OpensRules.link(OpensRules.CONSOLE));
        assertEquals(OpensRules.DESKTOP, OpensRules.linkTarget("axf-console://opens/desktop"));
        assertEquals(OpensRules.CONSOLE, OpensRules.linkTarget("AXF-CONSOLE://opens/Console/"));
        assertEquals(OpensRules.CONSOLE, OpensRules.linkTarget(" axf-console://opens/console?from=adb "));
        assertNull(OpensRules.linkTarget("axf-console://opens/"));
        assertNull(OpensRules.linkTarget("axf-console://opens/other"));
        assertNull(OpensRules.linkTarget("axf-console://open/console"));
        assertNull(OpensRules.linkTarget("axf-console://tab/new"));
        assertNull(OpensRules.linkTarget("https://console.amberxai.com/opens/console"));
        assertNull(OpensRules.linkTarget(null));
        // an Opens link names no address: wherever it is read as a page it is the start page, never a tab
        assertNull(TabRules.linkTarget("axf-console://opens/console"));
        assertEquals(DESKTOP, ShellRules.deepLink("axf-console://opens/console"));
    }

    // a long press on the app icon: the two shortcuts carry the same action, extra and words the rules know
    @Test public void theAppIconsShortcutsMatchTheRules() throws Exception {
        String xml = res("xml/shortcuts.xml"), strings = res("values/strings.xml"), manifest = main("AndroidManifest.xml");
        assertTrue(manifest.contains("android:name=\"android.app.shortcuts\" android:resource=\"@xml/shortcuts\""));
        assertEquals(2, xml.split("<shortcut\\s", -1).length - 1);
        assertEquals(2, xml.split("android:action=\"" + OpensRules.INTENT_ACTION + "\"", -1).length - 1);
        assertEquals(2, xml.split("android:targetClass=\"" + OverlayContract.PACKAGE + ".ConsoleActivity\"", -1).length - 1);
        for (String v : OpensRules.VALUES) {
            assertTrue(v, xml.contains("<extra android:name=\"" + OpensRules.INTENT_EXTRA + "\" android:value=\"" + v + "\" />"));
            assertTrue(v, xml.contains("android:shortcutShortLabel=\"@string/opens_" + v + "\""));
            assertTrue(v, strings.contains("<string name=\"opens_" + v + "\">" + OpensRules.name(v) + "</string>"));
        }
        // the desktop's own address opens in the app as the old console's does
        assertTrue(manifest.contains("android:host=\"" + OpensRules.host(DESKTOP) + "\""));
        assertTrue(manifest.contains("android:host=\"" + OpensRules.host(CONSOLE) + "\""));
    }

    @Test public void theBridgeReadsAndSetsIt() {
        assertTrue(OpensRules.verb("state"));
        assertTrue(OpensRules.verb("desktop"));
        assertTrue(OpensRules.verb("console"));
        assertFalse(OpensRules.verb("toggle"));
        assertFalse(OpensRules.verb(null));
        assertEquals("{\"opens\":\"desktop\",\"home\":\"https://devconsole.amberxai.com/\",\"name\":\"New desktop\",\"options\":["
            + "{\"id\":\"desktop\",\"name\":\"New desktop\",\"home\":\"https://devconsole.amberxai.com/\",\"link\":\"axf-console://opens/desktop\"},"
            + "{\"id\":\"console\",\"name\":\"Old console\",\"home\":\"https://console.amberxai.com/\",\"link\":\"axf-console://opens/console\"}]}",
            OpensRules.stateJson(OpensRules.DESKTOP));
        assertTrue(OpensRules.stateJson(OpensRules.CONSOLE).startsWith("{\"opens\":\"console\",\"home\":\"https://console.amberxai.com/\",\"name\":\"Old console\""));
        assertTrue(OpensRules.stateJson("nonsense").startsWith("{\"opens\":\"desktop\""));
    }

    // the offline page names the address that failed and retries that one
    @Test public void theOfflinePageNamesAndRetriesTheRightAddress() {
        assertEquals("file:///android_asset/offline.html#to=https%3A%2F%2Fdevconsole.amberxai.com%2F&name=the%20desktop", OpensRules.offlinePage(DESKTOP));
        assertEquals("file:///android_asset/offline.html#to=https%3A%2F%2Fconsole.amberxai.com%2F&name=the%20old%20console", OpensRules.offlinePage(CONSOLE));
        assertEquals("file:///android_asset/offline.html#to=https%3A%2F%2Fconsole.amberxai.com%2Fbuilds&name=the%20old%20console",
            OpensRules.offlinePage("https://console.amberxai.com/builds"));
        assertEquals("file:///android_asset/offline.html#to=https%3A%2F%2Faxhub.amberxai.com%2Fauth%2Fadmin%2Fapprovals&name=axhub.amberxai.com",
            OpensRules.offlinePage("https://axhub.amberxai.com/auth/admin/approvals"));
        // an address that isn't one of his sites is never retried: the start page of the choice now is
        assertEquals(OpensRules.offlinePage(DESKTOP), OpensRules.offlinePage("https://example.com/x"));
        assertEquals(OpensRules.offlinePage(DESKTOP), OpensRules.offlinePage(null));
        OpensRules.current = OpensRules.CONSOLE;
        assertEquals(OpensRules.offlinePage(CONSOLE), OpensRules.offlinePage("https://example.com/x"));
        assertEquals(OpensRules.offlinePage(CONSOLE), OpensRules.offlinePage(""));
        // the page itself never gets the bridge, and is recognised whatever it retries
        assertFalse(ShellRules.bridgeAllowed(OpensRules.offlinePage(DESKTOP)));
        assertTrue(OpensRules.onOfflinePage(OpensRules.offlinePage(CONSOLE)));
        assertTrue(OpensRules.onOfflinePage(OpensRules.OFFLINE));
        assertFalse(OpensRules.onOfflinePage(DESKTOP));
        assertFalse(OpensRules.onOfflinePage(null));
    }

    @Test public void theOfflinePageCarriesNoAddressOfItsOwnButTheDefault() throws Exception {
        String html = main("assets/offline.html");
        // it reads the address the shell hands it, checks it is one of Brett's own sites, and falls back to the desktop
        assertTrue(html.contains("p.get('to')"));
        assertTrue(html.contains("'.amberxai.com'"));
        assertTrue(html.contains("u.protocol === 'https:'"));
        assertTrue(html.contains("to = '" + DESKTOP + "'"));
        assertFalse("the old console's address is not baked into the page", html.contains("//" + OpensRules.host(CONSOLE)));
        assertTrue(html.contains("press and hold the app's icon or its floating button"));
        assertTrue(html.contains("<meta name=\"color-scheme\" content=\"light dark\">"));
    }

    // no native file hard-codes the start page any more: every one asks the choice
    @Test public void nothingHardCodesTheStartPage() throws Exception {
        Path dir = Paths.get("src/main/java/ai/amberx/consoleapp");
        if (!Files.isDirectory(dir)) dir = Paths.get("app/src/main/java/ai/amberx/consoleapp");
        try (java.util.stream.Stream<Path> files = Files.list(dir)) {
            for (Path p : (Iterable<Path>) files::iterator) {
                String name = p.getFileName().toString();
                String src = new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
                assertFalse(name + " still uses ShellRules.HOME", src.contains("ShellRules.HOME"));
                if (name.equals("OpensRules.java")) continue;
                String code = src.replaceAll("(?s)/\\*.*?\\*/", "").replaceAll("(?m)(^|\\s)//\\s[^\\n]*$", "");
                assertFalse(name + " names the desktop's address itself", code.contains("devconsole.amberxai.com"));
                assertFalse(name + " names the old console's address itself", code.contains("//console.amberxai.com"));
            }
        }
    }

    private static String main(String path) throws Exception {
        Path p = Paths.get("src/main", path);
        if (!Files.exists(p)) p = Paths.get("app/src/main", path);
        return new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
    }

    private static String res(String path) throws Exception { return main("res/" + path); }
}
