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
    const reply = scenario.replies?.[msg.type];
    if (reply) return reply.forEach(send);
    if (msg.type !== 'ready') return;
    const out = ch === 'workspace' ? scenario.workspace : ch === 'chat' ? scenario.chat : ch === 'reminders' ? scenario.reminders : undefined;
    for (const m of out ?? []) send(m);
  },
});

// Interaction for states that need a click (an open menu, an open form): click each selector in
// turn once the page has drawn.
// Then type into fields (React sees it as real input).
if (scenario.click?.length || scenario.type?.length) {
  const steps: (() => void)[] = [
    ...(scenario.click ?? []).map((sel) => () => (document.querySelector(sel) as HTMLElement | null)?.click()),
    ...(scenario.type ?? []).map(({ selector, text }) => () => {
      const el = document.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement | null;
      if (!el) return;
      el.focus();
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
      setter?.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }),
  ];
  const next = () => {
    const step = steps.shift();
    if (!step) return;
    step();
    setTimeout(next, 150);
  };
  setTimeout(next, 300);
}
