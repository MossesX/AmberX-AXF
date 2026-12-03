# Feature catalog: Accounts & basics

Six features the wizard offers under **Accounts & basics**. Each `<id>.json` is one catalog entry; its Kotlin/Compose
sources live in `gen/templates/features/basics/<id>/`. Entry fields and placeholders follow the shared catalog format
(see `../location/README.md`).

| id | What it adds | Framework library | Needs |
|---|---|---|---|
| `account-login` | Sign-in / sign-up / recovery screen, guest access, `SignInGate`, Sign out, Auto-lock setting | lib-accounts | – |
| `multi-user` | Members with roles (first role = owner), active member, Switch member in the app menu | lib-accounts, lib-profile | `account-login` |
| `profile` | Profile editor: name, bio, contact, visibility, custom fields | lib-profile | – |
| `settings` | App section of the Settings screen, the shell's settings items, About with support and legal links | lib-settings | – |
| `notifications` | Main and urgent-alert channels, permission card, Notifications settings, `AppNotifier` | lib-notifications | – |
| `notepad` | Notes list and editor: pin, search, per-user storage | none yet (own store on the key-value store) | – |

## Generated code

Every feature ships one module class (`template.module.class`, relative to the app package) that the generated app
registers with the kernel after the framework library modules listed in `libraries`. `moduleArgs: ["context"]` means
the constructor takes the application `Context`. `template.composables` names what the shell places:
`screens` by route, `gate` wraps the whole app (sign-in), `slots` are cards for a screen region.

Config values become `const val`s in a `<Feature>Config` object at the top of each module file, so a generated project
can be changed by hand without re-running the wizard.

## Placeholders used here

- `{{package}}`, `{{packagePath}}`, `{{appName}}` and `{{config.<id>}}`, as in the shared format.
- `{{shell.settings}}` (settings only): the project's `shell.settings` object as JSON, written as a Kotlin string
  literal. `ShellSettings` turns its sections into lib-settings groups: `general` joins the app section, others become
  their own group. Sections with `provided: true` are registered by a feature module and skipped, so nothing shows twice.

## Shell defaults

`shell` holds what `defaultShell(boilerplate, features)` adds per feature: `screens`, `appMenu` items, `toolbarActions`,
`dataViews` and a `settings` section. A string value of the form `config.<id>` means "this feature's config value".
`when` limits an item to a config condition.

## Tests

`node apps/console-web/plugins/android-app-wizard/catalog/features/basics/basics.test.mjs` checks every entry against its
templates: placeholders resolve and every config value is used, framework modules, Gradle projects, imports and
icons exist, and templates use Axf controls and `Axf.colors/type/space/shapes` only (no literal sizes, colours,
shapes or Material controls).
