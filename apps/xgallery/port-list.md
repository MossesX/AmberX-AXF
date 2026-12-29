# X Gallery port list: live app vs apps/xgallery

Build `p-745c87bb`, step `s-5ad04f99`, Dec 29 2026. Rules version: d28-b55a7c63 (the framework's shipped defaults).

**Sources, all reached and read only.**

- Live app: repo `MossesX/xGallery` at commit `f8eb25f` (Nov 5 2026, "Videos upload from phones again…"), read from
  the VPS checkout `/opt/xgallery`. That checkout also has two untracked files (`src/components/GalleryCard.tsx`,
  `src/pages/AccountPage.tsx`); they are not part of the commit.
- Live container: `xgallery-app` (image `xgallery-app:local`, built Nov 5 2026 from that commit, up and healthy).
  Its data volume `xgallery_xgallery_data` (mounted at `/data`) was read with a read-only SQLite connection, for
  table names, row counts and column shapes only. No values were copied.
- Framework version: `apps/xgallery` (contract `apps/xgallery/spec/XGALLERY.md`, xgallery@1), the console plugin
  in this folder, and the Dec 6 report `_claude/builds/reports/x-gallery-bring-back-steps-21-22-server.md`.

Nothing in the live app, its repo or its data was changed. Every row below was checked against the live code.

Not in scope here: Google Photos (a plugin later, plan `p-32b952b9`), and the live app's developer panel (`/dev/*`:
VPS, GitHub, terminal, shell, commander, tasks, setup wizard, new project, Android panel app, design pages).

## Two things the later steps must know first

1. **The two apps have different models.** The live app is multi-user: accounts with roles (owner, admin, user,
   temporary owner), many galleries per account, albums inside galleries, members who sign in to browse, like and
   comment. `apps/xgallery` is one owner (Brett, password only) and anonymous visitors, with albums and a feed of
   posts, and no galleries. Brett described the port as "just a gallery for his own photos and videos", which
   matches the framework model. The rows marked **Brett decides** below are live features that only make sense
   with members. They are listed so nothing is lost, and are not built unless he says so (rule 26: no widening).
2. **The console part sits in the old console.** The X Gallery console plugin (this folder,
   `apps/console-web/plugins/xgallery`) was built for the old console. Rules 13 and 24 say no build changes the old
   console any more, so its panels (Media, Albums, Feed, Comments, Overview) can be read and copied, but must not be
   continued here. Managing X Gallery from the console means a new plugin in `apps/devconsole/plugins/xgallery`.
   The step asked for this list at `apps/console-web/plugins/xgallery/port-list.md`. Rule 24's check fails on any
   new file there, so the list is at `apps/xgallery/port-list.md`, next to the app it is about.

## Screens and features

