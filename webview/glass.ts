// Meta-Harness visual language: calm "paper and glass", after Legora's editorial look. Shared by
// every pane (side bar, chat, reminders, the Meta-Harness tab).
//
// Tokens (the variable names are older than the palette; the values are what count)
//   mist    #F4F4F0  paper field            fern   #005032  primary action / focus (forest)
//   pane    white @ 72% over the paper      moss   #0D1016  ink
//   line    ink @ 9%  hairline              lichen #6B6B6B  muted text
//   soft    #EBF5ED  quiet green fill       lime   #D0F289  highlight (your main agent, today)
//   status: live #1F8A55 · waiting #B5702A · review #4F7090 · fault #B4553D
// Type: one sans family, regular weight for titles with slightly tight tracking; system mono for
// branches, paths and tool output. No web fonts: the webview CSP stays closed.
// Shape: pill buttons, 12 px cards, hairline borders, almost no shadow. Uppercase labels are out:
// section labels are small sentence-case muted text.

export const GLASS_CSS = `
:root {
  --mist: #f4f4f0;
  --paper-hi: #fafaf9;
  --fern: #005032;
  --fern-deep: #003d26;
  --moss: #0d1016;
  --lichen: #6b6b6b;
  --faint: #8f8d8a;
  --soft: #ebf5ed;
  --lime: #d0f289;
  --accent-rgb: 0, 80, 50;
  --ink-rgb: 13, 16, 22;
  --dew: rgba(255, 255, 255, 0.9);
  --pane: rgba(255, 255, 255, 0.72);
  --pane-strong: rgba(255, 255, 255, 0.92);
  --line: rgba(13, 16, 22, 0.09);
  --line-strong: #d0cdc8;
  --live: #1f8a55;
  --waiting: #b5702a;
  --review: #4f7090;
  --fault: #b4553d;
  --sans: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  --display: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif;
  --mono: ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace;
  --radius: 12px;
  color-scheme: light;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: var(--sans);
  font-size: 13px;
  line-height: 1.5;
  color: var(--moss);
  background: var(--mist);
  min-height: 100vh;
  -webkit-font-smoothing: antialiased;
}

/* The paper behind the glass: flat warm off-white with one faint wash of light. */
.field { position: fixed; inset: 0; z-index: -1; overflow: hidden; background: linear-gradient(180deg, var(--paper-hi) 0%, var(--mist) 60%, #efeee9 100%); }
.field::before {
  content: ""; position: absolute; width: 80vmax; height: 60vmax; top: -30vmax; left: 50%; transform: translateX(-50%);
  border-radius: 50%; background: radial-gradient(closest-side, rgba(235, 245, 237, 0.7), transparent); filter: blur(40px);
}

/* A glass pane: frosted white, a hairline edge, and only a breath of shadow. */
.glass {
  position: relative;
  background: var(--pane);
  backdrop-filter: blur(20px) saturate(1.2);
  -webkit-backdrop-filter: blur(20px) saturate(1.2);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  box-shadow: inset 0 1px 0 var(--dew), 0 1px 2px rgba(var(--ink-rgb), 0.03), 0 12px 32px -20px rgba(var(--ink-rgb), 0.12);
}

h1, h2, h3 { font-family: var(--display); font-weight: 400; letter-spacing: -0.015em; margin: 0; color: var(--moss); }
.mono { font-family: var(--mono); font-size: 0.92em; }
.muted { color: var(--lichen); }

button {
  font: inherit; font-weight: 450; cursor: pointer; border-radius: 999px; padding: 5px 14px;
  border: 1px solid var(--line-strong); background: #fff; color: var(--moss);
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
button:hover { background: var(--paper-hi); border-color: rgba(var(--ink-rgb), 0.28); }
button.primary { background: var(--fern); border-color: var(--fern); color: #fff; }
button.primary:hover { background: var(--fern-deep); border-color: var(--fern-deep); }
button.quiet { background: transparent; border-color: transparent; color: var(--lichen); padding: 4px 9px; }
button.quiet:hover { color: var(--moss); background: rgba(var(--ink-rgb), 0.05); }
button.danger:hover { color: var(--fault); border-color: rgba(180, 85, 61, 0.35); }
button:disabled { opacity: 0.45; cursor: default; }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, [tabindex]:focus-visible { outline: 2px solid rgba(var(--accent-rgb), 0.55); outline-offset: 2px; }

input, textarea, select {
  font: inherit; color: var(--moss); width: 100%; padding: 7px 11px; border-radius: 10px;
  border: 1px solid var(--line-strong); background: #fff;
}
input:focus, textarea:focus, select:focus { border-color: rgba(var(--accent-rgb), 0.5); }
textarea { resize: vertical; min-height: 64px; line-height: 1.5; }
input::placeholder, textarea::placeholder { color: var(--faint); }
label.field-label { display: block; font-size: 12px; font-weight: 500; color: var(--lichen); margin: 12px 0 5px; }

/* Segmented choice (kept for small two-way toggles). */
.seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: 999px; background: rgba(var(--ink-rgb), 0.05); }
.seg button { border-radius: 999px; border-color: transparent; background: transparent; padding: 3px 12px; color: var(--lichen); }
.seg button[aria-pressed="true"] { background: #fff; color: var(--moss); border-color: var(--line); box-shadow: 0 1px 2px rgba(var(--ink-rgb), 0.06); }

/* Settings rows: label on the left, a compact control on the right, hairlines between. */
.rows { border-top: 1px solid var(--line); margin-top: 12px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 38px; padding: 4px 0; border-bottom: 1px solid var(--line); }
.row > .row-label { color: var(--lichen); font-size: 12.5px; white-space: nowrap; }
.row > .row-control { min-width: 0; display: flex; justify-content: flex-end; }

/* Dropdown: a text-like trigger with a chevron, and a small frosted menu under it. */
.dd { position: relative; display: inline-flex; min-width: 0; max-width: 100%; }
.dd-trigger { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; border-color: transparent; background: transparent; padding: 3px 8px; border-radius: 8px; color: var(--moss); font-weight: 450; }
.dd-trigger:hover, .dd-trigger[aria-expanded="true"] { background: rgba(var(--ink-rgb), 0.05); border-color: transparent; }
.dd-trigger .dd-value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-trigger .dd-sub { color: var(--lichen); }
.dd-chev { flex: none; width: 8px; height: 8px; border-right: 1.5px solid var(--faint); border-bottom: 1.5px solid var(--faint); transform: translateY(-2px) rotate(45deg); }
.dd-menu {
  position: absolute; z-index: 20; top: calc(100% + 4px); right: 0; min-width: 220px; max-width: min(300px, 92vw); max-height: 360px; overflow-y: auto;
  padding: 4px; border-radius: 12px; border: 1px solid var(--line); background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
  box-shadow: 0 2px 4px rgba(var(--ink-rgb), 0.04), 0 16px 40px -12px rgba(var(--ink-rgb), 0.22);
}
.dd.left .dd-menu { right: auto; left: 0; }
/* Glass panes are stacking contexts: lift the one holding an open menu above its neighbours. */
.glass:has(.dd-menu) { z-index: 30; }
.dd-group + .dd-group { border-top: 1px solid var(--line); margin-top: 4px; padding-top: 4px; }
.dd-heading { display: flex; justify-content: space-between; gap: 8px; padding: 6px 10px 2px; font-size: 11.5px; color: var(--lichen); }
.dd-heading .dd-note { color: var(--faint); }
.dd .dd-item { width: 100%; display: flex; align-items: flex-start; gap: 8px; text-align: left; border: none; border-radius: 8px; background: transparent; padding: 6px 10px; font-weight: 400; white-space: normal; }
.dd-item:hover:not(:disabled), .dd-item:focus-visible { background: rgba(var(--ink-rgb), 0.05); outline: none; }
.dd-item .dd-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.dd-item .dd-hint { font-size: 11.5px; color: var(--lichen); }
.dd-check { flex: none; width: 14px; color: var(--fern); font-size: 12px; line-height: 1.5; }
.dd-extra { padding: 6px 6px 2px; border-top: 1px solid var(--line); margin-top: 4px; }
.dd-extra input { padding: 5px 9px; font-size: 12px; border-radius: 8px; }

/* Pills and tags. */
.tag { display: inline-block; font-size: 11px; font-weight: 500; color: var(--fern-deep); background: var(--lime); border-radius: 999px; padding: 0 8px; margin-left: 6px; line-height: 18px; }

/* Status: a dot plus a word, never color alone. */
.dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: #c9c7c1; }
.dot.live { background: var(--live); box-shadow: 0 0 0 0 rgba(31, 138, 85, 0.45); animation: breathe 2s ease-out infinite; }
.dot.waiting { background: var(--waiting); }
.dot.review { background: var(--review); }
.dot.fault { background: var(--fault); }
.dot.done { background: transparent; border: 1.5px solid var(--fern); }
@keyframes breathe { 70% { box-shadow: 0 0 0 6px rgba(31, 138, 85, 0); } 100% { box-shadow: 0 0 0 0 rgba(31, 138, 85, 0); } }

.notice { padding: 9px 12px; border-radius: 10px; font-size: 12px; }
.notice.error { background: rgba(180, 85, 61, 0.09); color: #8a3b27; border: 1px solid rgba(180, 85, 61, 0.22); white-space: pre-wrap; }
.notice.info { background: var(--soft); color: var(--fern-deep); border: 1px solid rgba(var(--accent-rgb), 0.12); }

@media (prefers-reduced-motion: reduce) {
  .dot.live { animation: none; }
  * { transition: none !important; }
}
`;

/** Status → dot class and the word shown next to it. */
export const STATUS_LOOK: Record<string, [string, string]> = {
  queued: ['', 'Queued'],
  starting: ['live', 'Starting'],
  running: ['live', 'Working'],
  awaiting_approval: ['waiting', 'Needs approval'],
  idle: ['', 'Waiting for you'],
  review: ['review', 'Ready to review'],
  pr_open: ['review', 'PR open'],
  interactive: ['live', 'In terminal'],
  interrupted: ['waiting', 'Interrupted'],
  stalled: ['fault', 'Stalled'],
  failed: ['fault', 'Failed'],
  done: ['done', 'Done'],
  cancelled: ['', 'Cancelled'],
};

export const OUTCOME_WORD: Record<string, string> = {
  merged: 'Merged',
  pr_merged: 'PR merged',
  pr_closed: 'PR closed',
  discarded: 'Discarded',
  kept: 'Done, branch kept',
};
