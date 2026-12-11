// Mock data for `npm run preview`. Typed against the real messages, so a protocol change that
// these fixtures no longer match fails `npm run typecheck`.

import type { ProjectOverview } from '../../src/core/projectInfo';
import type { HarnessEvent, HarnessEventBody, RunRecord, RunStatus } from '../../src/core/types';
import type { CosRun, RunChoice, ToWebview } from '../../src/ui/chatPanel';
import type { RemindersSnapshot, ToReminders } from '../../src/ui/remindersView';
import type { AgentInfo, ToWorkspace, WorkspaceSnapshot } from '../../src/ui/workspaceView';

/** Which bundle a page loads, and so which channel it listens on. */
export type Page = 'app' | 'workspace' | 'chat' | 'reminders';

export interface Scenario {
  /** File name of the PNG (without extension). */
  name: string;
  page: Page;
  /** body[data-surface]: 'app' for a Meta-Harness tab, 'docked' for the side-bar chat, 'view' otherwise. */
  surface: 'app' | 'docked' | 'view' | 'panel';
  width: number;
  height: number;
  /** What a restored tab saved with vscode.setState. */
  saved?: unknown;
  /** Messages each pane gets in answer to its `ready`. */
  workspace?: ToWorkspace[];
  chat?: ToWebview[];
  reminders?: ToReminders[];
  /** CSS selectors clicked in order after the page draws (to show a menu or form open). */
  click?: string[];
  /** Text typed into fields after the clicks. */
  type?: { selector: string; text: string }[];
  /** body[data-theme] and body[data-size] (D32); default neutral, small. */
  theme?: 'neutral' | 'blue' | 'green' | 'night';
  size?: 'small' | 'medium' | 'large';
  /** body[data-cos-name]. */
  cosName?: string;
  /** Chat messages answered with these (e.g. `select` → the task's `init`), to follow a click. */
  replies?: Record<string, ToWebview[]>;
  /** body[data-speak]: voice mode on. */
  speak?: boolean;
}

const now = Date.now();
const iso = (offsetMs = 0) => new Date(now + offsetMs).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;

function run(runId: string, projectId: string, packetId: string, title: string, status: RunStatus, extra: Partial<RunRecord> = {}): RunRecord {
  return {
    runId,
    projectId,
    packetId,
    title,
    agent: 'claude',
    sessionId: `s-${runId}`,
    worktree: `/Users/me/code/work/api-core.wt/${packetId}`,
    branch: `mh/${packetId}`,
    baseBranch: 'main',
    status,
    source: 'user',
    priority: 40,
    gitDir: '/Users/me/code/work/api-core/.git',
    firstTurn: false,
    resumeAttempts: 0,
    createdAt: iso(-3 * HOUR),
    updatedAt: iso(-5 * MIN),
    ...extra,
  };
}

const CLAUDE_MODELS = [
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
];

const AGENTS: AgentInfo[] = [
  { kind: 'claude', label: 'Claude Code', installed: true, verified: true, version: '2.1.332 (Claude Code)', isDefault: true, defaultModel: 'opus', models: CLAUDE_MODELS },
  { kind: 'codex', label: 'Codex', installed: true, verified: true, loggedIn: false, version: 'codex-cli 0.166.0', defaultModel: '', models: [] },
  { kind: 'cursor', label: 'Cursor', installed: false, verified: false, models: [] },
  { kind: 'copilot', label: 'Copilot', installed: false, verified: false, models: [] },
];

const API_RUNS: RunRecord[] = [
  run('a', 'p1', '0007', 'Fix token refresh race', 'running', { model: 'opus' }),
  run('b', 'p1', '0006', 'Add retry to webhook sender', 'review'),
  run('c', 'p1', '0005', 'Upgrade pg driver', 'failed', { lastError: 'Tests failed: 3 of 212' }),
  run('d', 'p1', '0004', 'Rename config keys', 'done', { outcome: 'merged', worktreeRemoved: true }),
];
const BILLING_RUNS: RunRecord[] = [
  run('e', 'p2', '0012', 'Invoice PDF layout', 'pr_open', { agent: 'codex', prUrl: 'https://github.com/example/billing-web/pull/4' }),
  run('f', 'p2', '0013', 'Dark mode tokens', 'queued', { agent: 'codex' }),
];

