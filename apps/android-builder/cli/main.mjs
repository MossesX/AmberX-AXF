// axf-android: drive the Android Builder from a terminal or a script.
//
// The CLI has no per-feature code. It reads the server's action registry and
// runs whatever is there, so a wizard step, an editor action, an AI edit or a
// roll added by any plugin is drivable the moment the server lists it.

import { readFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { BuilderError, createClient, resolveVerbAction, DEFAULT_URL } from './client.mjs';
import { buildParams, parseArgv, UsageError } from './args.mjs';
import { actionDetail, actionsTable, projectDetail, projectsTable, renderValue } from './format.mjs';

export const VERSION = '1.0.0';

export const EXIT = Object.freeze({ ok: 0, failed: 1, usage: 2, unreachable: 3 });

const HELP = `axf-android ${VERSION} - drive the Android Builder from the command line

Usage
  axf-android <command> [options]

Actions (everything the builder can do)
  actions [--category <c>] [--plugin <p>] [--search <text>]   list actions
  actions show <actionId>                                     params of one action
  run <actionId> [--param k=v ...] [--params <json>]          run an action

Projects
  projects list                                   your projects
  projects create <name> [--boilerplate <id>] [--template <id>] [--package <id>]
                         [--theme-mode full-changer|light-dark] [--feature <id> ...]
  projects open <id>                              make it the current project
  projects show [id]                              print the project document
  projects patch [id] --param k=v ...             change part of the document
  projects duplicate [id] [--name <name>]
  projects delete <id> --yes
  projects generate [id] [--param k=v ...]        generate the Android project
  projects build [id] [--param k=v ...]           build the APK
  projects current | close                        show or forget the current project

Other
  status                                          check the server
  help, version

Params
  --param k=v        text, converted to the type the action declares
  --param k:=<json>  raw JSON                     --param k=@file   value from a file
  --param a.b=v      nested value                 --params <json|@file|->  whole object
  --<name> <value>   shorthand for --param name=value on "run"

Options
  -u, --url <url>       server address   (AXF_ANDROID_URL, default ${DEFAULT_URL})
      --token <token>   API token        (AXF_ANDROID_TOKEN; prefer the variable)
  -P, --project <id>    project to work on (AXF_ANDROID_PROJECT, or "projects open")
  -j, --json            print JSON only; --compact for one line
  -y, --yes             confirm a destructive action
      --timeout <s>     seconds to wait for the server
      --action <id>     action to use for "projects generate|build"

Exit codes: 0 done, 1 the server refused or failed, 2 bad usage, 3 server unreachable
`;

// ---------------------------------------------------------------------------
// Current project, remembered per server address.

function stateFile(env, home) {
  if (env.AXF_ANDROID_HOME) return join(env.AXF_ANDROID_HOME, 'state.json');
  const base = env.XDG_CONFIG_HOME || join(home || homedir(), '.config');
  return join(base, 'axf-android', 'state.json');
}

function readState(file) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function writeState(file, state) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

// ---------------------------------------------------------------------------

/**
 * Run the CLI. Never throws and never calls process.exit; resolves the exit code.
 *
 * @param {string[]} argv arguments after the program name
 * @param {object} [io]
 * @param {{ write(text: string): void }} [io.stdout]
 * @param {{ write(text: string): void }} [io.stderr]
 * @param {Record<string, string|undefined>} [io.env]
 * @param {typeof fetch} [io.fetch]
 * @param {() => string} [io.readStdin]
 * @param {string} [io.home]
 */
export async function main(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const readStdin = io.readStdin ?? (() => readFileSync(0, 'utf8'));
  const jsonMode = argv.some((a, i) => (a === '--json' || a === '-j' || /^-[a-zA-Z]*j[a-zA-Z]*$/.test(a)) && !argv.slice(0, i).includes('--'));
  const compact = argv.includes('--compact');
  const out = (text) => stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  const toJson = (value) => JSON.stringify(value === undefined ? null : value, null, compact ? 0 : 2);

  try {
    // On `run`, option names the CLI also knows still belong to the action
    // unless they are connection or output options.
    const passthrough = parseArgv(argv).positionals[0] === 'run'
      ? ['name', 'boilerplate', 'template', 'package', 'theme-mode', 'feature', 'doc', 'rev', 'category', 'plugin', 'search', 'action']
      : [];
    const { positionals, options, extra } = parseArgv(argv, { passthrough });
    const [cmd, ...rest] = positionals;

    if (options.version || cmd === 'version') {
      out(options.json ? toJson({ version: VERSION }) : VERSION);
      return EXIT.ok;
    }
    if (options.help || !cmd || cmd === 'help') {
      out(HELP);
      return !cmd && !options.help ? EXIT.usage : EXIT.ok;
    }

    const url = options.url ?? env.AXF_ANDROID_URL ?? (env.AB_PORT ? `http://${env.AB_HOST || '127.0.0.1'}:${env.AB_PORT}` : undefined);
    const timeoutText = options.timeout ?? env.AXF_ANDROID_TIMEOUT;
    let timeoutMs;
    if (timeoutText !== undefined && timeoutText !== '') {
      const seconds = Number(timeoutText);
      if (!Number.isFinite(seconds) || seconds < 0) throw new UsageError('--timeout takes a number of seconds');
      timeoutMs = Math.round(seconds * 1000);
    }
    const isLongVerb = cmd === 'projects' && (rest[0] === 'build' || rest[0] === 'generate');
    const client = createClient({
      url,
      token: options.token ?? env.AXF_ANDROID_TOKEN,
      fetch: io.fetch,
      timeoutMs: timeoutMs ?? (isLongVerb ? 30 * 60_000 : undefined),
      userAgent: `axf-android/${VERSION}`,
    });

    const file = stateFile(env, io.home);
    const current = () => options.project ?? env.AXF_ANDROID_PROJECT ?? readState(file).current?.[client.baseUrl];
    const remember = (id) => {
      if (options['no-save']) return;
      const state = readState(file);
      state.current = { ...(state.current || {}), [client.baseUrl]: id };
      if (id === undefined) delete state.current[client.baseUrl];
      try {
        writeState(file, state);
      } catch (e) {
        stderr.write(`Note: could not remember the current project (${e.code || e.message})\n`);
      }
    };
    const needProject = (given) => {
      const id = given ?? current();
      if (!id) throw new UsageError('Which project? Give its id, pass --project <id>, or run "axf-android projects open <id>" first');
      return id;
    };
    const noExtra = () => {
      if (extra.length) throw new UsageError(`Unknown option --${extra[0][0]}. See "axf-android help"`);
    };
    const emit = (value, human) => out(options.json ? toJson(value) : human(value));
    const paramInput = (specs) => ({ pairs: options.param, json: options.params, extra, specs, readStdin });

    /** Describe an action, turning a 404 into a message that suggests close ids. */
    const describeAction = async (id) => {
      try {
        return await client.getAction(id);
      } catch (e) {
        if (!(e instanceof BuilderError) || e.code !== 'unknown_action') throw e;
        const all = await client.listActions().catch(() => []);
        const needle = id.toLowerCase();
        const head = needle.split(/[._-]/)[0];
        const near = all.filter((a) => a.id.toLowerCase().includes(needle) || a.id.toLowerCase().split(/[._-]/)[0] === head).slice(0, 6);
        throw new BuilderError('unknown_action', `There is no action "${id}".${near.length ? ` Did you mean: ${near.map((a) => a.id).join(', ')}?` : ' List them with "axf-android actions"'}`, { status: 404 });
      }
    };

    const runAction = async (action, params, projectId) => {
      if (action.destructive && !options.yes) throw new UsageError(`"${action.id}" (${action.title}) is destructive. Run it again with --yes to confirm`);
      const sent = { ...params };
      if (projectId && sent.projectId === undefined && action.params.some((p) => p.name === 'projectId')) sent.projectId = projectId;
      return client.runAction(action.id, sent, { projectId });
    };

    switch (cmd) {
      case 'status': {
        noExtra();
        const [actions, list] = await Promise.all([client.listActions(), client.projects.list()]);
        const status = { url: client.baseUrl, ok: true, actions: actions.length, projects: list.projects.length, currentProject: current() ?? null };
        emit(status, (s) => `Android Builder at ${s.url}\n  ${s.actions} actions, ${s.projects} projects\n  Current project: ${s.currentProject ?? 'none'}`);
        return EXIT.ok;
      }

      case 'actions':
      case 'action': {
        noExtra();
        const sub = rest[0];
        if (cmd === 'action' || sub === 'show' || sub === 'describe') {
          const id = cmd === 'action' ? rest[sub === 'show' ? 1 : 0] : rest[1];
          if (!id) throw new UsageError('Which action? axf-android actions show <actionId>');
          emit(await describeAction(id), actionDetail);
          return EXIT.ok;
        }
        if (sub && sub !== 'list') throw new UsageError(`Unknown "actions ${sub}". Use: actions [list], actions show <actionId>`);
        let actions = await client.listActions({ category: options.category, plugin: options.plugin });
        if (options.search) {
          const words = options.search.toLowerCase().split(/\s+/).filter(Boolean);
          actions = actions.filter((a) => {
            const hay = `${a.id} ${a.title} ${a.description} ${a.category} ${a.voice.join(' ')}`.toLowerCase();
            return words.every((w) => hay.includes(w));
          });
        }
        emit(actions, actionsTable);
        return EXIT.ok;
      }

      case 'run': {
        const id = rest[0];
        if (!id) throw new UsageError('Which action? axf-android run <actionId> [--param k=v ...]');
        if (rest.length > 1) throw new UsageError(`Unexpected "${rest[1]}". Params go in --param k=v`);
        const action = await describeAction(id);
        const params = buildParams(paramInput(action.params));
        const result = await runAction(action, params, current());
        emit(result, renderValue);
        return EXIT.ok;
      }

      case 'projects':
      case 'project': {
        const sub = rest[0] ?? 'list';
        const arg = rest[1];
        switch (sub) {
          case 'list':
          case 'ls': {
            noExtra();
            const list = await client.projects.list();
            emit(list, (l) => projectsTable(l, current()));
            return EXIT.ok;
          }
          case 'create':
          case 'new': {
            noExtra();
            const init = {};
            if (options.doc) {
              const text = options.doc === '-' ? readStdin() : options.doc.startsWith('@') ? readFileSync(options.doc.slice(1), 'utf8') : options.doc;
              try {
                init.doc = JSON.parse(text);
              } catch {
                throw new UsageError('--doc must be a JSON project document (or @file)');
              }
            }
            const name = options.name ?? (rest.length > 1 ? rest.slice(1).join(' ') : undefined);
            if (name !== undefined) init.name = name;
            if (!init.doc && !init.name) throw new UsageError('What is the app called? axf-android projects create "My App" [--boilerplate <id>]');
            if (options.boilerplate) init.boilerplate = options.boilerplate;
            if (options.template) init.template = options.template;
            if (options.package) init.packageName = options.package;
            if (options['theme-mode']) init.themeMode = options['theme-mode'];
            if (options.feature) {
              // `--feature gps-tracker` or `--feature gps-tracker:={"interval":30}`
              init.features = options.feature.map((text) => {
                const cut = text.indexOf(':=');
                if (cut === -1) return { id: text };
                try {
                  return { id: text.slice(0, cut), config: JSON.parse(text.slice(cut + 2)) };
                } catch {
                  throw new UsageError(`--feature ${text.slice(0, cut)}: the config after := must be JSON`);
                }
              });
            }
            const created = await client.projects.create(init);
            const id = created?.project?.id;
            if (id) remember(id);
            emit(created, (c) => `Created ${projectDetail(c)}${id && !options['no-save'] ? '\nIt is now the current project.' : ''}`);
            return EXIT.ok;
          }
          case 'open': {
            noExtra();
            if (!arg) throw new UsageError('Which project? axf-android projects open <id>');
            const opened = await client.projects.get(arg);
            remember(opened?.project?.id ?? arg);
            emit(opened, (o) => `Opened ${projectDetail(o)}`);
            return EXIT.ok;
          }
          case 'show':
          case 'get': {
            noExtra();
            const got = await client.projects.get(needProject(arg));
            emit(got, (g) => `${projectDetail(g)}\n\n${JSON.stringify(g?.project ?? g, null, 2)}`);
            return EXIT.ok;
          }
          case 'current': {
            noExtra();
            const id = current() ?? null;
            emit({ currentProject: id, url: client.baseUrl }, () => id ?? 'No current project. Pick one with "axf-android projects open <id>"');
            return EXIT.ok;
          }
          case 'close': {
            noExtra();
            remember(undefined);
            emit({ currentProject: null }, () => 'No current project now.');
            return EXIT.ok;
          }
          case 'patch': {
            const id = needProject(arg);
            const patch = buildParams({ pairs: options.param, json: options.params, extra, readStdin });
            if (options.name !== undefined) patch.name = options.name;
            if (Object.keys(patch).length === 0) throw new UsageError('Nothing to change. Example: axf-android projects patch --param name="New name"');
            let rev;
            if (options.rev !== undefined) {
              rev = Number(options.rev);
              if (!Number.isInteger(rev) || rev < 1) throw new UsageError('--rev takes a revision number');
            }
            const saved = await client.projects.patch(id, patch, { rev });
            emit(saved, (s) => `Saved ${projectDetail(s)}`);
            return EXIT.ok;
          }
          case 'duplicate':
          case 'copy': {
            noExtra();
            const copy = await client.projects.duplicate(needProject(arg), options.name ? { name: options.name } : {});
            emit(copy, (c) => `Copied to ${projectDetail(c)}`);
            return EXIT.ok;
          }
          case 'delete':
          case 'rm': {
            noExtra();
            if (!arg) throw new UsageError('Which project? axf-android projects delete <id> --yes');
            if (!options.yes) throw new UsageError(`Deleting project "${arg}" cannot be undone. Run it again with --yes to confirm`);
            const gone = await client.projects.remove(arg);
            if (readState(file).current?.[client.baseUrl] === arg) remember(undefined);
            emit(gone ?? { id: arg, deleted: true }, () => `Deleted project ${arg}`);
            return EXIT.ok;
          }
          case 'generate':
          case 'build': {
            const id = needProject(arg);
            const action = resolveVerbAction(await client.listActions(), sub, { override: options.action });
            const params = buildParams(paramInput(action.params));
            const result = await runAction(action, params, id);
            emit(result, (r) => `${action.title} (${action.id}) for project ${id}\n${renderValue(r)}`);
            return EXIT.ok;
          }
          default:
            throw new UsageError(`Unknown "projects ${sub}". Use: list, create, open, show, patch, duplicate, delete, generate, build, current, close`);
        }
      }

      default:
        throw new UsageError(`Unknown command "${cmd}". See "axf-android help"`);
    }
  } catch (e) {
    const usage = e instanceof UsageError;
    const known = usage || e instanceof BuilderError;
    const error = known
      ? { code: e.code, message: e.message, ...(e.status ? { status: e.status } : {}), ...(e.details || {}) }
      : { code: 'internal_error', message: String(e?.message || e) };
    if (jsonMode) stderr.write(`${JSON.stringify({ error }, null, compact ? 0 : 2)}\n`);
    else {
      stderr.write(`axf-android: ${error.message}\n`);
      if (Array.isArray(error.errors)) for (const item of error.errors.slice(0, 20)) stderr.write(`  ${item?.path ? `${item.path}: ` : ''}${item?.message ?? JSON.stringify(item)}\n`);
    }
    if (usage || (e instanceof BuilderError && (e.code === 'invalid_url' || e.code === 'invalid_token'))) return EXIT.usage;
    if (e instanceof BuilderError && (e.code === 'unreachable' || e.code === 'timeout')) return EXIT.unreachable;
    return EXIT.failed;
  }
}
