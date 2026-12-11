# Shipped manifests (read-only archive)

Shipped features and the feature tracker are removed (rule 30, Tighten Up Watchdog review, Dec 2026). A feature is now
one row of the features table:

```bash
node framework/cli/features.mjs list [--status s] [--build b] [--search text]
node framework/cli/features.mjs get <id>
node framework/cli/features.mjs summary
```

The `*.json` files here are the shipped-manifest@1 records written before the removal. Nothing writes a new one: the
orchestrator's tick and the Gate's `shipped-features` fixer no longer do. They stay as the source of the one-time
import (`node framework/cli/features.mjs import --apply`, then `import --verify`), which holds every manifest verbatim
on its feature row. Delete them only after that import has been applied and verified on the hub.
