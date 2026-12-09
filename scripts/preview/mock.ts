// Stands in for VS Code inside a preview page: installs acquireVsCodeApi and answers each pane's
// `ready` with the scenario's fixture messages. Bundled by scripts/preview/run.mjs.

import { SCENARIOS, type Page } from './fixtures';

declare global {
  interface Window {
    __SCENARIO: string;
    acquireVsCodeApi: () => { postMessage(m: unknown): void; getState(): unknown; setState(s: unknown): void };
  }
}

const scenario = SCENARIOS.find((s) => s.name === window.__SCENARIO);
if (!scenario) throw new Error(`Unknown preview scenario: ${window.__SCENARIO}`);

const CHANNEL: Record<Exclude<Page, 'app'>, 'workspace' | 'chat' | 'reminders'> = { workspace: 'workspace', chat: 'chat', reminders: 'reminders' };
const app = scenario.page === 'app';
let saved = scenario.saved;

window.acquireVsCodeApi = () => ({
  getState: () => saved,
  setState: (s) => void (saved = s),
  postMessage(raw) {
    const { ch, msg } = (app ? raw : { ch: CHANNEL[scenario.page as Exclude<Page, 'app'>], msg: raw }) as { ch: string; msg: { type: string; id?: number } };
    const send = (m: unknown) => setTimeout(() => window.postMessage(app ? { ch, msg: m } : m, '*'), 0);
    if (msg.type === 'req') return send({ type: 'res', id: msg.id, ok: true });
    if (msg.type !== 'ready') return;
    const out = ch === 'workspace' ? scenario.workspace : ch === 'chat' ? scenario.chat : ch === 'reminders' ? scenario.reminders : undefined;
    for (const m of out ?? []) send(m);
  },
});

// Interaction for states that need a click (an open menu, an open form): click each selector in
// turn once the page has drawn.
if (scenario.click?.length) {
  const steps = [...scenario.click];
  const next = () => {
    const sel = steps.shift();
    if (!sel) return;
    (document.querySelector(sel) as HTMLElement | null)?.click();
    setTimeout(next, 150);
  };
  setTimeout(next, 300);
}
