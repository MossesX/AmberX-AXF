package ai.amberx.axf.webpick;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.junit.Test;

/** webpick@1's Android rules; run by both apps that use it (apps/console-droid, apps/phone-connect). */
public class WebPickRulesTest {
    @Test
    public void overlayGetsTheStandInAnOrdinaryScreenKeepsThePhonesList() {
        assertTrue("no activity (overlay window): the stand-in", WebPickRules.standIn(false));
        assertFalse("an activity shows the page: the phone's own list", WebPickRules.standIn(true));
    }

    @Test
    public void theSwitchSaysOnOffAndKeys() {
        assertTrue(WebPickRules.setJs(true, false).contains("set({active:true,keys:false})"));
        assertTrue(WebPickRules.setJs(false, true).contains("set({active:false,keys:true})"));
        // never throws into the page: a page without the stand-in is left alone
        assertTrue(WebPickRules.setJs(true, true).contains("if(p)"));
    }

    @Test
    public void injectRunsTheScriptThenTheSwitch() {
        String js = WebPickRules.injectJs("/*b*/", true, false);
        assertTrue(js.startsWith("/*b*/"));
        assertTrue(js.endsWith(WebPickRules.setJs(true, false)));
        assertEquals("no script: only the switch", WebPickRules.setJs(false, true), WebPickRules.injectJs(null, false, true));
    }

    @Test
    public void backIsUsedUpOnlyWhenAListClosed() {
        assertTrue(WebPickRules.closed("\"closed\""));
        assertFalse(WebPickRules.closed("\"\""));
        assertFalse(WebPickRules.closed("null"));
        assertFalse(WebPickRules.closed(null));
    }

    @Test
    public void theShippedAssetIsTheStandIn() throws Exception {
        // unit tests run in the app module (apps/<app>/app): the asset both apps package is framework/android/webpick/assets
        File f = new File("../../../framework/android/webpick/assets/" + WebPickRules.ASSET);
        assertTrue("the asset is where both apps take it from: " + f.getAbsolutePath(), f.isFile());
        String text = new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
        assertTrue(WebPickRules.isBundle(text));
        assertFalse(WebPickRules.isBundle("<html>not found</html>"));
        assertFalse(WebPickRules.isBundle(null));
    }
}