const WORKSPACE: WorkspaceSnapshot = {
  paused: false,
  readOnly: false,
  canTakeOver: false,
  cos: { status: 'idle', dispatched: 2 },
  agents: AGENTS,
  projects: [
    { id: 'p1', name: 'api-core', repoPath: '/Users/me/code/work/api-core', defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto', issueLabel: 'agent-ready', addedAt: iso(-30 * 24 * HOUR), runs: API_RUNS, activity: { a: 'Ran npm test -- auth' } },
    { id: 'p2', name: 'billing-web', repoPath: '/Users/me/code/work/billing-web', defaultAgent: 'codex', finishMode: 'pr', permissionProfile: 'auto', issueLabel: 'agent-ready', addedAt: iso(-20 * 24 * HOUR), runs: BILLING_RUNS },
    { id: 'p3', name: 'docs-site', repoPath: '/Users/me/code/docs-site', defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto', issueLabel: 'agent-ready', addedAt: iso(-40 * 24 * HOUR), runs: [] },
  ],
  projectsFolder: { path: '/Users/me/MetaHarness/Projects', open: false },
  settings: { theme: 'neutral', size: 'small', cosName: 'Chief of Staff', cosAgent: '', cosModel: '', actOnUpdates: 'important', resolved: { cosAgent: 'claude', cosModel: 'haiku' }, speakReplies: false, voice: '' },
};

// The Chief of Staff is planning in billing-web: it rises to the top and says what is happening.
const WORKSPACE_COS_LIVE: WorkspaceSnapshot = {
  ...WORKSPACE,
  cos: { status: 'running', dispatched: 2 },
  projects: [{ ...WORKSPACE.projects[1], cosDoing: 'Wrote a brief: Dark mode tokens' }, WORKSPACE.projects[0], WORKSPACE.projects[2]],
};

const EMPTY_WORKSPACE: WorkspaceSnapshot = { ...WORKSPACE, projects: [] };

let seq = 0;
const ev = (body: HarnessEventBody): HarnessEvent => ({ ...body, ts: iso(-10 * MIN + seq * 20_000), seq: seq++ });

const EVENTS: HarnessEvent[] = [
  ev({ t: 'session', sessionId: 's-a', model: 'claude-opus-5-5', commands: ['compact', 'context', 'review', 'security-review', 'init'] }),
  ev({ t: 'text', role: 'user', text: 'The refresh token is sometimes used twice when two requests expire at once. Make refresh single-flight and add a test.' }),
  ev({ t: 'thinking', text: 'Two requests expiring together both see a stale token and both call refresh. The fix is probably to share one in-flight promise. First find every caller of refreshToken() and see whether the client retries on 401 by itself.' }),
  ev({ t: 'text', role: 'assistant', text: "I'll look at how `refreshToken()` is called from the HTTP client first." }),
  ev({ t: 'tool_call', id: 't0', name: 'Glob', input: { pattern: 'src/**/*.ts' } }),
  ev({ t: 'tool_result', id: 't0', ok: true, output: 'src/http/client.ts\nsrc/auth/session.ts\nsrc/auth/tokens.ts\nsrc/index.ts' }),
  ev({ t: 'tool_call', id: 't0b', name: 'Read', input: { file_path: 'src/auth/session.ts' } }),
  ev({ t: 'tool_result', id: 't0b', ok: true, output: 'export class AuthSession {\n  ...\n}' }),
  ev({ t: 'tool_call', id: 't1', name: 'Grep', input: { pattern: 'refreshToken\\(' } }),
  ev({ t: 'tool_result', id: 't1', ok: true, output: 'src/http/client.ts:42\nsrc/auth/session.ts:88' }),
  ev({ t: 'tool_call', id: 't2', name: 'Edit', input: { file_path: 'src/auth/session.ts' } }),
  ev({ t: 'tool_result', id: 't2', ok: true }),
  ev({
    t: 'text',
    role: 'assistant',
    text: 'Both callers race on an expired token. I wrapped the refresh in a shared promise so concurrent callers await the same request:\n```ts\nif (!this.inflight) this.inflight = this.doRefresh().finally(() => (this.inflight = undefined));\nreturn this.inflight;\n```\nNow running the tests.',
  }),
  ev({ t: 'tool_call', id: 't3', name: 'Bash', input: { command: 'npm test -- auth' } }),
  ev({ t: 'usage', inputTokens: 18234, outputTokens: 1290, costUsd: 0.0412 }),
];

// A reply that uses every Markdown element the chat renders (WP-20).
const RICH_REPLY = [
  '## Summary',
  '',
  'Refresh is now **single-flight**: concurrent callers share one request. See [session.ts](src/auth/session.ts) and the [RFC](https://datatracker.ietf.org/doc/html/rfc6749#section-6).',
  '',
  '### What changed',
  '',
  '1. `AuthSession.refresh()` keeps the in-flight promise',
  '   - cleared in `finally`, so a failure can be retried',
  '   - callers never see a *stale* token',
  '2. The HTTP client awaits it before retrying',
  '3. ~~Retry loop in `client.ts`~~ removed; it was the cause',
  '',
  '> The old loop retried on every 401, which is how two refreshes raced.',
  '',
  '| Test | Before | After |',
  '|---|---|---|',
  '| `auth.refresh.concurrent` | fails | passes |',
  '| `auth.refresh.expired` | passes | passes |',
  '',
  '- [x] Single-flight refresh',
  '- [x] Regression test',
  '- [ ] Update the changelog',
  '',
  '```bash',
  'npm test -- auth',
  '```',
  '',
  '---',
  '',
  'Ready for review.',
].join('\n');

const RICH_EVENTS: HarnessEvent[] = [
  ...EVENTS.slice(0, -1),
  ev({ t: 'tool_result', id: 't3', ok: true, output: ' PASS  test/auth.test.ts (12 tests)\n Tests: 12 passed\n Time: 1.9 s' }),
  ev({ t: 'text', role: 'assistant', text: RICH_REPLY }),
  ev({ t: 'usage', inputTokens: 24120, outputTokens: 2210, costUsd: 0.0588 }),
];

const CHOICES: RunChoice[] = [
  { runId: 'a', label: 'api-core · Fix token refresh race', status: 'running' },
  { runId: 'b', label: 'api-core · Add retry to webhook sender', status: 'review' },
  { runId: 'e', label: 'billing-web · Invoice PDF layout', status: 'pr_open' },
];
const PROJECT_CHOICES = [
  { id: 'p1', name: 'api-core' },
  { id: 'p2', name: 'billing-web' },
];

const choices: ToWebview = { type: 'choices', runs: CHOICES, projects: PROJECT_CHOICES };
const runChat: ToWebview[] = [choices, { type: 'init', run: API_RUNS[0], events: EVENTS, projectName: 'api-core', agentLabel: 'Claude Code', readOnly: false }];
const MODELS = [
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
];
const richChat: ToWebview[] = [choices, { type: 'init', run: { ...API_RUNS[0], status: 'idle' }, events: RICH_EVENTS, projectName: 'api-core', agentLabel: 'Claude Code', readOnly: false, models: MODELS }];
const approvalChat: ToWebview[] = [
  choices,
  {
    type: 'init',
    run: {
      ...API_RUNS[0],
      status: 'awaiting_approval',
      pendingApproval: { id: 'ap1', tool: 'Edit', at: iso(-1 * MIN), input: { file_path: 'src/auth/refresh.ts', old_string: 'const token = await fetchToken();', new_string: 'const token = await (inflight ??= fetchToken().finally(() => (inflight = undefined)));' } },
    },
    events: EVENTS,
    projectName: 'api-core',
    agentLabel: 'Claude Code',
    readOnly: false,
  },
];
const approvalBashChat: ToWebview[] = [
  choices,
  { type: 'init', run: { ...API_RUNS[0], status: 'awaiting_approval', pendingApproval: { id: 'ap2', tool: 'Bash', at: iso(-1 * MIN), input: { command: 'npm test -- auth', description: 'Run the auth tests' } } }, events: EVENTS, projectName: 'api-core', agentLabel: 'Claude Code', readOnly: false },
];
const finishedChat: ToWebview[] = [choices, { type: 'init', run: API_RUNS[3], events: EVENTS.slice(0, 13), projectName: 'api-core', agentLabel: 'Claude Code', readOnly: false, hasResult: true }];

const cosEv = (seq: number, body: HarnessEventBody): HarnessEvent => ({ ...body, seq, ts: iso(-20 * MIN + seq * 15_000) }) as HarnessEvent;
const COS: ToWebview = {
  type: 'cos',
  agentLabel: 'Claude Code',
  readOnly: false,
  model: '',
  models: [
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
  ],
  state: {
    day: '2026-12-08',
    agent: 'claude',
    status: 'idle',
    events: [
      cosEv(0, { t: 'text', role: 'user', text: 'Fix the token refresh race in api-core, and add dark-mode tokens to billing-web.' }),
      cosEv(1, { t: 'tool_call', id: 'c1', name: 'mcp__metaharness__get_project_status', input: { project: 'api-core' } }),
      cosEv(2, { t: 'tool_result', id: 'c1', ok: true, output: '{"project":"api-core"}' }),
      cosEv(3, { t: 'tool_call', id: 'c2', name: 'mcp__metaharness__create_packet', input: { project: 'api-core', title: 'Fix token refresh race' } }),
      cosEv(4, { t: 'tool_result', id: 'c2', ok: true, output: '{"packet_id":"api-core/0007"}' }),
      cosEv(5, { t: 'tool_call', id: 'c3', name: 'mcp__metaharness__dispatch', input: { packet_id: 'api-core/0007' } }),
      cosEv(6, { t: 'tool_result', id: 'c3', ok: true, output: '{"run_id":"a","state":"starting"}' }),
      cosEv(7, { t: 'tool_call', id: 'c4', name: 'mcp__metaharness__create_packet', input: { project: 'billing-web', title: 'Dark mode tokens' } }),
      cosEv(8, { t: 'tool_result', id: 'c4', ok: true, output: '{"packet_id":"billing-web/0013"}' }),
      cosEv(9, { t: 'tool_call', id: 'c5', name: 'mcp__metaharness__dispatch', input: { packet_id: 'billing-web/0013' } }),
      cosEv(10, { t: 'tool_result', id: 'c5', ok: true, output: '{"run_id":"f","state":"queued"}' }),
      cosEv(11, {
        t: 'text',
        role: 'assistant',
        text: 'Started two tasks:\n\n| Packet | Task | State |\n|---|---|---|\n| api-core/0007 | Fix token refresh race | working |\n| billing-web/0013 | Dark mode tokens | queued (per-project cap) |\n\napi-core has **uncommitted changes** in your checkout, so commit them before you merge 0007.',
      }),
    ],
  },
  runs: [
    { runId: 'a', packetId: '0007', title: 'Fix token refresh race', project: 'api-core', agent: 'claude', status: 'running' },
    { runId: 'f', packetId: '0013', title: 'Dark mode tokens', project: 'billing-web', agent: 'codex', status: 'queued' },
  ],
  autoModel: 'haiku',
};

// D34: the tasks moved on while the user kept talking; a question passed to one came back.
const COS_RUNS_LATER: CosRun[] = [
  { runId: 'a', packetId: '0007', title: 'Fix token refresh race', project: 'api-core', agent: 'claude', status: 'review' },
  { runId: 'f', packetId: '0013', title: 'Dark mode tokens', project: 'billing-web', agent: 'codex', status: 'running' },
  { runId: 'g', packetId: '0003', title: 'Changelog for 2.4', project: 'docs-site', agent: 'claude', status: 'awaiting_approval' },
];
const cosState = (COS as Extract<ToWebview, { type: 'cos' }>).state;
const COS_UPDATES: ToWebview = {
  ...(COS as Extract<ToWebview, { type: 'cos' }>),
  runs: COS_RUNS_LATER,
  state: {
    ...cosState,
    events: [
      ...cosState.events,
      cosEv(12, { t: 'text', role: 'user', text: 'While those run, start a changelog for 2.4 in docs-site.' }),
      cosEv(13, { t: 'tool_call', id: 'c6', name: 'mcp__metaharness__create_packet', input: { project: 'docs-site', title: 'Changelog for 2.4' } }),
      cosEv(14, { t: 'tool_result', id: 'c6', ok: true, output: '{"packet_id":"docs-site/0003"}' }),
      cosEv(15, { t: 'tool_call', id: 'c7', name: 'mcp__metaharness__dispatch', input: { packet_id: 'docs-site/0003' } }),
      cosEv(16, { t: 'tool_result', id: 'c7', ok: true, output: '{"run_id":"g","state":"starting"}' }),
      cosEv(17, { t: 'text', role: 'assistant', text: 'Started **docs-site/0003**: a changelog for 2.4 from the merged PRs since 2.3.' }),
      cosEv(18, {
        t: 'update',
        runId: 'a',
        project: 'api-core',
        packetId: '0007',
        title: 'Fix token refresh race',
        status: 'review',
        text: 'Refresh is now **single-flight**: concurrent callers share one in-flight request, cleared in `finally` so a failure can be retried.\n\n- `AuthSession.refresh()` keeps the promise\n- the HTTP client awaits it before retrying\n- removed the retry loop in `client.ts` that caused the race\n\nAdded `auth.refresh.concurrent`; all 212 tests pass. Ready for review.',
      }),
      cosEv(19, { t: 'update', runId: 'g', project: 'docs-site', packetId: '0003', title: 'Changelog for 2.4', status: 'awaiting_approval', text: 'Wants to run `gh pr list --state merged --limit 50`.' }),
      cosEv(19.2, { t: 'text', role: 'user', text: 'Task updates arrived (above). The user isn\'t asking anything; act on what you can without them.', by: 'updates' }),
      cosEv(19.4, { t: 'tool_call', id: 'c9', name: 'mcp__metaharness__add_reminder', input: { text: 'Review and merge api-core/0007', due: 'today 5pm' } }),
      cosEv(19.6, { t: 'tool_result', id: 'c9', ok: true, output: '{"id":"t9"}' }),
      cosEv(19.8, { t: 'text', role: 'assistant', text: '0007 is ready: added a reminder to review it at 5 PM. docs-site/0003 is waiting on your approval.' }),
      cosEv(20, { t: 'text', role: 'user', text: 'Did 0007 touch the public API?' }),
      cosEv(21, { t: 'tool_call', id: 'c8', name: 'mcp__metaharness__ask_task', input: { run_id: 'a', message: 'Did your change touch the public API?' } }),
      cosEv(22, { t: 'tool_result', id: 'c8', ok: true, output: '{"run_id":"a","state":"review","reply":"No. Only AuthSession internals changed."}' }),
      cosEv(23, { t: 'update', runId: 'a', project: 'api-core', packetId: '0007', title: 'Fix token refresh race', status: 'review', answer: true, text: 'No. Only `AuthSession` internals changed; its exported methods and types are the same.' }),
      cosEv(24, { t: 'text', role: 'assistant', text: "No: 0007 only changed `AuthSession`'s internals, per its agent. The exported API is unchanged." }),
    ],
  },
};
const COS_QUEUED: ToWebview = {
  ...(COS as Extract<ToWebview, { type: 'cos' }>),
  state: { ...cosState, status: 'running', events: cosState.events.slice(0, 8), queued: 1, pending: ['Also start a changelog for 2.4 in docs-site'] },
};
const openFromCos: Record<string, ToWebview[]> = {
  select: [{ type: 'init', run: { ...API_RUNS[0], status: 'review' }, events: RICH_EVENTS, projectName: 'api-core', agentLabel: 'Claude Code', readOnly: false, models: MODELS }, { type: 'cosRuns', runs: COS_RUNS_LATER }],
  showCos: [COS_UPDATES],
};

const OVERVIEW: ProjectOverview = {
  id: 'p1',
  name: 'api-core',
  repoPath: '/Users/me/code/work/api-core',
  defaultAgent: 'claude',
  finishMode: 'local',
  permissionProfile: 'auto',
  git: { branch: 'main', changed: 2, lastCommit: { sha: 'a1b2c3d', subject: 'Merge mh/0004: Rename config keys', when: '2 hours ago' } },
  context:
    '# Project Context\n\n## Current state\nAuth service for the billing platform. Token refresh is being made **single-flight**; the webhook sender gets retries.\n\n## Key decisions\n- Postgres 16, `pg` driver 8.x\n- All tokens via `SessionStore`, never cached in handlers\n\n## Next steps\n1. Land the refresh race fix\n2. Upgrade the pg driver',
  counts: { working: 1, open: 3, finished: 1 },
  openRuns: API_RUNS.filter((r) => r.status !== 'done').map((r) => ({ runId: r.runId, packetId: r.packetId, title: r.title, status: r.status })),
  history: [
    { runId: 'd', packetId: '0004', title: 'Rename config keys', agent: 'claude', status: 'done', outcome: 'merged', when: iso(-2 * HOUR), summary: 'Renamed AUTH_* keys to SESSION_*, kept the old names as aliases for one release, and updated the docs.' },
    { runId: 'g', packetId: '0003', title: 'Add request tracing', agent: 'claude', status: 'done', outcome: 'merged', resultStatus: 'partial', when: iso(-26 * HOUR), summary: 'Added OpenTelemetry spans to the HTTP client and the session store. The database spans are not done yet: the pg driver upgrade (0005) comes first.' },
    { runId: 'h', packetId: '0002', title: 'Try a Redis session cache', agent: 'codex', status: 'cancelled', outcome: 'discarded', when: iso(-3 * 24 * HOUR) },
  ],
};

const REMINDERS: RemindersSnapshot = {
  readOnly: false,
  projects: PROJECT_CHOICES,
  schedules: [
    { id: 's1', projectId: 'p1', title: 'Update dependencies', intent: 'Update outdated npm dependencies, run the tests, commit if they pass.', cron: '0 9 * * 1-5', when: 'Weekdays at 9:00', enabled: true, createdAt: iso(-7 * 24 * HOUR), next: iso(13 * HOUR), lastRun: iso(-11 * HOUR), lastRunId: 'd', lastRunStatus: 'done' },
    { id: 's2', projectId: 'p2', title: 'Triage flaky tests', intent: 'Find tests that failed intermittently this week and fix or quarantine them.', cron: '0 16 * * 5', when: 'Every Friday at 16:00', enabled: false, createdAt: iso(-7 * 24 * HOUR) },
  ],
  todos: [
    { id: '1', text: 'Check the webhook retry PR before standup', projectId: 'p1', due: iso(-25 * MIN), done: false, createdAt: iso(-HOUR) },
    { id: '2', text: 'Ask about the pg upgrade window', due: iso(2 * HOUR), done: false, createdAt: iso(-HOUR) },
    { id: '3', text: 'Add rate limiting to the export endpoint', projectId: 'p2', due: iso(26 * HOUR), done: false, createdAt: iso(-HOUR) },
    { id: '4', text: 'Write the Q1 agent-usage summary', done: false, createdAt: iso(-HOUR) },
    { id: '5', text: 'Clean up stale feature flags', projectId: 'p1', done: false, createdAt: iso(-HOUR), runId: 'a', runStatus: 'running', packetId: '0007' },
    { id: '5b', text: 'Add rate limiting to the public API', projectId: 'p1', done: false, createdAt: iso(-HOUR), sentAt: iso(-2 * MIN) },
    { id: '6', text: 'Renew the staging cert', done: true, doneAt: iso(-HOUR), createdAt: iso(-24 * HOUR) },
    { id: '7', text: 'Deep work: auth refactor plan', kind: 'focus', due: iso(-30 * MIN), end: iso(90 * MIN), done: false, createdAt: iso(-HOUR) },
    { id: '8', text: 'Review agent PRs', kind: 'focus', projectId: 'p2', due: iso(24 * HOUR), end: iso(26 * HOUR), done: false, createdAt: iso(-HOUR) },
    { id: '9', text: 'Release prep', kind: 'focus', due: iso(48 * HOUR), end: iso(52 * HOUR), done: false, createdAt: iso(-HOUR) },
    { id: '10', text: 'Review and merge 0007 once tests pass', projectId: 'p1', due: iso(5 * HOUR), done: false, createdAt: iso(-10 * MIN), by: 'cos' },
    { id: '11', text: 'Decide the webhook retry limit (3 or 5)', projectId: 'p1', done: false, createdAt: iso(-5 * MIN), by: 'run:a', byPacket: '0007' },
  ],
};

const ws = (state: WorkspaceSnapshot): ToWorkspace[] => [{ type: 'state', state }];
const rem = (state: RemindersSnapshot): ToReminders[] => [{ type: 'state', state }];

const tab = (name: string, width: number, chat: ToWebview[] = runChat): Scenario => ({
  name,
  page: 'app',
  surface: 'app',
  width,
  height: 860,
  workspace: ws(WORKSPACE),
  chat,
  reminders: rem(REMINDERS),
});

export const SCENARIOS: Scenario[] = [
  tab('tab-1400', 1400),
  tab('tab-900', 900),
  tab('tab-520', 520),
  tab('tab-project-1400', 1400, [choices, { type: 'project', info: OVERVIEW }]),
  tab('tab-cos-1400', 1400, [choices, COS]),
  { name: 'sidebar-cos', page: 'chat', surface: 'docked', width: 340, height: 900, chat: [choices, COS] },
  { ...tab('tab-project-tall', 1100, [choices, { type: 'project', info: OVERVIEW }]), height: 1500 },
  { name: 'sidebar-workspace', page: 'workspace', surface: 'view', width: 340, height: 900, workspace: ws(WORKSPACE) },
  { name: 'sidebar-workspace-cos-live', page: 'workspace', surface: 'view', width: 340, height: 900, workspace: ws(WORKSPACE_COS_LIVE) },
  { name: 'reminders-quick-add-words', page: 'reminders', surface: 'view', width: 340, height: 520, reminders: rem(REMINDERS), click: ['.quick > input'], type: [{ selector: '.quick > input', text: 'Call Dana tomorrow 3pm #api-core' }] },
  { name: 'reminders-quick-add-span', page: 'reminders', surface: 'view', width: 340, height: 520, reminders: rem(REMINDERS), click: ['.quick > input'], type: [{ selector: '.quick > input', text: 'Auth refactor tomorrow 2-4pm' }] },
  { name: 'sidebar-chat', page: 'chat', surface: 'docked', width: 340, height: 900, chat: runChat },
  { name: 'sidebar-chat-markdown', page: 'chat', surface: 'docked', width: 340, height: 1500, chat: richChat },
  { name: 'panel-chat-markdown', page: 'chat', surface: 'panel', width: 900, height: 1300, chat: richChat },
  { name: 'sidebar-chat-commands', page: 'chat', surface: 'docked', width: 340, height: 900, chat: richChat, click: ['.tool-btn[aria-label="Commands"]'] },
  { name: 'sidebar-chat-model', page: 'chat', surface: 'docked', width: 340, height: 900, chat: richChat, click: ['.model-dd .dd-trigger'] },
  { name: 'panel-chat-work-open', page: 'chat', surface: 'panel', width: 900, height: 1000, chat: richChat, click: ['.work-head'] },
  { name: 'sidebar-cos-work-open', page: 'chat', surface: 'docked', width: 340, height: 900, chat: [choices, COS], click: ['.work-head'] },
  { name: 'sidebar-chat-approval', page: 'chat', surface: 'docked', width: 340, height: 900, chat: approvalChat },
  { name: 'sidebar-chat-approval-bash', page: 'chat', surface: 'docked', width: 340, height: 900, chat: approvalBashChat },
  { name: 'sidebar-chat-finished', page: 'chat', surface: 'docked', width: 340, height: 900, chat: finishedChat },
  { name: 'sidebar-reminders', page: 'reminders', surface: 'view', width: 340, height: 900, reminders: rem(REMINDERS) },
  { name: 'sidebar-reminders-tall', page: 'reminders', surface: 'view', width: 340, height: 1500, reminders: rem(REMINDERS) },
  { name: 'empty-workspace', page: 'workspace', surface: 'view', width: 340, height: 600, workspace: ws(EMPTY_WORKSPACE) },
  { name: 'empty-chat', page: 'chat', surface: 'docked', width: 340, height: 600, chat: [{ ...choices, runs: [] }, { type: 'empty' }] },
  { name: 'empty-reminders', page: 'reminders', surface: 'view', width: 340, height: 600, reminders: rem({ ...REMINDERS, todos: [], schedules: [] }) },
  { name: 'workspace-new-task', page: 'workspace', surface: 'view', width: 340, height: 900, workspace: ws(WORKSPACE), click: ['.new-task-btn'] },
  { name: 'workspace-model-menu', page: 'workspace', surface: 'view', width: 340, height: 900, workspace: ws(WORKSPACE), click: ['.new-task-btn', '.task-foot .dd-trigger'] },
  { name: 'workspace-add-project', page: 'workspace', surface: 'view', width: 340, height: 1250, workspace: ws(WORKSPACE), click: ['.add-project'] },
  { name: 'workspace-finish-menu', page: 'workspace', surface: 'view', width: 340, height: 600, workspace: ws(EMPTY_WORKSPACE), click: ['.form-card .row:nth-child(2) .dd-trigger'] },
  { name: 'workspace-project-menu', page: 'workspace', surface: 'view', width: 340, height: 600, workspace: ws(WORKSPACE), click: ['.project-actions .icon-btn[aria-label="More project actions"]'] },
  { name: 'settings', page: 'workspace', surface: 'view', width: 340, height: 700, workspace: ws(WORKSPACE), click: ['.icon-btn[aria-label="Settings"]'] },
  {
    name: 'settings-named-voice',
    page: 'workspace',
    surface: 'view',
    width: 340,
    height: 700,
    theme: 'blue',
    cosName: 'Ada',
    workspace: ws({ ...WORKSPACE, settings: { ...WORKSPACE.settings!, theme: 'blue', cosName: 'Ada', speakReplies: true } }),
    click: ['.icon-btn[aria-label="Settings"]', '.settings-row:first-child .dd-trigger'],
  },
  ...(['blue', 'green', 'night'] as const).flatMap((theme): Scenario[] => [
    { ...tab(`theme-${theme}-tab`, 1400, [choices, COS]), theme },
    { name: `theme-${theme}-workspace`, page: 'workspace', surface: 'view', width: 340, height: 900, theme, workspace: ws(WORKSPACE_COS_LIVE) },
    { name: `theme-${theme}-chat`, page: 'chat', surface: 'docked', width: 340, height: 900, theme, chat: richChat },
  ]),
  { name: 'sidebar-cos-updates', page: 'chat', surface: 'docked', width: 340, height: 1500, chat: [choices, COS_UPDATES] },
  { name: 'sidebar-cos-queued', page: 'chat', surface: 'docked', width: 340, height: 900, chat: [choices, COS_QUEUED], click: ['.composer textarea'], type: [{ selector: '.composer textarea', text: 'And check billing-web' }] },
  { name: 'sidebar-cos-open-task', page: 'chat', surface: 'docked', width: 340, height: 900, chat: [choices, COS_UPDATES], replies: openFromCos, click: ['.strip-chip[title^="api-core"]'] },
  { ...tab('tab-cos-updates', 1400, [choices, COS_UPDATES]), replies: openFromCos },
  { ...tab('tab-cos-open-task', 1400, [choices, COS_UPDATES]), replies: openFromCos, click: ['.strip-chip[title^="api-core"]'] },
  { name: 'theme-night-cos-updates', page: 'chat', surface: 'docked', width: 340, height: 1300, theme: 'night', chat: [choices, COS_UPDATES] },
  { name: 'sidebar-cos-voice', page: 'chat', surface: 'docked', width: 340, height: 900, cosName: 'Ada', speak: true, chat: [choices, COS] },
  { name: 'size-large-workspace', page: 'workspace', surface: 'view', width: 340, height: 900, size: 'large', workspace: ws(WORKSPACE) },
  { name: 'connecting-workspace', page: 'workspace', surface: 'view', width: 340, height: 600, workspace: ws({ ...WORKSPACE, agents: null, readOnly: true }) },
];