| Screen / feature | What the live app does | What apps/xgallery already has | What is missing |
|---|---|---|---|
| Galleries (top level) | Galleries hold albums. An account can have many, one marked primary, each with title, tagline, headline, splash item, cover image, its own theme and sort order (`/galleries`, `/g/:slug`, `/me/galleries`). Live data: 5 galleries, all 6 albums in gallery 1 | No galleries. Albums are the top level. The feed (`/`) is the home screen | **Brett decides** whether galleries come back. Since all live albums sit in one gallery, the migration can map that gallery onto the app itself (title and tagline become app settings) and drop the gallery level |
| Albums list | Albums of the galleries you may see (`/me/albums` to manage). Search, tag filter, sort (manual, newest, updated, title, popular), reorder, featured flag, view counter, cover | `/albums`: public albums for visitors, all for the owner, each with cover and photo and video counts. Create album | Search, tags, sort choices, featured and view counts. Drag reorder of albums |
| One album | Album page with title, description, its items in one of 6 layouts, add items, drop-anywhere upload, phone add button, download all as zip (`/api/albums/:id/download.zip`) | `/albums/:id`: items in album order, All / Photos / Videos tab row (framework TabGroup), owner: Add from library, Move earlier / Move later, Set as cover, Remove from album, Edit, Delete, Privacy | Upload straight into the album (drop anywhere, phone add button). Download as zip. Drag reorder (today only move earlier / later) |
| Layouts | 6 layouts: masonry, grid, justified, mosaic, filmstrip, carousel. A site default plus a per-album override (`albums.layout_override`), and a random layout generator | One grid (`components/MediaGrid.tsx`) with fixed tile shape | The other layouts as assets (a layout choice per album and a default), so a skin can restyle them |
| Photos timeline | `/photos`: every photo and video you may see, newest first (`/api/media/timeline`) | Owner only, inside "Add from library" (`GET /api/media`, newest first, `filter=unfiled`) | A Photos screen of its own for the whole library, with the kind filter |
| Upload | Picker or drop, many files at once. The browser reads size and makes the thumbnail and dimensions (webp thumbs). Phone videos with no file type and HEVC/.mov handled. Cap 2 GiB per file, streamed to disk | `/upload`: picker and drop area, one caption per batch, files sent one at a time with progress, cancel and retry. The server sniffs the type from the bytes and makes the thumbnail (Pillow) and video poster (ffmpeg). Cap 256 MiB per file (axf-data blob limit) | Upload from the album screen. The server's Pillow and ffmpeg are not installed on this VPS yet (Dec 6 report), so thumbnails and posters were only proven in CI. Check HEVC/.mov phone videos end to end. 256 MiB is enough for the live data (largest live video is about 127 MiB) but less than live allowed |
| Full-screen viewer | Lightbox over the album: previous / next (arrows, swipe), wraps round, preloads neighbours, zoom with drag to pan, slideshow, autoplay next video, filmstrip of the album, info and comments side panel, full screen, hide controls, download, make a private link to this item | `/m/:id`: one item on its own page. Photo shown whole, video in the browser's player, caption, date, likes and comments under it, owner edits caption or deletes. Escape goes back | Almost the whole viewer: previous / next with keys and swipe, zoom and pan, slideshow, filmstrip, full screen, download, autoplay next, item link from the viewer. It has to be a framework dialog or overlay asset, not hand drawn |
| Video playback | `<video controls playsInline>` with poster, Range requests for seeking, muted inline previews in tiles, duration stored | Browser player with poster, Range, ETag, duration shown, Videos tab | Muted preview in tiles. Autoplay next in the viewer |
| Favorites | Members favorite whole albums (`favorites` table, `/favorites` page). Likes on single items (`likes`), plus emoji reactions (`reactions`) | Likes on media and posts by anonymous visitors (`xg_likes`, one per visitor). No favorites | A Favorites screen. With one owner and no members it most likely becomes **Brett's own favorites** of items or albums. **Brett decides**: favorites per item, per album, or both. Emoji reactions: **Brett decides** |
| Comments | On items and albums, by members. Moderation: held comments wait for approval (`comments.approved`) | On media and posts, by visitors with a chosen name. Owner deletes any, a visitor their own. Console Comments panel (old console) | Comments on albums. Moderation (hold for approval) |
| Share links | Three kinds: item (`album_links.media_id`), album (`album_links`) and gallery (`gallery_links`, opens every published album). Many per album, each with a label, view count, revocable. `/s/:token` and `/s/:token/:album`. Right-click / long-press on an item, album or gallery offers the public link and a members' direct link | Album links only: `/s/:token`, token is an HMAC of share id and nonce (not stored), label, revoke, last used, at most 50 per album, `no-store` and `no-referrer`, cold load fixed Dec 6 | Item links (one photo or video). Gallery links only if galleries come back. View counts per link. Right-click / long-press "copy link" on an item and an album |
| Private albums | Visibility: draft (owner only), published (members of the gallery), public (anyone), shared (private link guarded by a PIN). A PIN wall shows a blurred snapshot of the page behind the prompt. Per-user album restriction (`album_access`) and collaborators. PIN tries limited, 15 minute lock | Public or private. A private album never shows in any public list. Optional password (4 to 128 chars) on the album, unlock lasts 24 hours, 5 tries in 15 minutes | Draft (hidden until ready). The blurred preview behind the password, if Brett wants it. PINs map onto the album password at migration only if he re-enters them: hashes cannot be carried across (different scheme). Per-user restriction and collaborators: **Brett decides** (no members) |
| Sign-in | Username and password per account, password reset by the owner, forced password change, request an account, forgot password, owner recovery codes, impersonate, temporary owner sandbox | One owner password, rate limited. The hash comes from the server's environment (`XGALLERY_OWNER_PASSWORD_HASH`), the session is a signed cookie | **Rule 21:** the sign-in has to check against axHub, with the credential on axHub, not in the app's environment. The rest (members, requests, recovery, sandbox): **Brett decides**, most likely not needed |
| Public pages | `/public` directory of public galleries, `/public/:slug`, `/public/:slug/:album`, a public home page | Visitors see the feed, public albums and public items without signing in | Nothing more if galleries are dropped |
| Feed | A feed of new items across galleries (`/api/galleries/feed`, FeedCard) | `/` feed of posts (text plus up to 20 items), newest first, endless scroll, composer for the owner, hidden marker on posts that use private media | Nothing, the framework feed is the richer one |
| Phone | Installable web app (`manifest.webmanifest`, service worker caching the shell), swipe in the viewer, long-press menus, phone add button, filmstrip scroll | Responsive screens, browser smoke passes at phone size (5 of 5 on Dec 6) | Installable web app (manifest and offline shell). Swipe and pinch in the viewer. Long-press menus. 44 px tap targets: album tabs are 25 px tall on phones (Dec 6 open item). Tap-to-confirm on public toolbars on phones (Dec 6 open item). Voice commands for every action through Phone Connect (rules 7, 16, 22) |
| Look and themes | Own theme engine: `themes` table (3 rows), light and dark, CSS variables `--c-*`, theme and layout editors | Framework skins: Ember, Studio, Cinema, each with light and dark colour themes, style, layout, density, sizing, banner, toolbar and nav assets. Brett's pick is waiting in UI Review (item `r-20261205-a6d320e0`) | Brett's skin pick, then set as default in `axf.manifest.json`. The live themes are not migrated (the skins replace them) |
| App settings | Site settings row `site`: site title, tagline, brand name, active theme, default layout, allow comments, allow likes, allow downloads, hero album | Framework settings interface (lib-settings) with the level toolbar | Rule 27: the app's own settings listed in its manifest (site title, tagline, default layout, allow comments, likes and downloads, hero album, upload cap), so the framework makes the page |
| Menus | Context menu on items, albums and galleries (copy links), app navigation | Nav and app menu assets exist (`default-xgallery-nav`, `default-xgallery-appmenu`) | Rules 6 and 9: Brett has not asked for a nav or app menu. Ask him, or remove them. Context menu with only what works on what was clicked (rule 10) |
| Console management | None (the live app manages itself in `/me` and `/admin`) | Console plugin in the old console (this folder): Overview, Media, Albums, Feed, Comments panels, relay, health check. Owner actions from the console answer 401 (Dec 6 open item 6: no service token path) | A new-console plugin (`apps/devconsole/plugins/xgallery`), see "Two things" above. The service token path for owner actions |
| Members and social | Users page, groups and policies, buddies, private messages, notifications, owner inbox (account requests, contact form), activity log, AI assistant | None | **Brett decides**, most likely not ported (one owner, anonymous visitors) |
| Go live | Live at `xgallery.amberxai.com` | Never deployed. Dec 6 list: axf-data env for the gallery not written, owner password not set, install script not run | All of the Dec 6 go-live list, then the switch-over of the domain from the live container |

