# Landed tweaks

The edit-mode tweaks that were landed (amberx-edit-landing@1, `framework/core/amberx-edit-land.ts`): one asset@1
document per thing a landing changed, as `<type>/<id>.json` (`layout`, `app-menu`, `nav-menu`, `container`), for the
apps this host ships. They are how those apps ship: the image carries them (`/app/landed`) and edit mode makes every
later edit on top of them.

Nothing here is written by hand or by a running console. A file gets here only through a landing: tweaks checked in the
selection matrix, put on a branch by the VPS's landing tick (`deploy/devconsole-land.mjs`) and merged after CI passed.
CI checks every file here (`npx -y tsx framework/core/amberx-edit-land.test.ts`): a valid asset of one of the four
types, named as its file, written exactly as a landing writes it.
