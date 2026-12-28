package ai.amberx.axf.kernel.dropdown

import java.text.Normalizer
import java.time.LocalDate
import java.time.YearMonth

/**
 * dropdown@1, the pure rules (spec: framework/spec/DROPDOWN.md). The same design as the web's
 * `framework/core/dropdown.mjs`, function for function; both replay `spec/fixtures/dropdown.json`
 * (DropdownConformanceTest). Drawn by axf-ui's `AxfDropdown` (Compose) and `AxfDropdownView` (a plain View, for overlay
 * windows). No Android imports: the kernel stays pure Kotlin.
 */
public object DropdownRules {
    public const val CONTRACT: String = "dropdown@1"

    public object Defaults {
        public const val SEARCH_AT: Int = 8
        public const val SHEET_AT: Int = 7
        public const val PHONE_MAX: Int = 600
        public const val GAP: Int = 4
        public const val MIN_LIST: Int = 120
        public const val PAGE: Int = 8
    }

    /** The plain words every port uses for the same thing. */
    public val WORDS: Map<String, String> = linkedMapOf(
        "placeholder" to "Choose…", "none" to "None", "loading" to "Loading…", "empty" to "Nothing to choose from", "noMatch" to "No match for",
        "search" to "Search", "chosen" to "chosen", "done" to "Done", "clear" to "Clear", "yes" to "Yes", "no" to "No", "ok" to "OK",
        "today" to "Today", "previousMonth" to "Previous month", "nextMonth" to "Next month", "notAChoice" to "is not one of the choices", "several" to "matches more than one choice",
    )

    private fun w(k: String): String = WORDS.getValue(k)

    public data class OptionInput(val value: String, val label: String? = null, val group: String? = null, val icon: String? = null, val hint: String? = null, val disabled: Boolean = false)
    public data class Option(val value: String, val label: String, val group: String, val icon: String, val hint: String, val disabled: Boolean, val none: Boolean)

    public sealed class Row {
        public data class Group(val label: String) : Row()
        public data class Item(val index: Int, val pos: Int, val size: Int) : Row()
    }

    public data class Picked(val value: List<String>, val single: String?, val close: Boolean, val changed: Boolean)
    public data class Summary(val text: String, val empty: Boolean)
    public data class Box(val top: Double, val left: Double, val width: Double, val height: Double)
    public data class Place(val side: String, val top: Double, val left: Double, val width: Double, val maxHeight: Double, val hidden: Boolean)
    public data class Voice(val value: String? = null, val label: String? = null, val clear: Boolean = false, val error: String? = null, val near: List<String> = emptyList())
    public data class Day(val date: String, val day: Int, val inMonth: Boolean, val disabled: Boolean)
    public data class Month(val title: String, val days: List<String>, val weeks: List<List<Day>>)
    public data class QButton(val id: String, val label: String, val primary: Boolean, val danger: Boolean? = null)
    public data class Question(val buttons: List<QButton>, val dismiss: String, val focus: String)

    /** Text as it is compared: small letters, accents dropped, runs of spaces as one. */
    public fun fold(text: String?): String =
        Normalizer.normalize(text ?: "", Normalizer.Form.NFD).replace(Regex("[\\u0300-\\u036f]"), "").lowercase().replace(Regex("\\s+"), " ").trim()

    /** The choices, one shape; `none` (a label) adds the None choice first (value ""). The first of two equal values counts. */
    public fun normalize(options: List<OptionInput>, none: String? = null): List<Option> {
        val out = mutableListOf<Option>()
        val seen = mutableSetOf<String>()
        if (none != null) { out += Option("", none.ifEmpty { w("none") }, "", "", "", disabled = false, none = true); seen += "" }
        for (o in options) {
            if (!seen.add(o.value)) continue
            out += Option(o.value, (o.label ?: o.value).ifEmpty { o.value }, o.group ?: "", o.icon ?: "", o.hint ?: "", o.disabled, none = false)
        }
        return out
    }

    public fun matches(o: Option, query: String): Boolean {
        val q = fold(query)
        if (q.isEmpty()) return true
        val hay = fold("${o.label} ${o.hint} ${o.group}")
        return q.split(" ").all { hay.contains(it) }
    }

