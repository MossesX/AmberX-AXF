package ai.amberx.consoleapp;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.widget.FrameLayout;

/**
 * The app's one screen: a live web page ({@link WebHost}'s WebView) full screen: the new desktop, or the old console
 * when the Opens setting says so ({@link OpensRules}). Not a native rewrite: every screen, setting and action is the
 * web page's; this class only shows it, hands links ({@code https://…amberxai.com/…}, {@code axf-console://…}) to it,
 * takes the Opens choice from the app icon's shortcuts, answers Android's permission prompts and starts the floating
 * toolbar ({@link OverlayService}).
 */
public class ConsoleActivity extends Activity {
    static final int FILE_PICK = 41;
    static final int PERMS = 42;

    FrameLayout root;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        WebHost.activity = this;
        root = new FrameLayout(this);
        setContentView(root);
        edgeToEdge();
        Insets.install(this, root);
        Wake.apply(this, getIntent().getBooleanExtra(Wake.EXTRA, false));
        Opens.load(this);
        // a long press on the app icon: New desktop / Old console (not replayed when Android restores the activity)
        String pick = state == null ? Opens.pickOf(getIntent()) : null;
        String link = pick != null || OpensRules.linkTarget(linkOf(getIntent())) != null ? null : linkOf(getIntent());
        boolean fresh = WebHost.current() == null;
        if (pick != null) Opens.choose(this, pick); // kept first, so a fresh page starts there; a running page goes there
        if (fresh && link != null) WebHost.say(this, link);
        WebHost.get(this, ShellRules.deepLink(link)); // a fresh page starts at the link
        if (!fresh && link != null && state == null) WebHost.open(this, link); // a running page goes there
        OverlayService.loadConfig(this);
        OverlayService.startIfWanted(this);
        Perms.offerOnStart(this); // first start with the toolbar on: why, then Android's "Display over other apps"
    }

    /** Draw under the bars (Insets keeps everything clear of them); Android 15 does this by itself for target 35. */
    @SuppressWarnings("deprecation")
    private void edgeToEdge() {
        if (android.os.Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        else getWindow().getDecorView().setSystemUiVisibility(android.view.View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            | android.view.View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | android.view.View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    /** The link an intent carries (a VIEW intent's data, or the overlay's {@code url} extra), else null. */
    static String linkOf(Intent i) {
        if (i == null) return null;
        String extra = i.getStringExtra("url");
        if (extra != null) return extra;
        Uri d = i.getData();
        return d == null ? null : d.toString();
    }

    @Override
    protected void onResume() {
        super.onResume();
        WebHost.activity = this;
        ContentUpdate.appVisible = true;
        // The overlay may have the page in its expanded window: the app on screen takes it back.
        OverlayService.collapseIfExpanded(this);
        WebHost.attach(root, this);
        Perms.resumed(this);
        ApprovalFeed.syncNow(); // back in front: the toolbar's list is the hub's as of now
        NativeBridge.emit("app", "{\"visible\":true}");
        ContentUpdate.visibility();
    }

    @Override
    protected void onPause() {
        NativeBridge.emit("app", "{\"visible\":false}");
        ContentUpdate.appVisible = false;
        ContentUpdate.visibility();
        super.onPause();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        Wake.apply(this, intent.getBooleanExtra(Wake.EXTRA, false));
        String pick = Opens.pickOf(intent);
        if (pick != null) { Opens.choose(this, pick); return; }
        String link = linkOf(intent);
        if (link != null) WebHost.open(this, link);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        WebView w = WebHost.current();
        if (w != null && "back".equals(ShellRules.back(w.canGoBack()))) w.goBack();
        else moveTaskToBack(true); // the page (and its live stream) keeps running; the floating toolbar stays on top
    }

    @Override
    protected void onDestroy() {
        WebHost.detach(root);
        if (WebHost.activity == this) WebHost.activity = null;
        super.onDestroy();
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != FILE_PICK || WebHost.filePick == null) return;
        WebHost.filePick.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        WebHost.filePick = null;
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] names, int[] results) {
        super.onRequestPermissionsResult(request, names, results);
        if (request == PERMS) Perms.answered(this);
    }
}
