/**
 * Build Studio's contract (build-studio-contract@1): the one status field and who may move it, the brake's defaults
 * and ranges, the switch for RunPod slots or VPS slots, the lanes, the step brief's "Done means" lines, the types and apps a plan can name, and the word lists
 * the splitter picks a model from.
 *
 * Brought over from the old console's Build Studio (`contract.json`, and the `work` word lists of the framework's
 * model-policy@1) as a copy of its own: this plugin reads nothing outside its folder. A contract, not data: nothing
 * here is ever written.
 */

export const CONTRACT = Object.freeze({
  $axf: 'build-studio-contract@1',
  statuses: [
    { id: 'planned', label: 'Planned', stage: 'plan', by: 'studio', notStarted: true, help: 'A plan in Build Studio. Every new plan starts here.' },
    { id: 'pending', label: 'Pending', stage: 'plan', by: 'studio', notStarted: true, help: 'Ready, waiting for you to queue it.' },
    { id: 'queued', label: 'Queued', stage: 'queue', by: 'studio', notStarted: true, help: "In the pipeline's queue; emergency sends sit at the front." },
    { id: 'splitting', label: 'Splitting', stage: 'pipeline', by: 'pipeline', help: 'The pipeline is splitting the steps into parallel groups by the files they touch.' },
    { id: 'building', label: 'Building', stage: 'pipeline', by: 'pipeline', help: 'Steps are being built.' },
    { id: 'testing', label: 'Testing', stage: 'pipeline', by: 'pipeline', help: "CI runs on the build's PR." },
    { id: 'built', label: 'Built', stage: 'pipeline', by: 'pipeline', help: 'Every step done, CI green; waiting for the merge.' },
    { id: 'fix-pr', label: 'Fix PR', stage: 'pipeline', by: 'pipeline', help: 'CI went red: a fix goes out as its own PR and only what it touches is retested.' },
    { id: 'landing', label: 'Landing', stage: 'pipeline', by: 'pipeline', help: 'Being merged (stacked PRs land in order).' },
    { id: 'landed', label: 'Landed', stage: 'done', by: 'pipeline', help: 'Merged to main.' },
    { id: 'failed', label: 'Failed', stage: 'done', by: 'pipeline', help: 'The pipeline gave up; re-plan it to try again.' },
  ],
  /** the moves a person may make (a tap, voice, REST, MCP) */
  studio: { planned: ['pending', 'queued'], pending: ['queued', 'planned'], queued: ['pending', 'planned'], failed: ['planned'] } as Record<string, string[]>,
  /** the moves only the pipeline's reports may make */
  pipeline: {
    queued: ['splitting', 'building', 'failed'],
    splitting: ['building', 'failed'],
    building: ['testing', 'built', 'fix-pr', 'failed'],
    testing: ['built', 'fix-pr', 'building', 'failed'],
    'fix-pr': ['testing', 'building', 'built', 'failed'],
    built: ['landing', 'fix-pr', 'failed'],
    landing: ['landed', 'fix-pr', 'built', 'failed'],
  } as Record<string, string[]>,
  pipelineControl: {
    cap: { default: 2, min: 1, max: 5 },
    fixCap: 3,
    /**
     * The step slots as a number set by hand: what holds until the slot limit has been worked out from the power
     * (`slotLimit` below). Its `max` is the fixed top, and that top holds on the VPS only.
     */
    stepSlots: { default: 6, min: 1, max: 12 },
    /**
     * The slot limit (build-studio-slot-limit@1): how many steps run at once, worked out from the power there is
     * (the pods or the VPS, the spending limit, the Claude accounts' usage limits, what steps really use). Automatic
     * is how it starts out; a number of his own can take its place, and he can go back to automatic. On RunPod there
     * is no fixed top: the power says how many, and more than 12 is a valid answer. On the VPS the fixed top stays
     * and room is always kept for the live apps. A lower limit never ends a running step: new ones wait.
     */
    slotLimit: {
      schema: 'build-studio-slot-limit@1',
      /** how it starts out */
      default: 'automatic',
      modes: [
        { id: 'automatic', label: 'Automatic', help: 'The slot limit is worked out from the power there is, and again whenever a pod is added, changed, stopped or lost.' },
        { id: 'own', label: 'My own number', help: 'Your number takes the place of the worked-out one. When it is more than the power can carry, it says so and what would be needed.' },
      ],
      /** his own number: a whole number from `min`; the top is the side's (`top`) */
      own: { min: 1 },
      /** the fixed top of each side; null = none, the power says how many */
      top: { vps: 12, runpod: null } as Record<string, number | null>,
      /** what can run out first, as it is said */
      runsOut: [
        { id: 'cpu', said: 'CPU' },
        { id: 'memory', said: 'memory' },
        { id: 'spending', said: 'the spending limit' },
        { id: 'accounts', said: "the Claude accounts' usage limits" },
      ],
      /** what makes it work the limit out again */
      again: ['pod_added', 'pod_changed', 'pod_stopped', 'pod_lost', 'switch', 'setting', 'spending', 'accounts', 'usage'],
      /** a worked-out limit older than this is worked out again before it is used (ms) */
      freshMs: 30_000,
    },
    stepCap: { default: 30, min: 5, max: 240, choices: [10, 15, 20, 30, 45, 60, 90, 120, 180, 240] },
    queueLimit: { default: 20, min: 1, max: 100, choices: [1, 2, 3, 5, 8, 10, 15, 20, 30, 50, 100] },
    loopCheck: {
      repeats: { label: 'Same thing in a row', default: 5, min: 2, max: 50, choices: [3, 4, 5, 6, 8, 10, 15, 20] },
      errors: { label: 'Same error', default: 3, min: 2, max: 20, choices: [2, 3, 4, 5, 6, 8, 10] },
      stallMinutes: { label: 'No progress for (minutes)', default: 60, min: 10, max: 480, choices: [15, 20, 30, 45, 60, 90, 120, 180, 240] },
    } as Record<string, { label: string; default: number; min: number; max: number; choices: number[] }>,
    /** the statuses that start a build (refused while paused or full) */
    starts: ['splitting', 'building'],
    /** extra live slots past builds at once that only emergency sends may take */
    emergency: { slots: 1 },
    /** where a build asked to stop goes back to, and when it is past pulling back */
    stop: { to: ['planned', 'pending'], never: ['landing'] },
  },
  /**
   * The switch (build-studio-slots-switch@1): the step slots are on the VPS or on RunPod build pods. One setting, the
   * same one everywhere (the screens, voice, REST, the pipeline). Changing it never ends a running step.
   */
  slotsSwitch: {
    sides: [
      { id: 'vps', label: 'VPS slots', said: 'VPS', help: 'Steps run on the VPS, as they always did. Nothing extra is paid.' },
      { id: 'runpod', label: 'RunPod slots', said: 'RunPod', help: 'Steps run on RunPod build pods, paid by the hour while building. Turning this on is the yes for those pods to start, within the most-per-day limit.' },
    ],
    /** how it starts out */
    default: 'vps',
    /** go over to the VPS when RunPod has no key, no credit or is not answering; off = the steps wait */
    fallbackToVps: { default: false, label: 'Use the VPS when RunPod is down', help: 'Off: with RunPod down the steps wait and say why. On: they run on the VPS until RunPod is back.' },
    /** USD a day for build pods; 0 = not set, and RunPod slots wait until it is */
    mostPerDay: { default: 0, min: 0, max: 1000, label: 'Most per day', help: 'The most RunPod build pods may cost in one day (UTC). When it is reached new steps wait and the phone gets one notice.' },
    /** what "RunPod is down" means: the pool's answers the fallback is for */
    down: ['no_key', 'wrong_key', 'no_credit', 'not_answering'],
    /** the last changes kept (who, when, from what to what) */
    logMax: 50,
  },
  lanes: {
    list: [
      { id: 'live', label: 'Live queue', help: "The pipeline's live line: plans sent to queued. Builds at once is its setting." },
      { id: 'test', label: 'Test lane', help: 'Real builds through the real pipeline, apart from the live queue: its own queue, pause and slot. Test builds never land on main; every run is in the test log.' },
    ],
    test: { cap: 1, fixCap: 3, ends: ['built', 'landed', 'failed'], land: { ends: ['landed', 'failed'] } },
    testLog: { states: ['running', 'built', 'failed', 'landed', 'recalled'], eventKinds: ['sent', 'status', 'step', 'pr', 'ci', 'fix', 'merged', 'note', 'recalled', 'models'] },
  },
  stepStatuses: ['todo', 'running', 'done', 'failed', 'skipped'],
  /**
   * Sub-steps: a step of a plan may hold some, in the step's field `subSteps` (there only when the step has one).
   * One level only: a sub-step is exactly `fields` and never holds sub-steps of its own. They are numbered from their
   * step (step 3's are 3.1, 3.2) and go wherever their step goes (move, copy, archive, remove, undo).
   */
  subSteps: {
    field: 'subSteps',
    levels: 1,
    max: 50,
    fields: ['id', 'title', 'text', 'createdAt', 'updatedAt'],
    /** what an edit may change */
    edit: ['title', 'text'],
    /** `<step's number>.<its place under the step>`, both counted from 1 */
    numbering: '<step>.<n>',
    /** what can be done with one; a removed one comes back with undo (an undo entry of kind `undoKind`) */
    actions: ['add', 'edit', 'move-up', 'move-down', 'move-to-step', 'remove', 'undo-remove'],
    undoKind: 'sub-step',
    /**
     * What a pipeline is sent: every step's `text` already holds its sub-steps (after the step's own text: `head`,
     * then each one as `<number> <title>` and its full text), and so does its brief; `subSteps` goes along as the
     * same list, in parts. A reader of `text` adds nothing from `subSteps`. A step with none is sent as before.
     */
    brief: { in: ['text', 'brief'], head: 'Sub-steps (each one is part of this step; do every one, drop none):' },
  },
  stepBrief: {
    doneMeans: [
      'Only the files this step lists changed (or, if it lists none, only what the step text needs).',
      'Only the tests of the files this step touched pass: run `node framework/cli/ci-scope.mjs tests --step --run <the files this step touched>` and nothing more, in the foreground, once (each test has a time limit), and nothing that passed before fails now. Never the whole set, never what CI runs, never against a second copy of main: the whole set runs once, on the PR, when every step is in.',
      "Every rule above is kept; anything a rule's check enforces still passes (`node framework/cli/framework-rules.mjs check` runs the framework rules' checks for this change and names any rule it breaks).",
      'The result says in one or two lines what changed and how it was tested.',
    ],
  },
  priorities: ['', 'P0', 'P1', 'P2', 'P3'],
  types: {
    list: [
      { id: 'new-app', label: 'New app', help: 'A whole new app.', match: ['new app', 'new android app', 'new web app', 'new phone app', 'brand new app', 'app from scratch'] },
      { id: 'fix', label: 'Fix', help: 'Something that is broken or wrong.', match: ['fix', 'fixes', 'fixed', 'fixing', 'hotfix', 'bug', 'bugs', 'broken', 'breaks', 'repair', 'regression', 'crash', 'crashes', 'failing', 'not working', "doesn't work", 'does not work'] },
      { id: 'feature', label: 'Feature', help: 'Something new in an app that exists.', match: ['add', 'adds', 'new', 'build', 'create', 'implement', 'support', 'feature', 'introduce', 'allow', 'enable'] },
    ],
  },
  apps: {
    /** apps a file path or a title can name; the longest matching path wins */
    known: [
      { id: 'framework', label: 'Framework', paths: ['framework/'], names: ['framework', 'axf framework'] },
      { id: 'devconsole', label: 'Dev Console', paths: ['apps/devconsole/'], names: ['dev console', 'new console', 'devconsole'] },
      { id: 'console', label: 'Old console', paths: ['apps/console-web/', 'apps/console/', 'apps/console-droid/'], names: ['old console', 'old dev console'] },
      { id: 'axf-data', label: 'axf-data', paths: ['services/axf-data/'], names: ['axf-data', 'axf data'] },
      { id: 'deploy', label: 'Deploy', paths: ['deploy/', '.github/'], names: [] as string[] },
    ],
    /** a file under one of these is the app named by the next folder (a plugin, a service, an app) */
    folders: ['apps/devconsole/plugins/', 'apps/console-web/plugins/', 'services/', 'apps/'],
    /** what the app list starts with, put in once */
    seed: [
      { id: 'framework', name: 'Framework', description: 'The AmberX AXF framework itself: engines, contracts, assets, the CLI and the build engine (framework/).' },
      { id: 'devconsole', name: 'Dev Console', description: 'The AmberX Dev Console: the shell, its host and its plugins (apps/devconsole).' },
      { id: 'media-drop', name: 'Media Drop', description: 'The Media Drop app.' },
    ],
  },
  /** the picks a person can make: "" = no pick (the splitter decides) */
  models: ['', 'fable', 'opus'],
  modelAssignment: {
    auto: ['', 'auto', 'any', 'none'],
    /** a step that is running or has run keeps the model it ran on */
    locked: ['running', 'done', 'skipped'],
    /** nothing left to run: no assignment */
    closed: ['landing', 'landed'],
  },
  archiveKinds: ['plan', 'step', 'build-record'],
});