    /** The rows the list shows: loose options first, then each group with its heading; places counted from 1. */
    public fun rows(options: List<Option>, query: String = ""): List<Row> {
        val keep = options.withIndex().filter { (_, o) -> o.none || matches(o, query) }
        val loose = keep.filter { it.value.group.isEmpty() }
        val groups = LinkedHashMap<String, MutableList<Int>>()
        for (k in keep) if (k.value.group.isNotEmpty()) groups.getOrPut(k.value.group) { mutableListOf() } += k.index
        val raw = mutableListOf<Any>()
        loose.forEach { raw += it.index }
        for ((g, items) in groups) { raw += g; items.forEach { raw += it } }
        val size = raw.count { it is Int }
        var pos = 0
        return raw.map { if (it is Int) { pos += 1; Row.Item(it, pos, size) } else Row.Group(it as String) }
    }

    public fun shown(rows: List<Row>): List<Int> = rows.filterIsInstance<Row.Item>().map { it.index }

    /** Where the highlight goes for a key among the options shown; disabled ones skipped; no wrap. */
    public fun moveActive(options: List<Option>, shown: List<Int>, active: Int, key: String, page: Int = Defaults.PAGE): Int {
        fun on(i: Int) = options.getOrNull(i)?.disabled == false
        val ok = shown.filter(::on)
        if (ok.isEmpty()) return -1
        val pos = shown.indexOf(active)
        fun walk(dir: Int, steps: Int): Int {
            var at = if (pos < 0) (if (dir > 0) -1 else shown.size) else pos
            var got = if (pos >= 0 && on(active)) active else -1
            var n = 0
            while (n < steps) {
                at += dir
                if (at < 0 || at >= shown.size) break
                if (on(shown[at])) { got = shown[at]; n += 1 }
            }
            return if (got >= 0) got else if (dir > 0) ok.last() else ok.first()
        }
        return when (key) {
            "Home" -> ok.first()
            "End" -> ok.last()
            "ArrowDown" -> walk(1, 1)
            "ArrowUp" -> walk(-1, 1)
            "PageDown" -> walk(1, maxOf(1, page))
            "PageUp" -> walk(-1, maxOf(1, page))
            else -> active
        }
    }

    public fun typeahead(options: List<Option>, shown: List<Int>, active: Int, typed: String): Int {
        val t = fold(typed)
        if (t.isEmpty()) return active
        val ok = shown.filter { options.getOrNull(it)?.disabled == false }
        if (ok.isEmpty()) return active
        val start = if (t.length == 1) ok.indexOf(active) + 1 else maxOf(0, ok.indexOf(active))
        for (k in ok.indices) {
            val i = ok[(start + k) % ok.size]
            if (fold(options[i].label).startsWith(t)) return i
        }
        return active
    }

    /** What a key does: open, close, pick, toggle, move, tab, type or none (key names as on the web). */
    public fun keyIntent(key: String, open: Boolean = false, multiple: Boolean = false, inSearch: Boolean = false, alt: Boolean = false): String {
        if (!open) {
            if (key == "ArrowDown" || key == "ArrowUp" || key == "Enter" || key == " " || key == "Home" || key == "End") return "open"
            return if (key.length == 1) "type" else "none"
        }
        if (key == "Escape") return "close"
        if (key == "Tab") return "tab"
        if (alt && key == "ArrowUp") return "close"
        if (key in setOf("ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp")) return if (inSearch && (key == "Home" || key == "End")) "none" else "move"
        if (key == "Enter") return if (multiple) "toggle" else "pick"
        if (key == " ") return if (inSearch) "none" else if (multiple) "toggle" else "pick"
        return if (key.length == 1 && !inSearch) "type" else "none"
    }

    /** The value after a pick: single = that value (closes); many = toggled, None clears; disabled changes nothing. */
    public fun pickSingle(options: List<Option>, value: String, index: Int): Picked {
        val o = options.getOrNull(index)
        if (o == null || o.disabled) return Picked(emptyList(), value, close = false, changed = false)
        return Picked(emptyList(), o.value, close = true, changed = o.value != value)
    }

