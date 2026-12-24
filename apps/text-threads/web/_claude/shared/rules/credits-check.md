# Check Claude credits after every build step (Brett, Dec 3 2026)

Brett's words: "Hulu, and when it's close to running out of credits, let me know. I'll reset. I have a reset." And: "Check it after every step. Check how many credits there are after every step of the build. Do that for every build from now on."

For every build, on every account that runs build steps (the worker is hulu0241, "Hulu"):
1. After each build step finishes, check the account's usage and what is left before its limit.
2. When an account is close to running out, tell Brett on his phone through AmberX before starting the next step, so he can reset it. He has a reset.
3. Do not start a Fable split or a Fable step on an account that cannot finish it; wait and tell him.
4. Record the reading on the step (account, used, left, time).

Status on Dec 3 2026: this is a written rule, not yet a server gate. What can be read today: `vps.check claude_accounts` gives each account's dollars used today and this week and whether it is out, not how much is left. The pipeline health check says credits yes or no per account every few minutes. A remaining-credits number is not available yet. The gate is in the parked Plan Studio plan "When Fable cannot split a build, do not build it as one step" (id when-fable-cannot-split-build-do-not).
