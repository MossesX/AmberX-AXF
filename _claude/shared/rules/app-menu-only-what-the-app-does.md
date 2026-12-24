# Standing rule from Brett (Dec 6 2026): an application menu holds only what the app really does

Brett's words (voice, looking at the Text thread viewer's menu): "What is up with this application menu? Why are there all kinds of shit that I don't need?" And: "We need to make a rule on every build that builds the application menu to only do actual stuff that the app needs. Not garbage."

Applies to every build, fix and session that makes or changes an app's application menu or navigation menu, in every app.

1. Every menu item opens a screen or runs an action that this app really has and that works today. No stock framework entries, no samples, no placeholders, no "coming soon", no item that leads nowhere.
2. Start from an empty menu and add what the app does. Do not start from the framework's stock menu and leave it in.
3. If an item is not needed to use this app, it is not in the menu. Settings and Sign out are the only standing items, and only when the app has them.
4. Before a build that touches a menu is done: open every item on the built app and check that it works. List the items in the build's report. Menu shots go to UI Review.
5. A reviewer or fixer who finds a filler item removes it and says so.

Status on Dec 6 2026: a written rule, and it is in the Text thread viewer fixer's orders (its menu is cut to Threads, Upload and imports, Search, Shares, Settings, Sign out). Not enforced by a check yet: it also belongs in the "Rules every build reads" plan and in the build rules every brief carries, with a check that fails a build whose menu has an item with no working target.