/**
 * The splitter's word lists (model-policy@1 → work, Nov 21 2026): a Fable word in a step's title or text → Fable, else
 * an Opus word → Opus, else unsure → Fable. Never Sonnet or Haiku.
 */
export const MODEL_POLICY = Object.freeze({
  fable: 'fable',
  opus: 'opus',
  unsure: 'fable',
  labels: { fable: 'Fable 5.2', opus: 'Opus 5.5' } as Record<string, string>,
  fableWords: [
    'audit(?:s|ed|ing)?', 'debug(?:s|ged|ging)?', 'bugs?', 'root[- ]caus(?:e|es|ed|ing)', 'diagnos(?:e|es|ed|is|ing)', 'investigat(?:e|es|ed|ing|ion)',
    'regress(?:ion|ions|es|ed)?', 'flak(?:e|es|y|iness)', 'crash(?:es|ed|ing)?', 'fail(?:s|ed|ing|ure|ures)', 'broken', 'breaks?', 'incidents?',
    'race(?: condition)?s?', 'deadlocks?', 'hang(?:s|ing)?', 'stuck', 'post[- ]?mortems?', 'merg(?:e|es|ed|ing)', 'conflicts?', 'rebas(?:e|es|ed|ing)',
    'cherry[- ]pick(?:s|ed|ing)?', 'ci', 'workflows?', 'github actions?', 'branch protection', 'security', 'secur(?:e|ing)',
    'auth(?:n|z|entication|orization|orisation)?', 'secrets?', 'credentials?', '(?:access|api|auth|github|session)[- ]tokens?', 'api[- ]keys?', 'vaults?',
    'encrypt(?:s|ed|ion|ing)?', 'permissions?', 'vulnerab(?:le|ility|ilities)', 'injection', 'xss', 'csrf', 'android', 'kotlin', 'gradle', 'apks?', 'compose',
    'architect(?:ure|ures|ural)?', 'redesign(?:s|ed|ing)?', 'refactor(?:s|ed|ing)?', 'rewrit(?:e|es|ing|ten)', 'judg(?:e)?ment', 'decid(?:e|es|ed|ing)',
    'decisions?', 'trade[- ]?offs?', 'concurren(?:t|cy)', 'data[- ]loss', 'rollbacks?', 'schemas?', 'asset[- ]types?', 'data[- ]models?', 'contracts?',
    'kernels?', 'engines?', 'fixtures?', 'migrations?', 'conformance', 'porting', 'cross-(?:app|port)', 'registr(?:y|ies)', 'validators?', 'protocols?',
    'spec(?:ification)?s?', 'model[- ]polic(?:y|ies)',
  ],
  opusWords: [
    'renam(?:e|es|ed|ing)', 'cop(?:y|ies)(?:[- ]edit(?:s|ed|ing)?)?', 'wording', 'reword(?:s|ed|ing)?', 'typos?', 'labels?', 'captions?', 'tooltips?',
    'placeholder(?: text)?', 'mov(?:e|es|ed|ing) (?:the |a |these |those )?(?:files?|folders?|director(?:y|ies))', 'file moves?', 'styl(?:e|es|ing)', 'css',
    'padding', 'margins?', 'spacing', 'colou?rs?', 'fonts?', 'icons?', 'border[- ]radius', 'docs?', 'documentation', 'readme', 'changelog', 'comments?',
    'jsdoc', 'boilerplate', 'scaffold(?:s|ing)?', 'stubs?', 'tidy(?:ing)?', 'format(?:ting)?', 'lint(?:ing)?', 'whitespace',
  ],
});