    public fun pickMany(options: List<Option>, value: List<String>, index: Int): Picked {
        val o = options.getOrNull(index)
        if (o == null || o.disabled) return Picked(value, null, close = false, changed = false)
        if (o.none) return Picked(emptyList(), null, close = false, changed = value.isNotEmpty())
        val now = value.toMutableSet()
        if (!now.remove(o.value)) now += o.value
        return Picked(options.filter { it.value in now }.map { it.value }, null, close = false, changed = true)
    }

    public fun summarySingle(options: List<Option>, value: String, placeholder: String? = null): Summary {
        val o = options.firstOrNull { it.value == value } ?: return Summary(placeholder ?: w("placeholder"), true)
        return Summary(o.label, o.none && o.label.isEmpty())
    }

    public fun summaryMany(options: List<Option>, value: List<String>, placeholder: String? = null): Summary {
        val chosen = options.filter { !it.none && it.value in value }
        if (chosen.isEmpty()) return Summary(placeholder ?: w("placeholder"), true)
        if (chosen.size <= 2) return Summary(chosen.joinToString(", ") { it.label }, false)
        return Summary("${chosen.size} ${w("chosen")}", false)
    }

    /** `search`: true, false or null (= auto: a long list). */
    public fun wantsSearch(count: Int, search: Boolean? = null, at: Int = Defaults.SEARCH_AT): Boolean = search ?: (count >= at)

    /** "list" or "sheet". `sheet`: true, false or null (= auto: a phone and a long list). */
    public fun presentation(width: Int, count: Int, sheet: Boolean? = null, phoneMax: Int = Defaults.PHONE_MAX, sheetAt: Int = Defaults.SHEET_AT): String =
        when (sheet) { true -> "sheet"; false -> "list"; null -> if (width <= phoneMax && count >= sheetAt) "sheet" else "list" }

    public fun place(anchor: Box, bounds: Box, want: Double, minWidth: Double = 0.0, gap: Double = Defaults.GAP.toDouble(), minList: Double = Defaults.MIN_LIST.toDouble()): Place {
        val aBottom = anchor.top + anchor.height
        val bBottom = bounds.top + bounds.height
        val bRight = bounds.left + bounds.width
        val hidden = aBottom <= bounds.top || anchor.top >= bBottom || anchor.left + anchor.width <= bounds.left || anchor.left >= bRight
        val below = maxOf(0.0, bBottom - aBottom - gap)
        val above = maxOf(0.0, anchor.top - bounds.top - gap)
        val need = maxOf(0.0, want)
        val side = if (need <= below || below >= minOf(need, minList) || below >= above) "below" else "above"
        val room = if (side == "below") below else above
        val height = maxOf(0.0, minOf(need, room))
        val width = minOf(bounds.width, maxOf(anchor.width, minWidth))
        val left = minOf(maxOf(anchor.left, bounds.left), bRight - width)
        val top = if (side == "below") aBottom + gap else anchor.top - gap - height
        return Place(side, top, left, width, height, hidden)
    }

    /** Screen-reader attributes as the web names them (Compose and Views map them onto their own semantics). */
    public fun fieldAria(open: Boolean, listId: String, label: String?, activeId: String? = null, disabled: Boolean = false): Map<String, String> {
        val m = linkedMapOf("role" to "combobox", "aria-haspopup" to "listbox", "aria-expanded" to if (open) "true" else "false", "aria-controls" to listId)
        if (!label.isNullOrEmpty()) m["aria-label"] = label
        if (disabled) m["aria-disabled"] = "true"
        if (open && activeId != null) m["aria-activedescendant"] = activeId
        return m
    }

    public fun listAria(listId: String, label: String?, multiple: Boolean): Map<String, String> {
        val m = linkedMapOf("role" to "listbox", "id" to listId)
        if (!label.isNullOrEmpty()) m["aria-label"] = label
        if (multiple) m["aria-multiselectable"] = "true"
        return m
    }

    public fun optionAria(selected: Boolean, disabled: Boolean, pos: Int, size: Int): Map<String, String> {
        val m = linkedMapOf("role" to "option", "aria-selected" to if (selected) "true" else "false")
        if (disabled) m["aria-disabled"] = "true"
        m["aria-posinset"] = pos.toString()
        m["aria-setsize"] = size.toString()
        return m
    }

    private val CLEAR = setOf("none", "nothing", "clear", "no choice", "empty")
    private val LEAD = Regex("^(?:choose|pick|select|set( it)? to|use)\\s+")

