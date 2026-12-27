package ai.amberx.axf.kernel

import ai.amberx.axf.kernel.dropdown.DropdownRules
import ai.amberx.axf.kernel.dropdown.DropdownRules.OptionInput
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * dropdown@1 conformance (spec/fixtures/dropdown.json, written from framework/core/dropdown.mjs by
 * spec/gen-dropdown-fixture.mjs): the Kotlin rules answer every shared case the way the web's do.
 */
class DropdownConformanceTest {
    private val f: JsonObject = Json.parseToJsonElement(File("../../spec/fixtures/dropdown.json").readText()).jsonObject
    private fun JsonElement?.s(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun JsonElement?.i(): Int = (this as JsonPrimitive).intOrNull ?: (this as JsonPrimitive).doubleOrNull!!.toInt()
    private fun JsonElement?.d(): Double = (this as JsonPrimitive).doubleOrNull!!
    private fun JsonElement?.b(): Boolean = (this as? JsonPrimitive)?.booleanOrNull ?: false
    private fun JsonElement?.strings(): List<String> = (this as JsonArray).map { it.jsonPrimitive.content }
    private fun JsonObject.box(k: String): DropdownRules.Box = getValue(k).jsonObject.let { DropdownRules.Box(it["top"].d(), it["left"].d(), it["width"].d(), it["height"].d()) }
    private fun stringMap(e: JsonElement?): Map<String, String> = (e as JsonObject).mapValues { it.value.jsonPrimitive.content }

    private fun input(e: JsonElement): OptionInput = when (e) {
        is JsonPrimitive -> OptionInput(e.content)
        else -> e.jsonObject.let { OptionInput(it.getValue("value").jsonPrimitive.content, it["label"].s(), it["group"].s(), it["icon"].s(), it["hint"].s(), it["disabled"].b()) }
    }

    private val opts = DropdownRules.normalize(f.getValue("source").jsonArray.map(::input), f["none"].s())

    @Test fun `contract, defaults and words`() {
        assertEquals(f["contract"].s(), DropdownRules.CONTRACT)
        val d = f.getValue("defaults").jsonObject
        assertEquals(d["searchAt"].i(), DropdownRules.Defaults.SEARCH_AT)
        assertEquals(d["sheetAt"].i(), DropdownRules.Defaults.SHEET_AT)
        assertEquals(d["phoneMax"].i(), DropdownRules.Defaults.PHONE_MAX)
        assertEquals(d["gap"].i(), DropdownRules.Defaults.GAP)
        assertEquals(d["minList"].i(), DropdownRules.Defaults.MIN_LIST)
        assertEquals(d["page"].i(), DropdownRules.Defaults.PAGE)
        assertEquals(stringMap(f["words"]), DropdownRules.WORDS)
    }

    @Test fun `options, search and rows`() {
        val want = f.getValue("options").jsonArray.map { it.jsonObject }
        assertEquals(want.size, opts.size)
        for ((i, o) in opts.withIndex()) {
            val w = want[i]
            assertEquals(listOf(w["value"].s(), w["label"].s(), w["group"].s(), w["icon"].s(), w["hint"].s()), listOf(o.value, o.label, o.group, o.icon, o.hint), "option $i")
            assertEquals(listOf(w["disabled"].b(), w["none"].b()), listOf(o.disabled, o.none), "option $i flags")
        }
        for (c in f.getValue("fold").jsonArray.map { it.jsonObject }) assertEquals(c["output"].s(), DropdownRules.fold(c["input"].s()), "fold ${c["input"]}")
        for (c in f.getValue("rows").jsonArray.map { it.jsonObject }) {
            val got = DropdownRules.rows(opts, c["query"].s()!!).map {
                when (it) { is DropdownRules.Row.Group -> "g:${it.label}"; is DropdownRules.Row.Item -> "o:${it.index}:${it.pos}:${it.size}" }
            }
            val want2 = c.getValue("rows").jsonArray.map { r -> r.jsonObject.let { if (it["kind"].s() == "group") "g:${it["label"].s()}" else "o:${it["index"].i()}:${it["pos"].i()}:${it["size"].i()}" } }
            assertEquals(want2, got, "rows \"${c["query"]}\"")
        }
    }

    @Test fun `keyboard`() {
        for (c in f.getValue("moves").jsonArray.map { it.jsonObject }) assertEquals(c["to"].i(), DropdownRules.moveActive(opts, c.getValue("shown").jsonArray.map { it.i() }, c["active"].i(), c["key"].s()!!, c["page"].i()), "move $c")
        for (c in f.getValue("typeahead").jsonArray.map { it.jsonObject }) assertEquals(c["to"].i(), DropdownRules.typeahead(opts, c.getValue("shown").jsonArray.map { it.i() }, c["active"].i(), c["typed"].s()!!), "typeahead $c")
        for (c in f.getValue("keys").jsonArray.map { it.jsonObject }) {
            val st = c.getValue("state").jsonObject
            assertEquals(c["intent"].s(), DropdownRules.keyIntent(c["key"].s()!!, st["open"].b(), st["multiple"].b(), st["inSearch"].b(), st["alt"].b()), "key $c")
        }
    }

    @Test fun `picks and words on the field`() {
        for (c in f.getValue("picks").jsonArray.map { it.jsonObject }) {
            val r = c.getValue("result").jsonObject
            if (c["multiple"].b()) {
                val got = DropdownRules.pickMany(opts, c["value"].strings(), c["index"].i())
                assertEquals(Triple(r["value"].strings(), r["close"].b(), r["changed"].b()), Triple(got.value, got.close, got.changed), "pick $c")
            } else {
                val got = DropdownRules.pickSingle(opts, c["value"].s()!!, c["index"].i())
                assertEquals(Triple(r["value"].s(), r["close"].b(), r["changed"].b()), Triple(got.single, got.close, got.changed), "pick $c")
            }
        }
        for (c in f.getValue("summaries").jsonArray.map { it.jsonObject }) {
            val r = c.getValue("result").jsonObject
            val got = if (c["multiple"].b()) DropdownRules.summaryMany(opts, c["value"].strings(), c["placeholder"].s()) else DropdownRules.summarySingle(opts, c["value"].s()!!, c["placeholder"].s())
            assertEquals(r["text"].s() to r["empty"].b(), got.text to got.empty, "summary $c")
        }
        for (c in f.getValue("search").jsonArray.map { it.jsonObject }) {
            val s = c["search"]!!.jsonPrimitive
            val flag = if (s.isString) null else s.booleanOrNull
            assertEquals(c["on"].b(), DropdownRules.wantsSearch(c["count"].i(), flag), "search $c")
        }
        for (c in f.getValue("presentation").jsonArray.map { it.jsonObject }) {
            val sheet = (c["sheet"] as? JsonPrimitive)?.booleanOrNull
            assertEquals(c["mode"].s(), DropdownRules.presentation(c["width"].i(), c["count"].i(), sheet), "presentation $c")
        }
    }

    @Test fun `where the list goes`() {
        for (c in f.getValue("places").jsonArray.map { it.jsonObject }) {
            val p = c.getValue("place").jsonObject
            val got = DropdownRules.place(c.box("anchor"), c.box("bounds"), c["want"].d(), (c["minWidth"] as? JsonPrimitive)?.doubleOrNull ?: 0.0)
            assertEquals(DropdownRules.Place(p["side"].s()!!, p["top"].d(), p["left"].d(), p["width"].d(), p["maxHeight"].d(), p["hidden"].b()), got, "place $c")
        }
    }

    @Test fun `screen readers and voice`() {
        for (c in f.getValue("aria").jsonArray.map { it.jsonObject }) {
            val i = c.getValue("input").jsonObject
            assertEquals(stringMap(c["field"]), DropdownRules.fieldAria(i["open"].b(), i["listId"].s()!!, i["label"].s(), i["activeId"].s(), i["disabled"].b()))
            assertEquals(stringMap(c["list"]), DropdownRules.listAria(i["listId"].s()!!, i["label"].s(), i["multiple"].b()))
            val o = c.getValue("option").jsonObject
            val oi = o.getValue("input").jsonObject
            assertEquals(stringMap(o["attrs"]), DropdownRules.optionAria(oi["selected"].b(), oi["disabled"].b(), oi["pos"].i(), oi["size"].i()))
        }
        for (c in f.getValue("voice").jsonArray.map { it.jsonObject }) {
            val r = c.getValue("result").jsonObject
            val got = DropdownRules.voicePick(opts, c["spoken"].s()!!)
            assertEquals(listOf(r["value"].s(), r["label"].s(), r["error"].s()), listOf(got.value, got.label, got.error), "voice $c")
            assertEquals((r["near"] as? JsonArray)?.map { it.jsonPrimitive.content } ?: emptyList(), got.near, "voice near $c")
            assertEquals(r["clear"].b(), got.clear, "voice clear $c")
        }
    }

    @Test fun `time, date and questions`() {
        for (c in f.getValue("times").jsonArray.map { it.jsonObject }) {
            val i = c.getValue("input").jsonObject
            val got = DropdownRules.timeOptions(i["step"].i(), i["from"].s()!!, i["to"].s()!!, (i["hours"] as? JsonPrimitive)?.intOrNull ?: 24)
            assertEquals(c.getValue("options").jsonArray.map { it.jsonObject.let { o -> o["value"].s() to o["label"].s() } }, got.map { it.value to it.label }, "times $c")
        }
        for (c in f.getValue("months").jsonArray.map { it.jsonObject }) {
            val i = c.getValue("input").jsonObject
            val g = c.getValue("grid").jsonObject
            val got = DropdownRules.monthGrid(i["year"].i(), i["month"].i(), (i["weekStart"] as? JsonPrimitive)?.intOrNull ?: 1, i["min"].s() ?: "", i["max"].s() ?: "")
            assertEquals(g["title"].s(), got.title)
            assertEquals(g["days"].strings(), got.days)
            val want = g.getValue("weeks").jsonArray.map { wk -> wk.jsonArray.map { d -> d.jsonObject.let { DropdownRules.Day(it["date"].s()!!, it["day"].i(), it["inMonth"].b(), it["disabled"].b()) } } }
            assertEquals(want, got.weeks, "month $i")
        }
        for (c in f.getValue("shiftMonth").jsonArray.map { it.jsonObject }) assertEquals(c["to"].s(), DropdownRules.shiftMonth(c["ym"].s()!!, c["by"].i()))
        for (c in f.getValue("questions").jsonArray.map { it.jsonObject }) {
            val r = c.getValue("result").jsonObject
            val got = DropdownRules.questionButtons(c["kind"].s()!!, c["yes"].s(), c["no"].s(), c["ok"].s(), c["danger"].b())
            val want = r.getValue("buttons").jsonArray.map { it.jsonObject.let { b -> DropdownRules.QButton(b["id"].s()!!, b["label"].s()!!, b["primary"].b(), (b["danger"] as? JsonPrimitive)?.booleanOrNull) } }
            assertEquals(want, got.buttons, "question $c")
            assertEquals(r["dismiss"].s() to r["focus"].s(), got.dismiss to got.focus)
        }
    }
}
