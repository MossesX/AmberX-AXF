/**
 * Model triage settings (rule 36), the pure part: the automatic / manual setting, Brett's per-step picks, the tree
 * the config screen draws (builds → steps, and the gate's rules in groups) and what a mode change does to the pins.
 *
 *   automatic  the gate decides every step's model (framework/cli/model-triage.mjs, model-triage@1). Picks are kept
 *              but not in force: no pin of this plugin is left on a step.
 *   manual     Brett's pick per step stands: each pick is written to the step as a pin (the gate's explicit override),
 *              so the gate keeps it. A step without a pick is still decided by the gate.
 *
 * Opus or Fable only: a pick is one of MODELS or `auto` (no pick). Nothing here reads or writes a file.
 */

export const SCHEMA = 'model-triage-settings@1';
export const MODES = Object.freeze(['automatic', 'manual']);
export const MODE_DEFAULT = 'automatic';
export const MODELS = Object.freeze(['opus', 'fable']);
export const MODEL_LABELS = Object.freeze({ opus: 'Opus', fable: 'Fable' });
export const AUTO = 'auto';
/** Who a pin of this plugin is recorded as (`pinBy`), so a mode change only ever takes back its own pins. */
export const PIN_BY = 'model-triage-settings';
/** Builds in these states are done: the tree leaves them out and a mode change does not touch them. */
export const CLOSED = Object.freeze(['landed', 'complete', 'archived', 'deleted', 'shipped']);
/** The gate's rules in groups (the tree's second branch). A rule not named here lands in `other`. */
export const RULE_GROUPS = Object.freeze([
  { id: 'fixes', label: 'Fixes and retries', rules: ['ci-fix', 'merge-clash', 'second-try'] },
  { id: 'shape', label: 'Shape of the work', rules: ['contracts', 'blast-radius', 'size', 'cross-cutting'] },
  { id: 'judgement', label: 'Judgement and words', rules: ['designer', 'fable-words', 'simple-work'] },
]);

const str = (v, n = 200) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
export const validId = (v) => typeof v === 'string' && ID.test(v);

/** 'Opus', 'fable', 'claude-opus-5-5' → 'opus' | 'fable' | ''. Anything else (Sonnet, Haiku, junk) is ''. */
export function modelKey(v) {
  const s = str(v, 60).toLowerCase();
  return MODELS.find((m) => s === m || s.includes(`-${m}-`) || s.endsWith(`-${m}`)) ?? '';
}

/** A pick as sent: a model or `auto` (take the pick back). Throws on anything else. */
export function normPick(v) {
  const s = str(v, 60).trim().toLowerCase();
  if (s === AUTO || s === '' || s === 'none') return AUTO;
  const k = modelKey(s);
  if (!k) throw Object.assign(new Error(`a pick is ${MODELS.join(', ')} or ${AUTO} (Opus or Fable only)`), { code: 'invalid' });
  return k;
}

export function normMode(v) {
  const s = str(v, 40).trim().toLowerCase();
  if (!MODES.includes(s)) throw Object.assign(new Error(`mode is ${MODES.join(' or ')}`), { code: 'invalid' });
  return s;
}

/** The stored settings, whatever was on disk: unknown fields dropped, bad picks dropped. */
export function normSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const picks = {};
  const src = r.picks && typeof r.picks === 'object' ? r.picks : {};
  for (const [b, steps] of Object.entries(src)) {
    if (!validId(b) || !steps || typeof steps !== 'object') continue;
    for (const [s, p] of Object.entries(steps)) {
      const k = validId(s) ? modelKey(p?.model ?? p) : '';
      if (!k) continue;
      (picks[b] ??= {})[s] = { model: k, by: str(p?.by, 80), at: str(p?.at, 40) };
    }
  }
  return { $axf: SCHEMA, mode: MODES.includes(r.mode) ? r.mode : MODE_DEFAULT, rev: Number.isInteger(r.rev) && r.rev >= 0 ? r.rev : 0, at: str(r.at, 40), by: str(r.by, 80), picks };
}

export const pickOf = (settings, build, step) => settings?.picks?.[build]?.[step]?.model ?? '';
export const pickCount = (settings) => Object.values(settings?.picks ?? {}).reduce((n, s) => n + Object.keys(s).length, 0);

/** Record or take back one pick. → the new settings (the old one is not changed). */
export function setPick(settings, build, step, pick, { by = '', at = '' } = {}) {
  if (!validId(build) || !validId(step)) throw Object.assign(new Error('build and step are ids'), { code: 'invalid' });
  const p = normPick(pick);
  const next = normSettings(settings);
  if (p === AUTO) {
    if (next.picks[build]) { delete next.picks[build][step]; if (!Object.keys(next.picks[build]).length) delete next.picks[build]; }
  } else (next.picks[build] ??= {})[step] = { model: p, by: str(by, 80), at: str(at, 40) };
  return { ...next, rev: next.rev + 1, at, by: str(by, 80) };
}

