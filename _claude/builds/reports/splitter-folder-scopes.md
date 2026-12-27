# Splitter: a folder in a plan's file list is a scope (Dec 27 2026)

Rules version: d27-e5782169 (the framework's shipped defaults).

## What changed

Both copies of the splitter, the same change: `apps/console-web/plugins/pipeline-v1/server/splitter.py` (Pipeline v1,
in charge until the switch) and `apps/devconsole/plugins/pipeline/host/splitter.py`.

- `plan_list(step)` splits a step's own list into files named one by one and folders (a path ending in `/`, a folder of
  the repo, or a glob read as the folder it starts in). A folder is a scope: where the splitter looks. It is never a
  file two steps clash on. Files a person named are kept as they are (`from: plan`).
- `fills()` is now true for a step whose list holds a folder, so every step left without a real file goes through the
  model pass, with the file list of its scopes.
- The model pass's file list: up to 50,000 files are read from the scopes, then cut to 600 by `pick_index` (the files
  whose path shares the most words with the steps first). The split log says when it was cut ("cut to 600 of N").
- `plugin_names()` reads `apps/devconsole/plugins` and `apps/console-web/plugins` in both copies.
- A step's own `after` is kept whatever the files, with the dependencies the rules and the model find.
- A step whose files cannot be worked out runs alone, and the log says why (model pass off, failed, or named none).
- The hold between builds: `work_out_queued()` works out the real files of queued builds (at most two a pass) before
  one is taken and reports them to Build Studio (`filesFrom: splitter`), so its hold compares real files. The new
  Build Studio's `pipeline.next` takes `queued: true` to list them; the old one is read through its `state()`.

## Tests

`split_scopes.py` is one scenario file kept byte for byte the same in both plugins (`cmp` says identical); each
plugin's `test.py` runs it against its own splitter, so both give the same answers on the same plans: folders only,
folders and files mixed, a real clash, a dependency with no shared file, the model pass off, the model pass wrong, the
list cut to 600, plugin names from both consoles, and the work-out of queued builds.

- `python3 apps/console-web/plugins/pipeline-v1/test.py`: all ok
- `python3 apps/devconsole/plugins/pipeline/test.py`: 98 passed, 0 failed
- new Build Studio: contract 455, store 126, build-studio 102, driver 48, screen 265; pipeline plugin 122: all passed

## Not clean

- **Rule 24's check (`rule-new-console-only`) fails on this change, by design.** It fails any change under
  `apps/console-web/`, with no exception, and this step was told to change `apps/console-web/plugins/pipeline-v1/`
  because Pipeline v1 still runs the builds. Nothing else in the old console was touched. Brett decides: land it with
  that one check red, or drop the Pipeline v1 half.
- `apps/console-web/plugins/token-control/test.mjs` fails 2 tests; it fails the same way on the starting commit
  (0475536), so it is not from this change.
- A step whose folders were worked out into real files is no longer fenced to those folders: its files are the
  splitter's (`filesFrom: splitter`), so changes beyond them are reported, not refused, as for any step the splitter
  filled. Keeping the folder as a hard fence needs a place on the step to keep it (Build Studio's step shape), which
  in the old console is outside this step's files.
