// Meta-Harness visual language: light sage "liquid glass". Shared by the sidebar and the chat panel.
//
// Tokens
//   mist   #EAF2EC  base field          fern   #2F6B4F  primary action / focus
//   sage   #CFE3D5  drifting tint        moss   #1D2A23  ink
//   dew    rgba(255,255,255,.72) edge    lichen #66786D  muted text
//   status: live #3E9A6B · waiting #A0823A · review #4C7A8C · fault #B4553D
// Type: system serif for titles (New York on macOS, Cambria/Georgia on Windows), system sans for
// text, system mono for branches, paths and tool output. No web fonts: the webview CSP stays closed.

export const GLASS_CSS = `
:root {
  --mist: #eaf2ec;
  --sage: #cfe3d5;
  --fern: #2f6b4f;
  --fern-deep: #245640;
  --moss: #1d2a23;
  --lichen: #66786d;
  --dew: rgba(255, 255, 255, 0.72);
  --pane: rgba(250, 253, 251, 0.58);
  --pane-strong: rgba(252, 254, 253, 0.8);
  --line: rgba(47, 107, 79, 0.14);
  --live: #3e9a6b;
  --waiting: #a0823a;
  --review: #4c7a8c;
  --fault: #b4553d;
  --serif: ui-serif, "New York", "Iowan Old Style", Cambria, Georgia, serif;
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  --mono: ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace;
  --radius: 14px;
  color-scheme: light;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: var(--sans);
  font-size: 13px;
  line-height: 1.45;
  color: var(--moss);
  background: var(--mist);
  min-height: 100vh;
  -webkit-font-smoothing: antialiased;
}

/* The field behind the glass: slow-drifting sage tints. */
.field { position: fixed; inset: 0; z-index: -1; overflow: hidden; background: linear-gradient(160deg, #f3f8f4 0%, var(--mist) 45%, #e2ede5 100%); }
.field::before, .field::after {
  content: ""; position: absolute; width: 70vmax; height: 70vmax; border-radius: 50%; filter: blur(60px); opacity: 0.55;
  animation: drift 38s ease-in-out infinite alternate;
}
.field::before { background: radial-gradient(circle, #bcdcc6 0%, transparent 65%); top: -30vmax; left: -20vmax; }
.field::after { background: radial-gradient(circle, #d6ead0 0%, transparent 60%); bottom: -35vmax; right: -25vmax; animation-delay: -19s; }
@keyframes drift { to { transform: translate(8vmax, 6vmax) scale(1.08); } }

/* A glass pane: translucent fill, blur, and a bright top edge like light catching glass. */
.glass {
  position: relative;
  background: var(--pane);
  backdrop-filter: blur(18px) saturate(1.4);
  -webkit-backdrop-filter: blur(18px) saturate(1.4);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  box-shadow: inset 0 1px 0 var(--dew), 0 1px 2px rgba(29, 42, 35, 0.04), 0 8px 24px -12px rgba(29, 42, 35, 0.14);
}

h1, h2, h3 { font-family: var(--serif); font-weight: 500; letter-spacing: -0.01em; margin: 0; color: var(--moss); }
.mono { font-family: var(--mono); font-size: 0.92em; }
.muted { color: var(--lichen); }

button {
  font: inherit; font-weight: 500; cursor: pointer; border-radius: 999px; padding: 5px 13px;
  border: 1px solid var(--line); background: var(--pane-strong); color: var(--moss);
  transition: background 0.15s, border-color 0.15s, transform 0.05s;
}
button:hover { background: #fff; border-color: rgba(47, 107, 79, 0.3); }
button:active { transform: translateY(1px); }
button.primary { background: var(--fern); border-color: var(--fern); color: #f4faf6; }
button.primary:hover { background: var(--fern-deep); }
button.quiet { background: transparent; border-color: transparent; color: var(--lichen); padding: 4px 8px; }
button.quiet:hover { color: var(--moss); background: rgba(47, 107, 79, 0.07); }
button.danger:hover { color: var(--fault); border-color: rgba(180, 85, 61, 0.35); }
button:disabled { opacity: 0.45; cursor: default; transform: none; }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, [tabindex]:focus-visible { outline: 2px solid var(--fern); outline-offset: 2px; }

input, textarea, select {
  font: inherit; color: var(--moss); width: 100%; padding: 7px 10px; border-radius: 10px;
  border: 1px solid var(--line); background: rgba(255, 255, 255, 0.7);
}
textarea { resize: vertical; min-height: 64px; line-height: 1.45; }
input::placeholder, textarea::placeholder { color: #93a399; }
label.field-label { display: block; font-size: 11px; font-weight: 600; color: var(--lichen); margin: 10px 0 4px; letter-spacing: 0.02em; }

/* Segmented choice (agent, finish mode). */
.seg { display: flex; flex-wrap: wrap; gap: 4px; padding: 3px; border-radius: 12px; background: rgba(47, 107, 79, 0.06); }
.seg button { flex: 1; border-radius: 9px; border-color: transparent; background: transparent; padding: 5px 8px; color: var(--lichen); }
.seg button[aria-pressed="true"] { background: #fff; color: var(--moss); border-color: var(--line); box-shadow: 0 1px 2px rgba(29, 42, 35, 0.08); }
.seg button small { display: block; font-size: 10px; font-weight: 400; color: var(--lichen); }

/* Status: a dot plus a word, never color alone. */
.dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: #b9c6bd; }
.dot.live { background: var(--live); box-shadow: 0 0 0 0 rgba(62, 154, 107, 0.5); animation: breathe 2s ease-out infinite; }
.dot.waiting { background: var(--waiting); }
.dot.review { background: var(--review); }
.dot.fault { background: var(--fault); }
.dot.done { background: transparent; border: 1.5px solid var(--fern); }
@keyframes breathe { 70% { box-shadow: 0 0 0 6px rgba(62, 154, 107, 0); } 100% { box-shadow: 0 0 0 0 rgba(62, 154, 107, 0); } }

.notice { padding: 9px 12px; border-radius: 12px; font-size: 12px; }
.notice.error { background: rgba(180, 85, 61, 0.09); color: #8a3b27; border: 1px solid rgba(180, 85, 61, 0.22); white-space: pre-wrap; }
.notice.info { background: rgba(47, 107, 79, 0.07); color: var(--moss); border: 1px solid var(--line); }

@media (prefers-reduced-motion: reduce) {
  .field::before, .field::after, .dot.live { animation: none; }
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
