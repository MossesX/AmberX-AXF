# It has to work: Brett's build quality rules (Nov 9 2026)

Every Claude session, headless build, agent and reviewer reads these and applies them. "Done" means it works for Brett on his screen, not that code exists.

## One source of truth
- Every piece of data lives in exactly one place. Others read it live; never copy it into a second store or setting. If you find a duplicate (e.g. orchestrator accounts vs Claude accounts, two concurrency limits), merge it and point everything at the one source.
- One setting per concept. Never two knobs that both limit the same thing.
- Upgrade what exists before building new. Search the codebase and the Shipped features ledger first; extend, don't duplicate.

## Wired end to end
- A feature isn't done until it's connected: UI -> API -> the service that does the work -> visible result, in every app it belongs to (console, AmberX, Molly, axHub web).
- Every UI has full API control (open, read state, every action, every setting), so voice and other sessions can drive it.
- Builds go through the orchestrator only.
- Plugins by default; only what a plugin can't or shouldn't do goes in the app core.

## No silent failures
- Never swallow an error into an empty state (e.g. catch -> [] that shows 'no accounts'). Show the real reason in the UI and the Activity Monitor, and log it.
- Every failure states why and what to do, in plain English.
- Check the paths, mounts, env and permissions a feature needs inside the container it actually runs in.

## Prove it works
- Before marking a step done: run the tests, then exercise the real flow in the deployed console (click it / call its API) and confirm the visible result. Screenshots to UI Review for anything visual.
- Test the failure paths too: expired login, out of credits, missing file, network down, concurrent runs.
- After deploy, re-check the live thing. If it's broken, fix it before moving on.

## Fix it yourself
- Follow rules/fix-it-yourself.md: fix blockers, log each attempt in 'Automatic fixes', notify Brett FYI, never stop to ask.
- When the same problem happens twice, add a rule or a guard so it can't happen a third time, and note it.

## Interpreting Brett
- Brett speaks fast by voice; transcripts are rough. Read for intent, use what you know of the project, and build the complete version of what he means, polished enough to sell.
- When he corrects or changes a request, the latest wins; drop what he dropped.