## How the live app stores its data (for the migration step)

**Where.** Docker volume `xgallery_xgallery_data`, mounted at `/data` in `xgallery-app` (on the host:
`/var/lib/docker/volumes/xgallery_xgallery_data/_data`). The developer panel container `xgallery-panel` shares the
same volume.

- `/data/gallery.db`: the SQLite database (`node:sqlite`, WAL mode, with `-wal` and `-shm` files next to it, foreign
  keys on). Copy all three, or checkpoint first, or read it through a read-only connection as this step did.
- `/data/media/<album id at upload>/<ms timestamp>-<8 hex>.<ext>`: the original files (live: folders `1/` with 56
  items and `40/` with 17). Thumbnails sit next to them as `<same name>.thumb.webp`. `media.file_path` and
  `media.thumb_path` hold these paths relative to `/data/media`. Sandbox copies (temporary owner) go under a sandbox
  prefix in the same folder; there are none now.
- `/data/media/avatars/<user id>-<ms>.png`: account pictures.
- `/data/activity/<YYYY-MM>.db`: monthly activity logs (SQLite). `/data/ai-workspace`: the assistant's files. Not
  gallery data.
- About 551 MB in 148 files. Live counts on Dec 29: 73 media (68 JPEG photos, 5 MP4 videos, every one with a
  thumbnail and the videos with a duration), 6 albums (1 draft, 1 published, 4 public, none with a PIN), 5
  galleries, 2 album links (both album links, none revoked), 1 favorite, 0 comments, 0 likes, 0 reactions, 4 users.

**Gallery tables and columns** (times are integer milliseconds since 1970).

