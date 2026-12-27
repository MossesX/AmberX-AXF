package ai.amberx.axf.ui.components

import ai.amberx.axf.kernel.dropdown.DropdownRules
import ai.amberx.axf.ui.icons.AxfIcon
import ai.amberx.axf.ui.kit.AxfButton
import ai.amberx.axf.ui.kit.AxfTextField
import ai.amberx.axf.ui.theme.Axf
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import kotlin.math.roundToInt

/*
 * The framework's drop-down for Compose (dropdown@1; spec framework/spec/DROPDOWN.md). The rules are the kernel's
 * `DropdownRules` (the same as the web's framework/core/dropdown.mjs, one shared fixture); this file only draws them.
 *
 * The list is never a window of its own (Compose's DropdownMenu and Popup are windows, and fail in an overlay window):
 *   - inside an [AxfDropdownHost] (put one at the root of a screen or an overlay window) it is drawn in the host's layer,
 *     placed by `DropdownRules.place` from what can be seen (the host less the on-screen keyboard), so a scrolling box or
 *     the edge never cuts it off; on a phone a long list opens as a sheet at the bottom, sized for a thumb;
 *   - with no host it opens in place under the field, inside the layout it is in (it pushes what is below down).
 * Back and a tap outside close it. Screen readers hear a drop-down list with its label, open or closed and each choice's
 * place in the list. Every colour, size, shape and motion is the theme's (`Axf.theme`). For a plain View (an overlay
 * window drawn without Compose) use [AxfDropdownView].
 */

/** The layer a drop-down's list is drawn in (one per screen or overlay window). */
public class AxfDropdownLayer internal constructor() {
    internal var panel: (@Composable BoxScope.() -> Unit)? by mutableStateOf(null)
    internal var owner: Any? = null
    internal var size: IntSize by mutableStateOf(IntSize.Zero)
    internal var originX: Float = 0f
    internal var originY: Float = 0f
}

public val LocalAxfDropdownLayer: androidx.compose.runtime.ProvidableCompositionLocal<AxfDropdownLayer?> = staticCompositionLocalOf { null }

/** Hosts the drop-downs inside it: their lists are drawn in this box, over its content, never in a window of their own. */
@Composable
public fun AxfDropdownHost(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val layer = remember { AxfDropdownLayer() }
    Box(modifier.onGloballyPositioned { c -> layer.size = c.size; val p = c.positionInRoot(); layer.originX = p.x; layer.originY = p.y }) {
        CompositionLocalProvider(LocalAxfDropdownLayer provides layer) { content() }
        layer.panel?.invoke(this)
    }
}

/** One choice. */
@Composable
public fun AxfDropdown(
    options: List<DropdownRules.OptionInput>,
    value: String,
    onChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    label: String? = null,
    none: String? = null,
    placeholder: String? = null,
    enabled: Boolean = true,
    loading: Boolean = false,
    empty: String? = null,
    error: Boolean = false,
    search: Boolean? = null,
    sheet: Boolean? = null,
) {
    DropdownField(options, listOf(value), multiple = false, onPick = { onChange(it.firstOrNull() ?: "") }, modifier, label, none, placeholder, enabled, loading, empty, error, search, sheet)
}

/** Many choices. */
@Composable
public fun AxfDropdownMany(
    options: List<DropdownRules.OptionInput>,
    values: List<String>,
    onChange: (List<String>) -> Unit,
    modifier: Modifier = Modifier,
    label: String? = null,
    none: String? = null,
    placeholder: String? = null,
    enabled: Boolean = true,
    loading: Boolean = false,
    empty: String? = null,
    error: Boolean = false,
    search: Boolean? = null,
    sheet: Boolean? = null,
) {
    DropdownField(options, values, multiple = true, onPick = onChange, modifier, label, none, placeholder, enabled, loading, empty, error, search, sheet)
}

/** What voice sets a drop-down to: the value of what was said, or the error in plain words (DropdownRules.voicePick). */
public fun dropdownVoice(options: List<DropdownRules.OptionInput>, spoken: String, none: String? = null): DropdownRules.Voice =
    DropdownRules.voicePick(DropdownRules.normalize(options, none), spoken)

