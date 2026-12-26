package ai.amberx.consoleapp;

import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.net.Uri;
import android.view.ContextThemeWrapper;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.Toast;

/**
 * The Opens setting on the phone ({@link OpensRules}): reads and keeps the choice, takes it from the app icon's
 * shortcuts and the {@code axf-console://opens/…} link, and draws the picker. All native, so it works when no page
 * loads at all.
 */
final class Opens {
    private Opens() {}

    /** Reads the saved choice (every way into the process calls this before it loads a page). */
    static void load(Context c) {
        OpensRules.current = OpensRules.normal(c.getApplicationContext()
            .getSharedPreferences(OpensRules.PREFS, Context.MODE_PRIVATE).getString(OpensRules.KEY, OpensRules.DEFAULT));
    }

    /**
     * The choice an intent carries: an app-icon shortcut ({@link OpensRules#INTENT_ACTION}) or the
     * {@code axf-console://opens/<choice>} link; null for any other intent, and for one Android replays from Recents
     * (an old shortcut tap must not undo a later choice).
     */
    static String pickOf(Intent i) {
        if (i == null || (i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return null;
        if (OpensRules.INTENT_ACTION.equals(i.getAction())) {
            String v = i.getStringExtra(OpensRules.INTENT_EXTRA);
            return OpensRules.known(v) ? v : null;
        }
        Uri d = i.getData();
        return d == null ? null : OpensRules.linkTarget(d.toString());
    }

    /**
     * Makes the choice: keeps it, re-words the floating toolbar, shows that place's start page in the tab on screen and
     * says so. Choosing what is already chosen goes to its start page too. Main thread only.
     */
    static void choose(Context c, String value) {
        if (!OpensRules.known(value)) return;
        Context app = c.getApplicationContext();
        OpensRules.current = value;
        app.getSharedPreferences(OpensRules.PREFS, Context.MODE_PRIVATE).edit().putString(OpensRules.KEY, value).apply();
        if (OverlayService.running != null) OverlayService.running.reword();
        NativeBridge.emit(OpensRules.FEATURE, OpensRules.stateJson(value)); // the page on screen hears it before it gives way
        WebView w = WebHost.current();
        if (w != null) w.loadUrl(OpensRules.home(value));
        Toast.makeText(app, OpensRules.chosen(value), Toast.LENGTH_SHORT).show();
    }

    /**
     * The picker: New desktop or Old console, the one chosen now marked. Drawn by the activity while the app is in
     * front, else in an overlay window (the floating toolbar's long press, over any app), in the phone's light or dark
     * look. Main thread only.
     */
    static void ask(Context c) {
        ConsoleActivity a = WebHost.activity;
        boolean inApp = a != null && ContentUpdate.appVisible && !a.isFinishing() && !a.isDestroyed();
        try {
            Context base = inApp ? a : c.getApplicationContext();
            boolean night = (base.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
            Context themed = new ContextThemeWrapper(base, night ? android.R.style.Theme_DeviceDefault_Dialog_Alert : android.R.style.Theme_DeviceDefault_Light_Dialog_Alert);
            String[] names = new String[OpensRules.VALUES.length];
            int checked = 0;
            for (int k = 0; k < names.length; k++) {
                names[k] = OpensRules.name(OpensRules.VALUES[k]);
                if (OpensRules.VALUES[k].equals(OpensRules.current)) checked = k;
            }
            AlertDialog dialog = new AlertDialog.Builder(themed)
                .setTitle(OpensRules.TITLE)
                .setSingleChoiceItems(names, checked, (d, which) -> { d.dismiss(); choose(base, OpensRules.VALUES[which]); })
                .setNegativeButton(OpensRules.CANCEL, null)
                .create();
            if (!inApp && dialog.getWindow() != null) dialog.getWindow().setType(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY);
            dialog.show();
        } catch (RuntimeException e) {
            // no window to draw in (the overlay permission went away): the app icon's shortcuts still switch
            android.util.Log.w("Opens", "picker not shown: " + e);
        }
    }
}
