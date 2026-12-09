# Rule decisions (console plugin)

The rule screen for the Tighten Up Watchdog review: one entry per rule with the decision and everything behind it,
the log of every decision and change, and the settings tied to each rule.

```
plugins/rule-decisions/
  plugin.json, install.mjs, uninstall.mjs      manifest and lifecycle
  server/                                      routes list / get / log (namespaces plugins/rule-decisions/decisions and /log)
  seed/                                        one entry per rule (all 84 plus the review's new rules and items)
  web/grid/                                    the decisions DataGrid (one row per rule, expands to the decision)
  web/log/                                     the decision log panel
  web/settings/                                the rule settings panel
```

Data lives only in the plugin's lifecycle data dir and its data-store@1 namespaces; uninstalling removes it.

## Rule decision log (`web/log/`)

`<RuleDecisionLog rule?="r15" pollMs?={0} />` shows every entry of `GET /api/plugins/rule-decisions/log`
(`?rule=` for one rule), newest first: time, what happened (Decided, Changed, Reopened, Dropped, Merged, Kept,
Setting, Note), who (Brett, Amber or the named caller), the rule and the sentence. A line with more behind it
(decision, from → to, why, Brett's words, via) opens to show it. Search and a who filter sit above the lines.

It is a regular log panel with the console's default look and is **not built on the log library**: there is no
log library yet. The panel is split so the library can take it over later without touching the rule screen:

- `LogPanel.tsx` knows nothing about rules. Its props are the guess at what the library's log view will take:
  `lines` (`LogLine[]`, or `null` while loading), `error`, `onRefresh`, `title`, `subjectLabel`, `emptyText`.
- `log-core.mjs` holds the `LogLine` shape (`{ id, at, level: info | ok | warn | error, tag, who, subject, text,
  detail: [label, value][] }`), filtering, and `fromRuleDecisionLog`, the only code that knows this plugin's entries.
  It reads entries leniently (`action` / `kind`, `summary` / `text` / `note`, `by` as a name or an actor object).

When the log library lands: replace `LogPanel` with the library's view, keep `fromRuleDecisionLog` as the adapter.

## Rule settings (`web/settings/`)

`<RuleSettings rule?="r79" />` lists every setting and switch that any plugin registered in the settings store
(settings-store@1, `GET /api/settings-store` joined with `/api/settings-store/registry`) with a non-empty `rules`
list, sorted by rule; with `rule` it shows that rule's settings only, otherwise a rule filter. Each row shows the
rules it belongs to, whether it is Brett-only, its key, whether it is on the default, and:

- **edits in place** with the framework control for its type (switch, choice: saved on change; number, text,
  list, JSON: Save / Cancel). Values are checked before sending and the store checks again; a refusal shows on the row.
  Saves go as Brett's own signed-in session first (owner-only keys take only that), then with the console token;
  **Use default** clears the saved value.
- **links to where it also lives**: *Open in &lt;plugin&gt; settings* runs the console action
  `plugin.settings.open:<plugin>` (that plugin's sub-tab under Settings → Plugins).

While the settings store is not on the console (the route answers 404 or not JSON) the panel shows an empty state
and nothing else.

## Checks

- `node apps/console-web/plugins/rule-decisions/web/settings/settings-core.check.mjs`: the log and settings cores.
- `node framework/cli/check-theme.mjs apps/console-web/plugins/rule-decisions`, `check-controls.mjs`, `check-toolbars.mjs`.
- `node framework/cli/plugin-lifecycle.mjs check rule-decisions`.
