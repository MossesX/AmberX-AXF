# The AmberX shell in its own container (devconsole.amberxai.com): framework/core's shell behind a small Node host
# on :7310. Not the old console (axf-console): nothing of it is used or changed.
#
# Build context is the repo root (the shell and its engines are framework/core, its schemas framework/schemas):
#   docker build -f apps/devconsole/Dockerfile -t devconsole:latest .
# deploy/install-devconsole.sh does that and runs it behind Coolify's Traefik and axHub's sign-in wall.
#
# The image holds code, the page and the assets its look is compiled from: no data, no settings, no credentials. Everything the shell saves is a row in Postgres;
# the database address and the wall secret come from the environment at run time. It declares no volume, and the
# installer runs it with a read-only file system, so nothing can be stored in the container.

# ---- 1. build: bundle the host and the shell into one file ----
FROM node:22-bookworm-slim AS build
WORKDIR /src/apps/devconsole
COPY apps/devconsole/package.json apps/devconsole/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY framework/core /src/framework/core
COPY framework/schemas /src/framework/schemas
# The skins library (framework/libs/skins): its description file and the fonts' list, which the look's engines import.
COPY framework/libs/skins /src/framework/libs/skins
# The window and dialog library (framework/libs/windows): bundled into one module the page imports (/windows.mjs).
COPY framework/libs/windows /src/framework/libs/windows
# The polish library (framework/libs/polish): bundled into one module the page imports (/polish.mjs).
COPY framework/libs/polish /src/framework/libs/polish
COPY apps/devconsole/server ./server
# What the host's process imports from beside the page: the page error log's commands (amberx-page-errors@1).
COPY apps/devconsole/page-errors.mjs ./page-errors.mjs
# What puts the page's script and the desktop's layout together from their parts (amberx-page-parts@1): files.ts imports it.
COPY apps/devconsole/page-parts.mjs ./page-parts.mjs
# The plugin folders (amberx-plugin@1): each one's index.ts is bundled in (server/plugins.ts).
COPY apps/devconsole/plugins ./plugins
RUN npm run build
RUN npx esbuild ../../framework/libs/windows/index.ts --bundle --format=esm --platform=browser --target=es2022 --minify --outfile=dist/windows.mjs
RUN npx esbuild ../../framework/libs/polish/page.ts --bundle --format=esm --platform=browser --target=es2022 --minify --outfile=dist/polish.mjs

# ---- 2. run: the bundle and the Postgres client, nothing else ----
FROM node:22-bookworm-slim AS run
ENV NODE_ENV=production \
    PORT=7310
WORKDIR /app
COPY apps/devconsole/package.json apps/devconsole/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /src/apps/devconsole/dist/host.mjs ./host.mjs
# The page, the framework's base stylesheet and the assets amberx-look@1 compiles (server/files.ts reads them at start).
COPY apps/devconsole/index.html apps/devconsole/main.mjs apps/devconsole/page-errors.mjs apps/devconsole/desktop.css framework/ui/axf.css ./web/
# The parts of the script and of the layout (amberx-page-parts@1): main.mjs and desktop.css start them, the host joins them when it starts.
COPY apps/devconsole/desk ./web/desk
# The app manifests that ship (amberx-app@1): installed on a first start, then as the list saved in Postgres says.
COPY apps/devconsole/app.manifest.json ./apps/devconsole.json
# The plugin folders as text (manifest and code): the loader checks the contract before it runs the bundled code.
COPY apps/devconsole/plugins ./plugins
# The edit-mode tweaks that were landed (amberx-edit-landing@1): asset@1 documents, how the apps ship.
COPY apps/devconsole/assets ./landed
COPY framework/assets/skin ./assets/skin
# the fonts the skins wear (skin-fonts@1), each family with its licence beside it: served from /fonts/
COPY framework/libs/skins/fonts ./web/fonts
# the desktop's own widgets (desktop-widget@1) and the rules the page lays them out with
COPY framework/assets/desktop-widget ./assets/desktop-widget
COPY framework/core/engines/desktop-widget-rules.mjs ./web/desktop-widget-rules.mjs
# the framework's drop-down (dropdown@1): the page draws every drop-down with it
COPY framework/core/dropdown.mjs ./web/dropdown.mjs
# the framework's window and dialog library (window-frame@1), bundled, and its stylesheet: every dialog on the desktop
COPY --from=build /src/apps/devconsole/dist/windows.mjs ./web/windows.mjs
# the framework's polish library (polish@1), bundled: the controls' motion, depth, glow, loading looks and sounds
COPY --from=build /src/apps/devconsole/dist/polish.mjs ./web/polish.mjs
COPY framework/libs/windows/windows.css ./web/windows.css
COPY framework/assets/color-theme ./assets/color-theme
COPY framework/assets/style-theme ./assets/style-theme
COPY framework/assets/layout ./assets/layout
COPY framework/assets/typography ./assets/typography
COPY framework/assets/density ./assets/density
COPY framework/assets/sizing ./assets/sizing
COPY framework/assets/button ./assets/button
COPY framework/assets/container ./assets/container
COPY framework/assets/popup ./assets/popup
COPY framework/assets/dialog ./assets/dialog
COPY framework/assets/context-menu ./assets/context-menu
COPY framework/assets/tab-group ./assets/tab-group
COPY framework/assets/toolbar ./assets/toolbar
COPY framework/assets/app-menu ./assets/app-menu
COPY framework/assets/nav-menu ./assets/nav-menu
COPY framework/assets/nav-style ./assets/nav-style
COPY framework/assets/icon-pack ./assets/icon-pack

USER node
EXPOSE 7310

HEALTHCHECK --interval=30s --timeout=5s --start-period=70s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 7310) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# Behind Traefik on the Docker network only (no published port).
CMD ["node", "host.mjs"]
