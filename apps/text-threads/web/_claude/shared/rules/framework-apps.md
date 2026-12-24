# Everything built on the framework conforms (Brett, Dec 3 2026)

Brett's words: "It's a framework. How do I make a rule so everything built on the framework will always only use tokens? Every single app, I don't want to have to tell you. If I say build an app in the framework, everything's going to be token driven. Everything's going to use the layout engine. Everything's going to use the theme engine. Everything's gonna conform to the plugin."

This applies to every app, plugin, library and screen built on AmberX AXF, without Brett saying it. Every plan and every build for one carries these as requirements, and the build is not done until they hold:

1. Tokens only. Every colour, font, size, spacing, radius, shadow and logo comes from framework tokens, skins and asset slots. No hard-coded theme values anywhere in the app, not only in grids and tabs. New tokens go in the token registry.
2. Shared engines only. It uses the framework's own engines (layout, theme / skins, tokens, brand / assets, navigation and the rest under framework/core/engines). No private copy, fork or app-only replacement. If an engine lacks something, extend the engine in the framework so every app gets it.
3. Plugin system. It conforms to the plugin system (manifest, tokens block, commands and reads, settings), so it works with every other plugin and app.
4. Themable. It follows the axHub look and works in light and dark.
5. It includes its API and its console screens.

When filing a plan or build for anything on the framework, write these in as steps. Do not ask Brett whether they apply.

Status on Dec 3 2026: this is a written rule, not yet a server gate. On main, token names are enforced for every app (check-token-registry), but hard-coded colours are only blocked inside grid and tab rules, and no check was found that enforces shared engines per app. The gate is the parked Plan Studio plan "Tokens only everywhere" (id tokens-only-everywhere-scan-every-app).
