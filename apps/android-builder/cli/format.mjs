// Plain-text output for people. `--json` bypasses all of this.

const pad = (text, width) => text + ' '.repeat(Math.max(0, width - text.length));

/** Left-aligned columns, sized to their content. The last column is never padded. */
export function table(headers, rows) {
  const cells = [headers, ...rows].map((row) => row.map((c) => (c === undefined || c === null ? '' : String(c))));
  const widths = headers.map((_, i) => Math.max(...cells.map((row) => row[i].length)));
  return cells
    .map((row) => row.map((c, i) => (i === row.length - 1 ? c : pad(c, widths[i]))).join('  ').trimEnd())
    .join('\n');
}

const paramSignature = (p) => {
  const label = p.enum ? p.enum.join('|') : p.type;
  return p.required ? `${p.name}=<${label}>` : `[${p.name}=<${label}>]`;
};

export function actionsTable(actions) {
  if (actions.length === 0) return 'No actions match.';
  const rows = actions.map((a) => [a.id, a.destructive ? `${a.title} (destructive)` : a.title, a.params.map(paramSignature).join(' ')]);
  return `${table(['ACTION', 'TITLE', 'PARAMS'], rows)}\n\n${actions.length} action${actions.length === 1 ? '' : 's'}. Details: axf-android actions show <actionId>`;
}

export function actionDetail(a) {
  const lines = [`${a.id}  ${a.title}`];
  if (a.description) lines.push(a.description);
  lines.push(`Category: ${a.category}   Plugin: ${a.plugin}${a.destructive ? '   Destructive: needs --yes' : ''}`);
  if (a.params.length) {
    lines.push('', 'Params');
    lines.push(table(
      ['  NAME', 'TYPE', 'REQUIRED', 'DESCRIPTION'],
      a.params.map((p) => [
        `  ${p.name}`,
        p.enum ? p.enum.join('|') : p.type,
        p.required ? 'yes' : 'no',
        `${p.description}${p.default !== undefined ? `${p.description ? ' ' : ''}(default ${JSON.stringify(p.default)})` : ''}`,
      ]),
    ));
  } else lines.push('', 'No params.');
  if (a.voice.length) lines.push('', `Voice: ${a.voice.map((v) => `"${v}"`).join(', ')}`);
  const example = a.params.filter((p) => p.required).map((p) => ` --param ${p.name}=${p.enum ? p.enum[0] : `<${p.type}>`}`).join('');
  lines.push('', `Run: axf-android run ${a.id}${example}${a.destructive ? ' --yes' : ''}`);
  return lines.join('\n');
}

const when = (iso) => (typeof iso === 'string' ? iso.replace('T', ' ').replace(/(:\d\d)(\.\d+)?Z$/, '$1') : '');

export function projectsTable({ projects, unreadable = [] }, currentId) {
  if (projects.length === 0 && unreadable.length === 0) return 'No projects yet. Make one: axf-android projects create "My App"';
  const rows = projects.map((p) => [
    `${p.id === currentId ? '*' : ' '} ${p.id}`,
    p.name ?? '',
    p.boilerplate ?? '',
    p.template ?? '',
    p.featureCount ?? '',
    p.rev ?? '',
    when(p.updatedAt),
  ]);
  const lines = [table(['  ID', 'NAME', 'BOILERPLATE', 'TEMPLATE', 'FEATURES', 'REV', 'UPDATED'], rows)];
  for (const bad of unreadable) lines.push(`! ${bad.id}: ${bad.message ?? bad.code ?? 'cannot be read'}`);
  if (currentId && projects.some((p) => p.id === currentId)) lines.push('', '* current project');
  return lines.join('\n');
}

/** One line for a `{ project, rev }` answer. */
export function projectDetail(envelope) {
  const p = envelope?.project ?? envelope ?? {};
  const bits = [p.boilerplate && `boilerplate ${p.boilerplate}`, p.template && `template ${p.template}`, Array.isArray(p.features) && `${p.features.length} feature${p.features.length === 1 ? '' : 's'}`, envelope?.rev !== undefined && `rev ${envelope.rev}`].filter(Boolean);
  return `${p.name ?? 'project'} (${p.id ?? '?'})${bits.length ? `: ${bits.join(', ')}` : ''}`;
}

/** An action result for people: text as it is, everything else as indented JSON. */
export function renderValue(value) {
  if (value === undefined || value === null) return 'Done.';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value, null, 2);
}