    /** What a spoken choice means (exact, then the start of a label, then inside it); None for "none", "nothing", "clear". */
    public fun voicePick(options: List<Option>, spoken: String): Voice {
        val s = fold(spoken).replace(LEAD, "")
        if (s.isEmpty()) return Voice(error = "\"$spoken\" ${w("notAChoice")}")
        val live = options.filter { !it.disabled }
        if (s in CLEAR) {
            val none = live.firstOrNull { it.none }
            return if (none != null) Voice(value = none.value, label = none.label) else Voice(value = "", label = w("none"), clear = true)
        }
        val tiers: List<(Option) -> Boolean> = listOf(
            { o -> fold(o.label) == s || fold(o.value) == s },
            { o -> fold(o.label).startsWith(s) },
            { o -> fold(o.label).contains(s) || fold(o.hint).contains(s) },
        )
        for (t in tiers) {
            val hit = live.filter(t)
            if (hit.size == 1) return Voice(value = hit[0].value, label = hit[0].label)
            if (hit.size > 1) return Voice(error = "\"$spoken\" ${w("several")}", near = hit.take(5).map { it.label })
        }
        return Voice(error = "\"$spoken\" ${w("notAChoice")}")
    }

    private fun pad2(n: Int) = n.toString().padStart(2, '0')
    private fun toMin(t: String?): Int? = Regex("^(\\d{1,2}):(\\d{2})$").find(t ?: "")?.let { it.groupValues[1].toInt() * 60 + it.groupValues[2].toInt() }

    public fun timeOptions(step: Int = 30, from: String = "00:00", to: String = "23:59", hours: Int = 24): List<OptionInput> {
        val a = toMin(from) ?: 0
        val b = toMin(to) ?: 1439
        val s = if (step <= 0) 30 else step
        val out = mutableListOf<OptionInput>()
        var m = a
        while (m <= b) {
            val h = m / 60; val mm = m % 60
            val value = "${pad2(h)}:${pad2(mm)}"
            val label = if (hours == 12) "${((h + 11) % 12) + 1}:${pad2(mm)} ${if (h < 12) "AM" else "PM"}" else value
            out += OptionInput(value, label)
            m += s
        }
        return out
    }

    private val MONTHS = listOf("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")
    private val DAYS = listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")

    /** Six weeks of the month (`month` from 1), day names from `weekStart` (0 Sunday, 1 Monday), days outside min..max off. */
    public fun monthGrid(year: Int, month: Int, weekStart: Int = 1, min: String = "", max: String = ""): Month {
        val first = YearMonth.of(year, 1).plusMonths((month - 1).toLong()).atDay(1)
        val dow = first.dayOfWeek.value % 7 // Sunday = 0
        val lead = (dow - weekStart + 7) % 7
        val start = first.minusDays(lead.toLong())
        val weeks = (0 until 6).map { wk ->
            (0 until 7).map { d ->
                val at: LocalDate = start.plusDays((wk * 7 + d).toLong())
                val date = at.toString()
                Day(date, at.dayOfMonth, at.monthValue == first.monthValue && at.year == first.year, (min.isNotEmpty() && date < min) || (max.isNotEmpty() && date > max))
            }
        }
        return Month("${MONTHS[first.monthValue - 1]} ${first.year}", (0 until 7).map { DAYS[(it + weekStart) % 7] }, weeks)
    }

    public fun shiftMonth(ym: String, by: Int): String {
        val (y, m) = ym.split("-").map { it.toInt() }
        val d = YearMonth.of(y, m).plusMonths(by.toLong())
        return "${d.year}-${pad2(d.monthValue)}"
    }

    /** The yes-or-no question's and the message box's buttons, and what Escape, Back or a tap outside answers. */
    public fun questionButtons(kind: String, yes: String? = null, no: String? = null, ok: String? = null, danger: Boolean = false): Question {
        if (kind == "message") return Question(listOf(QButton("ok", ok?.ifEmpty { null } ?: w("ok"), true)), "ok", "ok")
        return Question(
            listOf(QButton("no", no?.ifEmpty { null } ?: w("no"), false), QButton("yes", yes?.ifEmpty { null } ?: w("yes"), true, danger)),
            "no", if (danger) "no" else "yes",
        )
    }
}
