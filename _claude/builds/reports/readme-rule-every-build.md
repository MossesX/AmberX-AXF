# readme-rule-every-build: every build ships a basic Markdown readme

Brett, Nov 4 2026 (voice): "We gotta structure the documentation engine later anyway, so leave that out. Just get basic
documentation. In Markdown." Asked whether every future build should include a basic Markdown readme: "Yeah."

Model Opus · agent Kotlin Kat (session default) · branch `claude/readme-rule-every-build`.

## What changed
- **Rule:** `_claude/rules/RULES.md` and `CLAUDE.md`: every build ships, in the same PR, a plain Markdown
  `docs/README.md` inside the plugin / app / module folder it adds or changes (or a section in an existing one): what it
  does, how to use it (screens, settings, right-click actions, voice commands), commands (API / MCP / CLI),
  troubleshooting. No docs engine.
- **Briefs:** rule `docs-readme` in the build rules store (build-rules@1; doer session, brief block rules, applies
  builds, check `node framework/cli/check-docs-readme.mjs`), added with `gate/build-rules.mjs add`. Every build brief
  gets it from there (`briefBlocks`). Rebased Nov 29 2026: the first PR (#337) hand-wrote `DOCS_RULE` / `DOCS_NOTE` into
  the orchestrator, Build manager and headless launcher; main has since moved brief rules into the store (and removed
  the Build manager), so those constants were dropped in favour of the store record.
- **CI:** `framework/cli/check-docs-readme.mjs` (+ `--self-test`), a step in the engine sweep of `android.yml`
  (checkout now `fetch-depth: 2`). It fails when the change adds a new folder under `apps/`, `apps/*/plugins/`,
  `framework/libs/` or `framework/android/` without `docs/README.md`. Folders that exist on the base are grandfathered.
  Base = `HEAD^1` in Actions (the PR merge commit's first parent), else the merge base with `origin/main`; no base
  reachable = skipped with a note.

## Tests
- check-docs-readme self-test passes; the clean tree passes against `origin/main`.
- `gate/build-rules.mjs brief readme-rule-every-build` carries the rule; `build-rules-migrate.mjs --check` and
  `check-build-rules.mjs` pass.

## Not done (on purpose)
- No documentation engine (planned separately).
- Grandfathered folders aren't checked for a readme section when a build changes them; that half is a brief rule only.
