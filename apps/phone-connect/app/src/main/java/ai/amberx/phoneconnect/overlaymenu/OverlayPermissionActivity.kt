package ai.amberx.phoneconnect.overlaymenu

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle

/**
 * Asks Android for the permissions an overlay recorder needs (camera, microphone) and then presses the item again.
 * Android shows its permission prompt only from a screen, and the overlay bubble is a window, not a screen: without
 * this a recorder whose permission was never granted could only fail. See-through, no content of its own, gone as soon
 * as the prompt is answered. A "no" leaves the item on its error with the reason.
 */
class OverlayPermissionActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val need = intent.getStringArrayExtra(X_PERMISSIONS)?.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }.orEmpty()
        if (need.isEmpty()) { again(); finish(); return }
        requestPermissions(need.toTypedArray(), REQUEST)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST && grantResults.isNotEmpty() && grantResults.all { it == PackageManager.PERMISSION_GRANTED }) again()
        else {
            val item = OverlayMenu.item(intent.getStringExtra(OverlayMenu.X_ITEM))
            if (item != null) OverlayMenuState.set(item.id, OverlayMenu.ERROR,
                "${item.label} needs a permission you did not allow. Allow it in Android settings → Apps → Phone Connect → Permissions.",
                word = OverlayMenu.Why.NO_PERMISSION)
        }
        finish()
    }

    /** The same press again, now that the permission is there (this screen is in front, so a foreground service may start). */
    private fun again() {
        val item = OverlayMenu.item(intent.getStringExtra(OverlayMenu.X_ITEM)) ?: return
        val verb = runCatching { OverlayMenu.Verb.valueOf(intent.getStringExtra(X_VERB) ?: "") }.getOrDefault(OverlayMenu.Verb.START)
        OverlayMenuState.set(item.id, OverlayMenu.OFF)
        OverlayIntents.fire(this, item, verb, "overlay")
    }

    companion object {
        private const val REQUEST = 7341
        private const val X_PERMISSIONS = "permissions"
        private const val X_VERB = "verb"

        /** Shows the prompt; false when Android would not open this screen (the app is in the background without "display over other apps"). */
        fun ask(ctx: Context, item: OverlayMenu.Item, verb: OverlayMenu.Verb, permissions: List<String>): Boolean = runCatching {
            ctx.startActivity(Intent(ctx, OverlayPermissionActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(OverlayMenu.X_ITEM, item.id).putExtra(X_VERB, verb.name).putExtra(X_PERMISSIONS, permissions.toTypedArray()))
            true
        }.getOrDefault(false)
    }
}