| Table | Columns | Moves to |
|---|---|---|
| `media` | `id`, `album_id` → albums (one album per item), `kind` (`image` / `video`), `title`, `description`, `mime`, `file_path`, `thumb_path`, `width`, `height`, `size`, `duration` (seconds, real), `sort_order`, `views`, `created_at` | `xg_media` (kind `image` → `photo`, `description` or `title` → `caption`, `duration` × 1000 → `durationMs`) plus an `xg_album_items` row (`position` from `sort_order`); bytes → blobs |
| `albums` | `id`, `slug`, `title`, `description`, `cover_media_id`, `visibility` (`draft` / `published` / `public` / `shared`), `tags` (JSON list), `layout_override`, `sort_order`, `featured`, `views`, `share_token`, `gallery_id`, `restricted`, `pin_hash`, `pin_salt`, `pin_set_at`, `lock_snapshot`, `created_at`, `updated_at` | `xg_albums` (`public` → not private; `draft`, `published`, `shared` → private: the safe default, Brett can open them up). PIN hashes are **not** carried (different scheme). Tags, layout, featured: only if those features are built |
| `album_links` | `id`, `album_id`, `media_id` (null = whole album), `token`, `label`, `created_by`, `created_at`, `views`, `revoked_at` | `xg_shares` gets new tokens (the framework's tokens are HMACs, so old `/s/<token>` addresses stop working unless an old-token redirect is built). **Brett decides** whether old links must keep working |
| `gallery_links` | `id`, `gallery_id`, `token`, `label`, `created_by`, `created_at`, `views`, `revoked_at` | Nothing today (0 rows) |
| `galleries` | `id`, `owner_user_id`, `slug`, `title`, `tagline`, `headline`, `splash_media_id`, `cover_path`, `theme_id`, `public_album_id`, `is_primary`, `sort_order`, `created_at`, `updated_at` | App settings (title, tagline) if galleries are dropped |
| `favorites` | `id`, `user_id`, `album_id`, `created_at` | Whatever Favorites becomes (1 row) |
| `likes` | `id`, `user_id`, `media_id`, `created_at` | `xg_likes` (0 rows) |
| `reactions` | `id`, `user_id`, `media_id`, `emoji`, `created_at` | Nothing today (0 rows) |
| `comments` | `id`, `user_id`, `media_id`, `album_id`, `body`, `approved`, `created_at` | `xg_comments` (0 rows) |
| `album_access`, `album_collaborators`, `gallery_access` | `album_id` or `gallery_id`, `user_id`, `created_at` | Nothing (members only) |
| `settings` | `key`, `value` (JSON text). Gallery keys: `site` (site title, tagline, brand name, active theme, default layout, allow comments, likes and downloads, hero album). The other keys belong to the developer panel and the assistant | App settings on axHub (rule 14). Never copy the developer keys: they hold connection settings |
| `themes` | `id`, `name`, `light`, `dark`, `font_display`, `font_body`, `radius`, `scale`, `built_in`, `created_at` | Not migrated (skins replace them) |

Members and social tables, not part of the gallery port: `users` (beyond the sign-in, below), `groups`,
`group_members`, `notifications`, `admin_messages`, `buddies`, `messages`, `ai_conversations`, `ai_messages`.
Developer panel tables, never ported: `dev_sessions`, `dev_events`, `dev_snapshots`, `dev_lists`, `dev_entries`.

**How the sign-in is stored.** Table `users`: `id`, `username`, `display_name`, `role` (`owner` / `admin` / `user` /
`temp_owner`), `password_hash` and `salt` (PBKDF2-SHA256, 120,000 rounds, 32 bytes, a salt per account), `status`,
`disabled`, `must_change_password`, `perms` and `limits` (JSON), `email`, `phone`, `bio`, `avatar_path`,
`ai_enabled`, `created_by`, `created_at`, `last_seen_at`. Sessions: table `sessions` (`token`, `user_id`,
`created_at`, `expires_at`), sent as an `HttpOnly; SameSite=Lax` cookie that lasts 30 days by default (a policy
setting), plus a second short cookie (12 hours) for returning from impersonation. Album PIN unlocks are signed
album-scoped cookies, and the PIN try counter lives only in memory. The container also gets sign-in values from its
environment (the seed owner password and a reset switch); their values are not recorded here.

Password hashes do not move: the framework uses a different scheme and rule 21 puts every credential on axHub.
Brett signs in to the ported app through axHub.
