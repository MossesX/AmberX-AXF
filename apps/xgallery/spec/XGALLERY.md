# XGALLERY — the X Gallery contract (xgallery@1)

Status: contract, step s1 of build `x-gallery-photo-video-gallery-app-2` (Fable, Dec 5 2026). Doc only: no code, no
schema file and no fixture ships with this step. Every later step of the build (server, data tables, web screens,
console screens) builds against this document; a step that needs something different changes this document first.

X Gallery is a photo and video gallery at `xgallery.amberxai.com`, built on the AmberX framework (same layout engine,
theme engine and asset tokens as every other app). Brett logs in and posts. Everyone else is anonymous and can look,
like and comment.

Contents: [Roles](#roles) · [Visibility](#visibility-the-private-rule) · [Data model](#data-model) ·
[Frames](#frames) · [REST surface](#rest-surface) · [Errors](#errors) · [Limits](#limits) ·
[Android twin](#android-twin-deferred-gap) · [Out of scope: live room](#out-of-scope-live-room) ·
[Decisions](#decisions-taken-in-this-contract)

## Roles

| Role | Who | How it is known | May |
|---|---|---|---|
| `owner` | Brett. One account, the only poster | a valid `xg_session` cookie from `/api/auth/login` | everything: upload, edit and delete media; albums; privacy, passwords and share links; posts; like and comment; delete any comment |
| `visitor` | anyone else, anonymous. No sign-up, no account | no session; an `xg_visitor` cookie once they like or comment | read what is public; read a private album they hold a grant for; like and unlike; comment; delete their own comment |

There is no third role. A visitor never uploads, never creates an album or a post, and never sees owner-only fields.
A write a visitor may not make answers `403 forbidden`; a private thing a visitor may not see answers `404 not_found`
(its existence is not revealed).

**Visitor identity.** The first like or comment sets `xg_visitor`: a random 128-bit id, signed by the server, one
year, `HttpOnly; Secure; SameSite=Lax`. It is the "who" of a like and of a comment's `mine` flag and nothing else: no
name, no email, no IP is stored with it. Reading never sets a cookie. Clearing cookies makes a new visitor.

**Grant.** A visitor holds a grant for a private album when the request carries a live share token for that album
(`share=<token>` query parameter) and, if the album has a password, a valid unlock cookie for that share (see
[Shared albums](#shared-albums)). A grant covers the album, its items, their blobs, and likes and comments on those
items. It covers nothing else.

## Visibility: the private rule

**Private albums and their media never appear in the public feed or in any public list.** The server derives
visibility on every read; it is never stored and never trusted from a client.

| Thing | Public when |
|---|---|
| album | `private` is false |
| media | it is in no private album, **and** it is in at least one public album or attached to at least one post. Private wins: one private album holding it makes it private everywhere |
| post | every media item attached to it is public (a text-only post is public) |
| comment, like | its target is public |

What follows from the rule, and what every implementation must hold:

1. `GET /api/feed`, and `GET /api/posts`, `/api/media`, `/api/albums` as a visitor, return public things only. Counts
   in those answers (`photoCount`, `videoCount`, `total`) count public things only.
2. A direct read of a private album, private media, its blob, its likes or its comments without the owner session or
   a grant is `404 not_found`. The same for a post hidden by private media.
3. Media uploaded but not yet in an album or a post is not public. It shows in the owner's library only.
4. A post may not be created or edited to attach private media: `409 private_media`.
5. When an album turns private, or media is added to a private album, posts that use that media drop out of the feed
   at once. They are not deleted: the owner sees them with `hidden: "private_media"`, and they return when the media
   is public again. The answer to the change carries `hiddenPosts` (a count) so the screen can say what it cost.
6. A grant is the only way a visitor reads private content, and only through requests that carry the share token.
   Answers produced under a grant, and every blob of private media, are sent `Cache-Control: private, no-store` and
   `Referrer-Policy: no-referrer`. Public blobs are cacheable.
7. Likes and comments made on private media under a grant are visible only to the owner and to holders of a grant.

## Data model

All data lives in axf-data (data-store@1, `framework/spec/DATA-STORE.md`), namespace **`xgallery`**. One row is one
record; each key prefix below is one Postgres table (a RecordTable in `services/axf-data/tables.py`). Media bytes are
blobs in the axf-data blob store under the same namespace. No runtime data in JSON files (no-json-data@1); nothing is
kept on the app's own disk except in-flight upload temp files.

The X Gallery server is the only client of this namespace (token `svc:xgallery`, grant `xgallery` read / write). A
browser never talks to axf-data. Registering the namespace (`framework/schemas/data-store.json`) and the eight tables
is the data step's work; this contract fixes their names, keys and columns.

Conventions: ids are a type letter, `_`, and 12 characters of `[a-z0-9]` (`m_`, `a_`, `p_`, `c_`, `s_`), made by the
server. Times are ISO UTC with milliseconds, set by the server. Uniqueness comes from the key (a create is a put with
`If-None-Match: *`); updates are optimistic (`If-Match`).

| Table | Key in `xgallery/` | One row is |
|---|---|---|
| `xg_media` | `media/<mediaId>.json` | one photo or video |
| `xg_albums` | `albums/<albumId>.json` | one album |
| `xg_album_items` | `album-items/<albumId>/<mediaId>.json` | one media item in one album |
| `xg_posts` | `posts/<postId>.json` | one post in the feed |
| `xg_post_media` | `post-media/<postId>/<mediaId>.json` | one media item attached to one post |
| `xg_comments` | `comments/<targetKind>/<targetId>/<commentId>.json` | one comment on a media item or a post |
| `xg_likes` | `likes/<targetKind>/<targetId>/<visitorKey>.json` | one like by one visitor on one target |
| `xg_shares` | `shares/<shareId>.json` | one private link to one album |

`targetKind` is `media` or `post`. `visitorKey` is the visitor id, or the literal `owner` for Brett's own like.

### xg_media

| Column | Type | Notes |
|---|---|---|
| `id` | text, key | `m_…` |
| `kind` | `photo` \| `video` | from the sniffed content type, never from the file name |
| `status` | `processing` \| `ready` \| `failed` | `ready` once the variants exist. Visitors only ever see `ready` |
| `caption` | text | ≤ 2000 chars, plain text, may be empty |
| `fileName` | text | the uploaded name, owner-only |
| `contentType` | text | of the original |
| `size` | integer | bytes of the original |
| `sha256` | text | of the original |
| `width`, `height` | integer | pixels, after orientation is applied |
| `durationMs` | integer \| null | video only |
| `takenAt` | time \| null | from metadata or set by the owner |
| `variants` | object | `{ <variant>: { contentType, width, height, size } }` for each variant that exists |
| `createdAt`, `updatedAt` | time | |

Blobs: `xgallery/blobs/<mediaId>/<variant>`, variants `original`, `display` (longest side ≤ 2048), `thumb` (longest
side ≤ 480), and for video `poster` (a still, longest side ≤ 2048). For video `display` is the playable file.
Location metadata (GPS) is stripped from `display`, `thumb` and `poster`; `original` is kept as uploaded and is
owner-only.

### xg_albums

| Column | Type | Notes |
|---|---|---|
| `id` | text, key | `a_…` |
| `title` | text | 1 to 120 chars |
| `description` | text | ≤ 2000 chars |
| `coverMediaId` | text \| null | must be an item of the album; null = first item |
| `private` | boolean | default false |
| `passwordHash` | text \| null | scrypt hash with its salt and parameters. Never the password, never sent to any client |
| `passwordSetAt` | time \| null | changes on every new password; unlock cookies made before it are void |
| `createdAt`, `updatedAt` | time | |

### xg_album_items

| Column | Type | Notes |
|---|---|---|
| `albumId`, `mediaId` | text, key | one media item is in an album at most once, and may be in many albums |
| `kind` | `photo` \| `video` | copied from the media row so the `kind` filter is one query |
| `position` | integer | order in the album, ascending; ties by `addedAt` |
| `addedAt` | time | |

### xg_posts

| Column | Type | Notes |
|---|---|---|
| `id` | text, key | `p_…` |
| `kind` | `post` | the only value in xgallery@1. Reserved so a later contract can add kinds without a new table |
| `text` | text | ≤ 5000 chars, plain text. A post has text, media, or both |
| `publishedAt` | time | feed order, newest first. Set at creation |
| `createdAt`, `updatedAt` | time | |

### xg_post_media

| Column | Type | Notes |
|---|---|---|
| `postId`, `mediaId` | text, key | at most 20 per post |
| `position` | integer | order in the post |

### xg_comments

| Column | Type | Notes |
|---|---|---|
| `id` | text, key | `c_…` |
| `targetKind`, `targetId` | text | the media item or post |
| `author` | `owner` \| `visitor` | |
| `visitorId` | text \| null | owner-only; the source of `mine` |
| `name` | text | visitor's chosen display name, 1 to 40 chars, default `Guest`. The owner's is his profile name |
| `body` | text | 1 to 2000 chars, plain text. Clients render it as text, never as HTML |
| `createdAt` | time | comments are not edited |

### xg_likes

| Column | Type | Notes |
|---|---|---|
| `targetKind`, `targetId`, `visitorKey` | text, key | one like per visitor per target, by key |
| `createdAt` | time | |

Like and comment counts are computed from these tables. A cached count is allowed; it is never the source of truth.

### xg_shares

| Column | Type | Notes |
|---|---|---|
| `id` | text, key | `s_…` |
| `albumId` | text | |
| `nonce` | text | 128 random bits |
| `label` | text | owner's note on who the link went to, ≤ 80 chars |
| `createdAt` | time | |
| `revokedAt` | time \| null | a revoked link never works again |
| `lastUsedAt` | time \| null | updated at most once an hour |

The share **token** is `<shareId>.<mac>`, where `mac` is HMAC-SHA-256 over `shareId:nonce` with the server's share
secret, base64url, first 32 characters. The token is not stored: the database alone cannot open an album, and the
owner can still copy a link again because the server can remake it. Tokens are compared in constant time.

### Secrets

Not in the data store, not in the repo: the owner's password hash (`XGALLERY_OWNER_PASSWORD_HASH`), the cookie
signing secret (`XGALLERY_SESSION_SECRET`), the share secret (`XGALLERY_SHARE_SECRET`) and the axf-data token. They
reach the server through its environment. Album password hashes are data and live in `xg_albums`.

### Deletes

| Deleting | Also removes |
|---|---|
| media | its blobs, its `xg_album_items` and `xg_post_media` rows, its likes and comments. A post left with no text and no media is deleted too; an album cover pointing at it becomes null |
| album | its `xg_album_items` and `xg_shares` rows. The media stays in the library (and becomes public or not by the rule above) |
| post | its `xg_post_media` rows, its likes and comments. The media stays |

## Frames

Every JSON answer carries `$axf`. Fields marked *owner* are present only for the owner.

```
xg-me@1       = { $axf, role: owner | visitor, name, canPost, visitor: { id } | null }
xg-media@1    = { $axf, id, kind, status, caption, width, height, durationMs, takenAt, createdAt, updatedAt,
                  urls: { thumb, display, poster? , original? (owner) },
                  likes: { count, mine }, commentCount, public,
                  fileName, contentType, size, albumIds, postIds (owner) }
xg-album@1    = { $axf, id, title, description, cover: xg-media@1 | null, photoCount, videoCount,
                  createdAt, updatedAt, private, hasPassword, shareCount (owner) }
xg-post@1     = { $axf, id, kind, text, media: [xg-media@1…], publishedAt, createdAt, updatedAt,
                  likes: { count, mine }, commentCount, hidden: '' | 'private_media' (owner) }
xg-comment@1  = { $axf, id, targetKind, targetId, author, name, body, createdAt, mine }
xg-likes@1    = { $axf, targetKind, targetId, count, mine }
xg-share@1    = { $axf, id, albumId, label, token, url, createdAt, revokedAt, lastUsedAt }          owner only
xg-privacy@1  = { $axf, albumId, private, hasPassword, passwordSetAt, shares: [xg-share@1…], hiddenPosts }   owner only
xg-shared@1   = { $axf, state: open | locked, album: { id, title, description, cover, photoCount, videoCount } }
xg-list@1     = { $axf, items: […], next: cursor | '', total? }
xg-error@1    = { $axf, code, message, field?, retryAfterMs? }
```

- For a visitor, `private` on an album is always false and is omitted with the other owner fields; a visitor never
  receives `fileName`, `size`, `visitorId`, `passwordHash`, `nonce`, or any share.
- `urls` are paths on this origin (`/api/media/<id>/blob?variant=thumb`). Under a grant the server adds the
  `share=<token>` parameter to every URL it returns, so a client never builds them.
- `xg-shared@1` with `state: locked` carries the album `title` only (no description, cover or counts).
- `likes.mine` and `comment.mine` come from the `xg_visitor` cookie, or the session for the owner.

## REST surface

Base `https://xgallery.amberxai.com`. JSON in, JSON out, except upload (multipart in) and blobs (bytes out).

**Lists.** `?limit=` (default 30, max 100) and `?after=<cursor>`; the answer is `xg-list@1` and `next` is the cursor
for the next page, empty at the end. Cursors are opaque.

**Writes.** Every `POST`, `PUT`, `PATCH`, `DELETE` must come from this origin: the `Origin` header (or `Referer` when
`Origin` is absent) must match, else `403 bad_origin`. Cookies are `SameSite=Lax`.

**Who.** In the tables below `owner` = owner session required (`401 unauthorized` without one, for a route that only
the owner has); `any` = owner or visitor, filtered by the visibility rule; `grant` = also works for a private target
when the request carries `share=<token>` and the grant holds.

### Auth

| Route | Who | Body → answer | Notes |
|---|---|---|---|
| `POST /api/auth/login` | any | `{ password }` → `xg-me@1` | sets `xg_session` (`HttpOnly; Secure; SameSite=Lax`, 30 days, renewed on use). Wrong password `401 bad_credentials`. 5 failures in 15 minutes from one address → `429 rate_limited` |
| `POST /api/auth/logout` | any | → `xg-me@1` (visitor) | clears `xg_session`. Always 200 |
| `GET /api/auth/me` | any | → `xg-me@1` | never 401: without a session it answers the visitor |

### Media

| Route | Who | Body → answer | Notes |
|---|---|---|---|
| `GET /api/media` | any | → list of `xg-media@1` | `?kind=photo\|video\|all` (default `all`); newest first by `takenAt`, else `createdAt`. Visitor: public and `ready` only. Owner: everything, plus `?filter=unfiled` (in no album and no post) |
| `POST /api/media` | owner | multipart: `file` (one per request), optional `caption`, `takenAt`, `albumId` → `201 xg-media@1` | the type is sniffed from the bytes. May answer with `status: processing`; the client polls `GET /api/media/{id}` |
| `GET /api/media/{id}` | grant | → `xg-media@1` | |
| `PATCH /api/media/{id}` | owner | `{ caption?, takenAt? }` → `xg-media@1` | |
| `DELETE /api/media/{id}` | owner | → `204` | see Deletes |
| `GET /api/media/{id}/blob` | grant | → bytes | `?variant=thumb\|display\|poster\|original` (default `display`); `original` is owner-only. Supports `Range` (video seeking), `ETag`, `If-None-Match`. Private media: `no-store` |

### Albums

| Route | Who | Body → answer | Notes |
|---|---|---|---|
| `GET /api/albums` | any | → list of `xg-album@1` | visitor: public albums only. Owner: all, plus `?visibility=public\|private\|all` (default `all`) |
| `POST /api/albums` | owner | `{ title, description?, private? }` → `201 xg-album@1` | |
| `GET /api/albums/{id}` | grant | → `xg-album@1` | |
| `PATCH /api/albums/{id}` | owner | `{ title?, description?, coverMediaId? }` → `xg-album@1` | privacy is not changed here |
| `DELETE /api/albums/{id}` | owner | → `204` | the media stays |
| `GET /api/albums/{id}/items` | grant | → list of `xg-media@1` | **`?kind=photo\|video\|all`** (default `all`); album order. Any other value `400 invalid` |
| `POST /api/albums/{id}/items` | owner | `{ mediaIds: […] }` → `{ $axf: 'xg-album-items@1', added, already, hiddenPosts }` | ≤ 200 ids. Adding what is already there is not an error |
| `PUT /api/albums/{id}/items/order` | owner | `{ mediaIds: […] }` → `204` | the full order; must name exactly the album's items, else `409 conflict` |
| `DELETE /api/albums/{id}/items/{mediaId}` | owner | → `204` | removes it from the album only |

### Privacy and share links

| Route | Who | Body → answer | Notes |
|---|---|---|---|
| `GET /api/albums/{id}/privacy` | owner | → `xg-privacy@1` | |
| `PUT /api/albums/{id}/privacy` | owner | `{ private?, password? }` → `xg-privacy@1` | `password`: a string of 4 to 128 chars sets it, `null` removes it. A password on a public album is `409 not_private`. Turning private with no live share makes one |
| `POST /api/albums/{id}/privacy/shares` | owner | `{ label? }` → `201 xg-share@1` | album must be private, else `409 not_private`. At most 50 live shares per album |
| `DELETE /api/albums/{id}/privacy/shares/{shareId}` | owner | → `204` | revokes that link; other links keep working |

Turning an album public again keeps its shares and its password hash but neither is needed nor enforced while it is
public; they apply again if it turns private. Changing or removing the password voids every unlock cookie for the
album.

### Shared albums

The private link is `https://xgallery.amberxai.com/s/<token>` (a web route, `noindex`). It reads the album through:

| Route | Who | Body → answer | Notes |
|---|---|---|---|
| `GET /api/shared/{token}` | any | → `xg-shared@1` | `state: open` when the album has no password or the unlock cookie is valid; otherwise `locked`. Unknown, malformed or revoked token `404 not_found` |
| `POST /api/shared/{token}/unlock` | any | `{ password }` → `xg-shared@1` (`open`) | sets `xg_unlock_<shareId>`: signed, bound to the share and the album's `passwordSetAt`, 24 hours, `HttpOnly; Secure; SameSite=Lax`. Wrong password `401 bad_password`. 5 failures in 15 minutes per share and address → `429 rate_limited`. An album with no password answers `open` |

Once `open`, the client reads the album with the ordinary routes plus `share=<token>`:
`GET /api/albums/{id}/items?kind=…&share=<token>`, `GET /api/media/{id}?share=…`, the blob URLs the server returned,
and the likes and comments routes. A token for one album opens nothing in another. A locked share used on those
routes answers `401 locked`.

### Feed and posts

| Route | Who | Body → answer | Notes |
|---|---|---|---|
| `GET /api/feed` | any | → list of `xg-post@1` | the public feed: public posts, newest `publishedAt` first. The same for the owner (it is what visitors see) |
| `GET /api/posts` | any | → list of `xg-post@1` | visitor: as the feed. Owner: every post, including `hidden` ones |
| `POST /api/posts` | owner | `{ text?, mediaIds? }` → `201 xg-post@1` | text or media or both, else `400 invalid`. Media must be `ready`; private media `409 private_media` |
| `GET /api/posts/{id}` | any | → `xg-post@1` | a hidden post is `404 not_found` for a visitor |
| `PATCH /api/posts/{id}` | owner | `{ text?, mediaIds? }` → `xg-post@1` | `mediaIds` replaces the list and its order |
| `DELETE /api/posts/{id}` | owner | → `204` | the media stays |

### Likes and comments

`{t}` is `media` or `posts`. The same routes serve both.

| Route | Who | Body → answer | Notes |
|---|---|---|---|
| `GET /api/{t}/{id}/likes` | grant | → `xg-likes@1` | |
| `PUT /api/{t}/{id}/likes` | grant | → `xg-likes@1` | like. Idempotent: liking twice is one like. Sets `xg_visitor` if absent |
| `DELETE /api/{t}/{id}/likes` | grant | → `xg-likes@1` | unlike. Idempotent |
| `GET /api/{t}/{id}/comments` | grant | → list of `xg-comment@1` | oldest first |
| `POST /api/{t}/{id}/comments` | grant | `{ body, name? }` → `201 xg-comment@1` | sets `xg_visitor` if absent. The owner's `name` is ignored |
| `DELETE /api/{t}/{id}/comments/{commentId}` | owner, or the visitor who wrote it | → `204` | anyone else `403 forbidden` |

Rate limits per visitor and per address: 5 comments a minute and 30 an hour; 60 like changes a minute. Over the
limit `429 rate_limited` with `retryAfterMs`.

### Screens

Every step that adds routes also adds its screens. The web app takes its routes and look from the X Gallery mockup
(`apps/xgallery-mockup`, demo.amberxai.com): `feed`, `library`, `item/<id>`, `profile`, `login`, plus `s/<token>`
for a shared album. The mockup's `live` and `shows` screens are not part of this build. All styling comes from asset
tokens; nothing in this contract fixes a colour, size or font.

## Errors

Every failure is `xg-error@1` with the HTTP status below. `message` is plain English for a person; clients branch on
`code` only. `field` names the offending body field or query parameter when there is one.

| Code | HTTP | When |
|---|---|---|
| `invalid` | 400 | a body or parameter is missing, the wrong type, or out of range (`field` says which); `kind` not `photo`, `video` or `all` |
| `unauthorized` | 401 | an owner-only route without a session, or an expired session |
| `bad_credentials` | 401 | wrong owner password |
| `bad_password` | 401 | wrong album password |
| `locked` | 401 | a share token for a password album without a valid unlock cookie |
| `forbidden` | 403 | the caller is known and may not do this (a visitor deleting someone else's comment) |
| `bad_origin` | 403 | a write from another origin |
| `not_found` | 404 | no such thing, or a private thing the caller has no grant for, or a bad or revoked share token |
| `method_not_allowed` | 405 | |
| `conflict` | 409 | the row changed underneath the write, or the order list does not match the album |
| `private_media` | 409 | a post would attach media that is private |
| `not_private` | 409 | a password or a share link asked for on a public album |
| `not_ready` | 409 | a post would attach media still `processing` or `failed` |
| `too_large` | 413 | the upload is over the limit for its kind |
| `unsupported_media` | 415 | the bytes are not one of the accepted types, whatever the file name says |
| `limit_reached` | 422 | over a count limit (media per post, shares per album, ids per request) |
| `rate_limited` | 429 | too many tries; `retryAfterMs` and a `Retry-After` header say when |
| `storage_unavailable` | 503 | axf-data did not answer. Nothing was written; safe to retry |
| `internal` | 500 | anything else. No detail leaks |

A data-store `conflict` is retried by the server (re-read, re-apply, up to 5 times) before `409 conflict` reaches a
client.

## Limits

| What | Limit |
|---|---|
| photo upload | 50 MiB; JPEG, PNG, WebP, GIF, AVIF, HEIC / HEIF |
| video upload | 256 MiB (the axf-data blob limit); MP4, WebM, QuickTime |
| caption, description, comment body | 2000 chars |
| post text | 5000 chars |
| album title | 120 chars |
| comment name | 40 chars |
| media per post | 20 |
| ids per add-to-album request | 200 |
| live shares per album | 50 |
| album password | 4 to 128 chars |
| list page | 100 (default 30) |

## Android twin: deferred gap

X Gallery is web only in this build. There is no Android twin and no Kotlin in it: the Android port is on hold
(Brett, Oct 21 2026). When the port resumes, the twin is a native AmberX app that is a client of this same REST
surface and renders the same screens from the same assets; nothing in the contract is web-specific except cookies,
which a native client would carry in its HTTP client's cookie jar. The matching line in
`framework/spec/PORTING.md` belongs to the step of this build that owns that file; until it lands, this section is
the record of the gap.

## Out of scope: live room

Not in this build, not in xgallery@1: the live room. Brett streams; anonymous viewers chat and tip through Venmo or
PayPal; scheduled shows appear in his feed. It gets its own build and its own contract.

Nothing here implements or stubs it: no streaming, chat, tipping or schedule route, table or screen. Two things are
left open on purpose so that build does not have to break this one: `xg_posts.kind` has one value today and can gain
more (a scheduled show in the feed), and the `visitor` identity (`xg_visitor`) is already the anonymous "who" a chat
would need.

## Decisions taken in this contract

Picked without a question to Brett, each the plainer option; any of them can change by editing this document first.

- **Private wins.** Media in one private album is private everywhere, and posts using it leave the feed (hidden, not
  deleted) until it is public again.
- **Unfiled media is not public.** An upload shows to visitors only once it is in a public album or a post.
- **Private things answer 404**, not 403, to anyone without a grant.
- **Share tokens are derived, not stored**, so the owner can copy a link again and a database leak opens nothing.
  Album passwords are stored as scrypt hashes only: Brett can replace a password, not read it back.
- **The share token travels as a query parameter** on the ordinary routes rather than a second set of routes;
  answers under a grant are `no-store` with no referrer.
- **Posts publish when created.** No drafts and no scheduling in xgallery@1.
- **Comments are plain text, not edited, and not pre-moderated.** The owner can delete any; a visitor their own.
- **One owner account**, password hash in the server's environment. No visitor accounts.
