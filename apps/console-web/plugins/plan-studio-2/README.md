# Plan Studio 2.0 (plan-tree@1, plans@1)

The plan tree: plans, steps and notes nested to any depth, sent to the build orchestrator as one Pipeline 2.0 build.
Code: `tree.mjs` (store, CLI, the one `api()`), `plans.mjs` (plans@1), `web/` (the console view), `server/` (REST).
Self-tests: `node apps/console-web/plugins/plan-studio-2/test.mjs` (and the other `*.test.mjs` here).

## Send to build: the profile tag (Dec 8 2026)

The builds store is one table holding every build store profile; each row carries a profile tag. A build sent from
Plan Studio 2.0 is tagged with the **active build store profile** (`framework/cli/build-items.mjs` `activeProfile`:
`AXF_BUILD_STORE_PROFILE`, else the saved pick; see `node framework/cli/profiles.mjs store active`). Off the table (a
scratch or local store) the build profile registry answers, as before.

- No profile asked: the active profile.
- A named profile (`--profile default`): kept as asked.
- `all` (every profile): kept only with a stated reason (`--profile-reason "…"`, REST/`api()` `profileReason`). The
  reason is recorded on the build as a note (`Profile tag 'all' (every profile), asked by …: …`) and returned as
  `build.profileReason`. `all` without a reason is replaced by the active profile.

Why: rows tagged `all` were invisible to every reader that looks in one named profile (build detail, archive, the
Active tab, the status table), so a build could show as building and never be opened or archived. On rows written
before, `all` means the row is in every profile. The rule lives in one function, `buildProfileTag` in `tree.mjs`.
Decision: `_claude/memory/decisions.md` → "The profile tag of a Plan Studio 2.0 build (Dec 8 2026)".

```
node apps/console-web/plugins/plan-studio-2/tree.mjs build "<plan>" [--profile p [--profile-reason "…"]] [--preview]
```
