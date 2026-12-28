package ai.amberx.axf.ui.studio

import ai.amberx.axf.kernel.dropdown.DropdownRules
import ai.amberx.axf.kernel.dropdown.DropdownRules.OptionInput
import ai.amberx.axf.ui.components.AxfDropdown
import ai.amberx.axf.ui.components.AxfDropdownHost
import ai.amberx.axf.ui.components.AxfDropdownMany
import ai.amberx.axf.ui.components.AxfField
import ai.amberx.axf.ui.components.AxfMessage
import ai.amberx.axf.ui.components.AxfQuestion
import ai.amberx.axf.ui.components.AxfButton
import ai.amberx.axf.ui.theme.Axf
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight

/**
 * The drop-down library's demo screen on Android (dropdown@1): every state, the same as the web's demo page
 * (framework/libs/dropdown/demo): one choice, a None choice, groups with hints and a disabled choice, a long list with
 * search (a sheet on a phone), many choices, loading, nothing to choose from, turned off, an error, a drop-down inside a
 * scrolling box, the time and date lists, the yes-or-no question and the message box. Light and dark follow the theme.
 */
@Composable
public fun DropdownDemo() {
    val theme = Axf.theme
    val c = theme.colors
    var size by remember { mutableStateOf("m") }
    var folder by remember { mutableStateOf("") }
    var food by remember { mutableStateOf("apple") }
    var country by remember { mutableStateOf("") }
    var days by remember { mutableStateOf(listOf("Monday", "Friday")) }
    var region by remember { mutableStateOf("") }
    var start by remember { mutableStateOf("09:30") }
    var colour by remember { mutableStateOf("Blue") }
    var asking by remember { mutableStateOf(false) }
    var telling by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf("") }
    val countries = listOf("Argentina", "Australia", "Brazil", "Canada", "Chile", "Denmark", "France", "Germany", "India", "Ireland", "Italy", "Japan", "Kenya", "Mexico", "New Zealand", "Norway", "Portugal", "Spain", "Sweden", "United Kingdom", "United States").map { OptionInput(it) }
    AxfDropdownHost(Modifier.fillMaxSize().background(c.bg)) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(theme.spacing.two), verticalArrangement = Arrangement.spacedBy(theme.spacing.two)) {
            Text("Drop-downs", style = theme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold), color = c.text)
            if (said.isNotEmpty()) Text(said, style = theme.typography.bodySmall, color = c.muted)
            AxfField("Size", hint = "One choice") { AxfDropdown(listOf(OptionInput("s", "Small"), OptionInput("m", "Medium"), OptionInput("l", "Large")), size, { size = it }, label = "Size") }
            AxfField("Folder", hint = "With a None choice") { AxfDropdown(listOf("Inbox", "Work", "Home").map { OptionInput(it) }, folder, { folder = it }, label = "Folder", none = "No folder", placeholder = "Choose a folder") }
            AxfField("Food", hint = "Groups, hints and a disabled choice") {
                AxfDropdown(listOf(OptionInput("apple", "Apple", "Fruit", hint = "Crisp and sweet"), OptionInput("banana", "Banana", "Fruit", hint = "Out of stock", disabled = true), OptionInput("cherry", "Cherry", "Fruit"), OptionInput("carrot", "Carrot", "Vegetables"), OptionInput("pea", "Pea", "Vegetables")), food, { food = it }, label = "Food")
            }
            AxfField("Country", hint = "A long list: search; a sheet on a phone") { AxfDropdown(countries, country, { country = it }, label = "Country", placeholder = "Choose a country") }
            AxfField("Days", hint = "Many choices") { AxfDropdownMany(listOf("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday").map { OptionInput(it) }, days, { days = it }, label = "Days", none = "No days") }
            AxfField("Projects", hint = "Loading") { AxfDropdown(emptyList(), "", {}, label = "Projects", loading = true) }
            AxfField("Builds", hint = "Nothing to choose from") { AxfDropdown(emptyList(), "", {}, label = "Builds", empty = "No builds yet: start one in Build Studio", placeholder = "Choose a build") }
            AxfField("Plan", hint = "Turned off") { AxfDropdown(listOf(OptionInput("Free"), OptionInput("Pro")), "Free", {}, label = "Plan", enabled = false) }
            AxfField("Region", error = if (region.isEmpty()) "Choose a region to go on" else null) { AxfDropdown(listOf("Europe", "Americas", "Asia").map { OptionInput(it) }, region, { region = it }, label = "Region", placeholder = "Choose a region", error = region.isEmpty()) }
            AxfField("Start", hint = "A time") { AxfDropdown(DropdownRules.timeOptions(30, "08:00", "18:00"), start, { start = it }, label = "Start") }
            Column(Modifier.heightIn(max = theme.spacing.x(24)).verticalScroll(rememberScrollState())) {
                Text("This box scrolls; the list opens over its edge and is never cut off.", style = theme.typography.bodySmall, color = c.muted)
                AxfField("Colour", hint = "Inside a scrolling box") { AxfDropdown(listOf("Red", "Orange", "Yellow", "Green", "Blue", "Indigo", "Violet").map { OptionInput(it) }, colour, { colour = it }, label = "Colour", sheet = false) }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(theme.spacing.one)) {
                AxfButton("Ask a yes-or-no question", { asking = true })
                AxfButton("Show a message", { telling = true })
            }
        }
        if (asking) AxfQuestion("Delete this build?", "The build and its notes are removed. This cannot be undone.", { yes -> asking = false; said = if (yes) "Answered: delete" else "Answered: keep" }, yes = "Delete", no = "Keep", danger = true)
        if (telling) AxfMessage("Saved", "Your change is saved on axHub.", { telling = false; said = "Message closed" })
    }
}