export function setMode(settings, mode, { by = '', at = '' } = {}) {
  const next = normSettings(settings);
  return { ...next, mode: normMode(mode), rev: next.rev + 1, at, by: str(by, 80) };
}

/**
 * One step as the grid shows it. `gate` = what the gate last decided (the step's triage record); `pin` = a pin on the
 * step now (whoever set it); `runs` = what the step runs on next: a pin stands, else the gate's model.
 */
export function stepRow(build, step, settings) {
  const pick = pickOf(settings, build.id, step.id);
  const pin = modelKey(step.pin);
  const gate = modelKey(step.triage?.model ?? step.model);
  const ours = !!pin && str(step.pinBy).startsWith(PIN_BY);
  return {
    build: build.id, id: step.id, title: str(step.title || firstLine(step.text), 160), status: str(step.status || (step.done ? 'done' : ''), 40),
    pick, pin, pinBy: str(step.pinBy, 80), ours, gate, rule: str(step.triage?.rule, 40), why: str(step.triage?.why, 300),
    runs: pin || gate, open: !['done', 'skipped', 'completed'].includes(str(step.status)) && !step.done && !step.skip,
  };
}
const firstLine = (t) => str(t, 400).split('\n').find((l) => l.trim() && !l.startsWith('#'))?.trim() ?? '';

/** The tree's builds branch: open builds, newest change first, each with its steps' ids. */
export function buildBranch(builds, settings) {
  return (builds ?? []).filter((b) => b && validId(b.id) && !b.deleted && !CLOSED.includes(str(b.status)))
    .map((b) => {
      const steps = Array.isArray(b.steps) ? b.steps.filter((s) => s && validId(s.id)) : [];
      const picks = Object.keys(settings?.picks?.[b.id] ?? {}).length;
      return { id: b.id, number: str(b.number, 20), title: str(b.title, 160), status: str(b.status, 40), updatedAt: str(b.updatedAt, 40), picks, stepCount: steps.length,
        steps: steps.map((s) => ({ id: s.id, title: str(s.title || firstLine(s.text), 120), model: modelKey(s.pin) || modelKey(s.triage?.model ?? s.model), pick: pickOf(settings, b.id, s.id) })) };
    })
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/** The tree's rule-groups branch, from the gate's rules in their order. */
export function ruleGroups(rules) {
  const list = Array.isArray(rules) ? rules : [];
  const known = new Set(RULE_GROUPS.flatMap((g) => g.rules));
  const pick = (ids) => list.filter((r) => ids.includes(r.id));
  const out = RULE_GROUPS.map((g) => ({ id: g.id, label: g.label, rules: pick(g.rules) }));
  const other = list.filter((r) => !known.has(r.id));
  if (other.length) out.push({ id: 'other', label: 'Other rules', rules: other });
  return out.filter((g) => g.rules.length);
}

/**
 * What the builds store must change so the steps match the mode: → [{ build, step, pin: model | 'none' }].
 * manual: every pick on an open build is pinned (unless the step already carries that pin). automatic: every pin this
 * plugin set is taken back; a pin anyone else set (Plan Studio, the CLI) is left alone.
 * `builds` are full records (with steps and their pin / pinBy).
 */
export function pinPlan(settings, builds) {
  const s = normSettings(settings);
  const ops = [];
  for (const b of builds ?? []) {
    if (!b || !validId(b.id) || b.deleted || CLOSED.includes(str(b.status))) continue;
    for (const st of b.steps ?? []) {
      if (!st || !validId(st.id)) continue;
      const pick = pickOf(s, b.id, st.id);
      const pin = modelKey(st.pin);
      const ours = !!pin && str(st.pinBy).startsWith(PIN_BY);
      if (s.mode === 'manual' && pick && pin !== pick) ops.push({ build: b.id, step: st.id, pin: pick });
      if (s.mode === 'manual' && !pick && ours) ops.push({ build: b.id, step: st.id, pin: 'none' });
      if (s.mode === 'automatic' && ours) ops.push({ build: b.id, step: st.id, pin: 'none' });
    }
  }
  return ops;
}

/** One line a person reads for the mode. */
export const modeLine = (mode, picks = 0) => (mode === 'manual'
  ? `Manual: Brett's pick stands on ${picks === 1 ? '1 step' : `${picks} steps`}; every other step is decided by the gate.`
  : `Automatic: the gate decides every step's model.${picks ? ` ${picks === 1 ? '1 pick is' : `${picks} picks are`} kept for manual mode.` : ''}`);
