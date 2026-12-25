# Landed tweaks

The edit-mode tweaks that were landed (amberx-edit-landing@1, `framework/core/amberx-edit-land.ts`): one asset@1
document per thing a landing changed, as `<type>/<id>.json` (`layout`, `app-menu`, `nav-menu`, `container`), for the
apps this host ships. They are how those apps ship: the image carries them (`/app/landed`) and edit mode makes every
later edit on top of them.

Nothing here is written by hand or by a running console. A file gets here only through a landing: tweaks checked in the
selection matrix, put on a branch by the VPS's landing tick (`deploy/devconsole-land.mjs`) and merged after CI passed.
CI checks every file here (`npx -y tsx framework/core/amberx-edit-land.test.ts`): a valid asset of one of the four
types, named as its file, written exactly as a landing writes it.

## Proof on the real servers

Not proven yet (checked Dec 25 2026 on the VPS, read only). This folder holds no landed file, the `landings` table is
empty in both databases (`amberx`, `amberx_sandbox`), `/var/log/devconsole-land.log` is empty and `/app/landed` in the
live container holds only this file. The switch (**Send it live** / **Take it back**) cannot be flipped for real
before the build that adds it is itself approved in the sandbox and merged: the landing tick and the sandbox gate run
from the live checkout of main, and the live console and the sandbox run images built from main.

The proof, once that build is live. Every part runs on the real servers; a part run against a fake does not count.

1. In the sandbox (sandbox.amberxai.com), in edit mode: change one colour, fold one row, pick one skin.
2. Brett flips **Send it live**. Note the time. The flip is his approval, so nobody flips it for him.
3. The landing row goes `asked` > `running` > `ci` > `merged`, with `send.live`, `head` and the pull request's number; the gate's
   review row for that commit is `sentLanding` and was never shown or asked.
4. The merged pull request changes only files under this folder, one per tweak (`skin/default-<app>-skin.json` for the
   pick), and nothing else.
5. The live console (devconsole.amberxai.com) runs the merge commit, `/app/landed` holds exactly those files, and the
   screen shows that colour, that row folded and that skin, and no other difference. Note the time: switch to live.
6. The sandbox dropped its own copy of the three tweaks (`edit.settle`) and kept every change-log row.
7. Brett flips **Take it back**. The same checks in reverse: the files are gone from main and from `/app/landed`, the
   live console looks as it did before step 1. Note the time.

Write the two times and the two pull requests here when it has run.