@Composable
private fun DropdownField(
    input: List<DropdownRules.OptionInput>,
    value: List<String>,
    multiple: Boolean,
    onPick: (List<String>) -> Unit,
    modifier: Modifier,
    label: String?,
    none: String?,
    placeholder: String?,
    enabled: Boolean,
    loading: Boolean,
    empty: String?,
    error: Boolean,
    search: Boolean?,
    sheet: Boolean?,
) {
    val theme = Axf.theme
    val c = theme.colors
    val density = LocalDensity.current
    val layer = LocalAxfDropdownLayer.current
    val options = remember(input, none) { DropdownRules.normalize(input, none) }
    var open by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var anchor by remember { mutableStateOf(Rect.Zero) }
    val words = if (loading && options.isEmpty()) DropdownRules.Summary(DropdownRules.WORDS.getValue("loading"), true)
        else if (multiple) DropdownRules.summaryMany(options, value, placeholder) else DropdownRules.summarySingle(options, value.firstOrNull() ?: "", placeholder)
    val key = remember { Any() }

    BackHandler(enabled = open) { open = false }

    val pick: (Int) -> Unit = { i ->
        if (multiple) { val r = DropdownRules.pickMany(options, value, i); if (r.changed) onPick(r.value) }
        else { val r = DropdownRules.pickSingle(options, value.firstOrNull() ?: "", i); if (r.changed) onPick(listOf(r.single ?: "")); if (r.close) open = false }
    }

    Column(modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = maxOf(theme.spacing.controlHeight, theme.spacing.touchTarget))
                .onGloballyPositioned { anchor = it.boundsInRoot() }
                .clip(theme.shapes.smShape).background(c.bg, theme.shapes.smShape)
                .border(theme.spacing.borderWidth, if (error) c.danger else if (open) c.accent else c.border, theme.shapes.smShape)
                .clickable(enabled = enabled, role = Role.DropdownList, onClickLabel = if (open) "Close ${label ?: ""}".trim() else "Choose ${label ?: ""}".trim()) { open = !open; query = "" }
                .alpha(if (enabled) 1f else theme.opacityDisabled)
                .padding(horizontal = theme.spacing.x(1.25), vertical = theme.spacing.one)
                .semantics {
                    contentDescription = listOfNotNull(label, words.text).joinToString(": ")
                    stateDescription = if (open) "Expanded" else "Collapsed"
                    if (open) collapse { open = false; true } else expand { open = true; true }
                    if (error) this.error("Invalid")
                    if (!enabled) disabled()
                },
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(theme.spacing.half),
        ) {
            Text(words.text, Modifier.weight(1f), style = theme.typography.bodyMedium, color = if (words.empty) c.placeholder else c.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            AxfIcon(if (open) "chevron-up" else "chevron-down", size = theme.spacing.iconSize, tint = c.muted, contentDescription = null)
        }
        // no host: the list opens in place, inside the layout it is in
        if (open && layer == null) DropdownPanel(options, value, multiple, label, loading, empty, search, query, { query = it }, pick, Modifier.fillMaxWidth().padding(top = theme.spacing.half), sheetMode = false)
    }

    if (layer != null) {
        // the list is drawn in the host's layer; set again after every composition so it shows what is chosen now
        DisposableEffect(layer) { onDispose { if (layer.owner === key) { layer.panel = null; layer.owner = null } } }
        SideEffect {
            if (!open) { if (layer.owner === key) { layer.panel = null; layer.owner = null } }
            else {
                layer.owner = key
                layer.panel = {
                    val vw = with(density) { layer.size.width.toDp().value.roundToInt() }
                    val mode = DropdownRules.presentation(vw, options.size, sheet)
                    val imeBottom = WindowInsets.ime.getBottom(density).toFloat()
                    val boundsH = (layer.size.height - imeBottom).coerceAtLeast(0f)
                    if (mode == "sheet") {
                        Box(Modifier.fillMaxSize().background(c.scrim.copy(alpha = theme.opacityScrim)).clickable(onClickLabel = "Close") { open = false })
                        Column(Modifier.align(Alignment.BottomCenter).offset { IntOffset(0, -imeBottom.roundToInt()) }.fillMaxWidth()
                            .heightIn(max = with(density) { (boundsH * 0.7f).toDp() })
                            .clip(theme.shapes.lgShape).background(c.surface, theme.shapes.lgShape)) {
                            Row(Modifier.fillMaxWidth().padding(theme.spacing.oneHalf), verticalAlignment = Alignment.CenterVertically) {
                                Text(label ?: "", Modifier.weight(1f).semantics { heading() }, style = theme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold), color = c.text)
                                if (multiple) AxfButton(DropdownRules.WORDS.getValue("done"), { open = false })
                            }
                            DropdownPanel(options, value, multiple, label, loading, empty, search, query, { query = it }, pick, Modifier.fillMaxWidth(), sheetMode = true)
                        }
                    } else {
                        val a = DropdownRules.Box((anchor.top - layer.originY).toDouble(), (anchor.left - layer.originX).toDouble(), anchor.width.toDouble(), anchor.height.toDouble())
                        val b = DropdownRules.Box(0.0, 0.0, layer.size.width.toDouble(), boundsH.toDouble())
                        val rowPx = with(density) { maxOf(theme.spacing.rowHeight, theme.spacing.touchTarget).toPx() }
                        val want = (options.size.coerceAtLeast(1) * rowPx + (if (DropdownRules.wantsSearch(options.size, search)) rowPx * 1.5f else 0f)).toDouble()
                        val p = DropdownRules.place(a, b, want, gap = with(density) { theme.spacing.half.toPx() }.toDouble())
                        if (p.hidden) { SideEffect { open = false } } else {
                            // a tap beside the list closes it
                            Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { open = false } })
                            DropdownPanel(options, value, multiple, label, loading, empty, search, query, { query = it }, pick,
                                Modifier.offset { IntOffset(p.left.roundToInt(), p.top.roundToInt()) }
                                    .width(with(density) { p.width.toFloat().toDp() })
                                    .heightIn(max = with(density) { p.maxHeight.toFloat().toDp() })
                                    .shadow(theme.spacing.one, theme.shapes.mdShape), sheetMode = false)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DropdownPanel(
    options: List<DropdownRules.Option>,
    value: List<String>,
    multiple: Boolean,
    label: String?,
    loading: Boolean,
    empty: String?,
    search: Boolean?,
    query: String,
    onQuery: (String) -> Unit,
    pick: (Int) -> Unit,
    modifier: Modifier,
    sheetMode: Boolean,
) {
    val theme = Axf.theme
    val c = theme.colors
    val rows = DropdownRules.rows(options, query)
    val shown = DropdownRules.shown(rows)
    val shape = if (sheetMode) theme.shapes.lgShape else theme.shapes.mdShape
    Column(
        modifier.clip(shape).background(c.surface, shape).border(theme.spacing.borderWidth, c.border, shape)
            .semantics { collectionInfo = CollectionInfo(rowCount = shown.size, columnCount = 1); contentDescription = label ?: "" },
    ) {
        if (DropdownRules.wantsSearch(options.size, search)) {
            AxfTextField(query, onQuery, Modifier.fillMaxWidth().padding(theme.spacing.one), placeholder = DropdownRules.WORDS.getValue("search"), leadingIcon = "search")
        }
        when {
            loading && options.isEmpty() -> StateLine(DropdownRules.WORDS.getValue("loading"))
            shown.isEmpty() -> StateLine(if (options.isEmpty()) (empty ?: DropdownRules.WORDS.getValue("empty")) else "${DropdownRules.WORDS.getValue("noMatch")} \"$query\"")
            else -> LazyColumn(Modifier.fillMaxWidth().padding(theme.spacing.half)) {
                for (r in rows) when (r) {
                    is DropdownRules.Row.Group -> item(key = "g:${r.label}") {
                        Text(r.label.uppercase(), Modifier.padding(horizontal = theme.spacing.one, vertical = theme.spacing.half).semantics { heading() }, style = theme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold), color = c.muted)
                    }
                    is DropdownRules.Row.Item -> item(key = "o:${r.index}") {
                        val o = options[r.index]
                        val on = o.value in value && !(multiple && o.none)
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = maxOf(theme.spacing.rowHeight, theme.spacing.touchTarget))
                                .clip(theme.shapes.smShape).background(if (on) c.accentSoft else c.surface, theme.shapes.smShape)
                                .clickable(enabled = !o.disabled, role = if (multiple) Role.Checkbox else Role.RadioButton) { pick(r.index) }
                                .alpha(if (o.disabled) theme.opacityDisabled else 1f)
                                .padding(horizontal = theme.spacing.one, vertical = theme.spacing.half)
                                .semantics {
                                    selected = on
                                    collectionItemInfo = CollectionItemInfo(rowIndex = r.pos - 1, rowSpan = 1, columnIndex = 0, columnSpan = 1)
                                    stateDescription = "${r.pos} of ${r.size}"
                                    if (o.disabled) disabled()
                                },
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(theme.spacing.one),
                        ) {
                            // the mark: a tick for the one chosen; a box (ticked or not) for many choices
                            Box(
                                Modifier.size(theme.spacing.iconSize).then(if (multiple) Modifier.clip(theme.shapes.xsShape).background(if (on) c.accent else c.surface, theme.shapes.xsShape).border(theme.spacing.borderWidth, if (on) c.accent else c.border, theme.shapes.xsShape) else Modifier),
                                contentAlignment = Alignment.Center,
                            ) { if (on) AxfIcon("check", size = theme.spacing.iconSize, tint = if (multiple) c.accentText else c.accent, contentDescription = null) }
                            if (o.icon.isNotEmpty()) AxfIcon(o.icon, size = theme.spacing.iconSize, tint = c.muted, contentDescription = null)
                            Column(Modifier.weight(1f)) {
                                Text(o.label, style = theme.typography.bodyMedium.copy(fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal), color = if (o.none) c.muted else if (on) c.accent else c.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                if (o.hint.isNotEmpty()) Text(o.hint, style = theme.typography.bodySmall, color = c.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StateLine(text: String) {
    val theme = Axf.theme
    Text(text, Modifier.fillMaxWidth().padding(theme.spacing.oneHalf), style = theme.typography.bodyMedium, color = theme.colors.muted)
}
