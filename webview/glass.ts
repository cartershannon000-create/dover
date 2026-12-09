// Meta-Harness visual language: neutral "liquid glass", after Legora's product UI. Shared by every
// pane (side bar, chat, reminders, the Meta-Harness tab).
//
// Tokens (some variable names are older than the palette; the values are what count)
//   mist   #DCDCDE  grey field behind the glass    fern   #111111  primary action (black pill)
//   pane   frosted white, white rim                moss   #1C1C1E  ink
//   line   black @ 7%  hairline                    lichen #86868B  muted text
//   soft   #EEF3FB  quiet blue fill (selected)     blue   #2C5AA0  text on soft
//   status: live #1F8A55 · waiting #B5702A · review #4F7090 · fault #B4553D
// Type: one sans family; names and titles at medium weight, never bold; system mono for branches,
// paths and tool output. No web fonts: the webview CSP stays closed.
// Shape: big frosted slabs (18 px), white pill chips with a soft shadow and no outline, black pill
// for the one primary action, zebra rows with rounded stripes, sentence-case labels.

export const GLASS_CSS = `
:root {
  --mist: #dcdcde;
  --paper-hi: #f7f7f8;
  --fern: #111111;
  --fern-deep: #000000;
  --moss: #1c1c1e;
  --lichen: #86868b;
  --faint: #a1a1a6;
  --soft: #eef3fb;
  --blue: #2c5aa0;
  --accent-rgb: 17, 17, 17;
  --ink-rgb: 0, 0, 0;
  --focus: rgba(10, 132, 255, 0.5);
  --dew: rgba(255, 255, 255, 0.95);
  --rim: rgba(255, 255, 255, 0.8);
  --pane: rgba(255, 255, 255, 0.58);
  --pane-strong: rgba(255, 255, 255, 0.86);
  --line: rgba(0, 0, 0, 0.07);
  --line-strong: rgba(0, 0, 0, 0.1);
  --chip-shadow: 0 0 0 1px rgba(0, 0, 0, 0.035), 0 1px 3px rgba(0, 0, 0, 0.08);
  --live: #1f8a55;
  --waiting: #b5702a;
  --review: #4f7090;
  --fault: #b4553d;
  --sans: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  --display: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif;
  --mono: ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace;
  --radius: 18px;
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

/* The field behind the glass: a soft grey wash, lighter at the top, like light on frosted acrylic. */
.field { position: fixed; inset: 0; z-index: -1; overflow: hidden; background: linear-gradient(180deg, #eeeeef 0%, #dddddf 55%, #cdcdd0 100%); }
.field::before {
  content: ""; position: absolute; width: 90vmax; height: 70vmax; top: -38vmax; left: 50%; transform: translateX(-50%);
  border-radius: 50%; background: radial-gradient(closest-side, rgba(255, 255, 255, 0.85), transparent); filter: blur(30px);
}

/* A glass slab: frosted white that fades a touch toward the bottom, a bright rim, a long soft shadow. */
.glass {
  position: relative;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.74) 0%, var(--pane) 100%);
  backdrop-filter: blur(24px) saturate(1.15);
  -webkit-backdrop-filter: blur(24px) saturate(1.15);
  border: 1px solid var(--rim);
  border-radius: var(--radius);
  box-shadow: inset 0 1px 0 var(--dew), 0 1px 2px rgba(0, 0, 0, 0.04), 0 20px 44px -26px rgba(0, 0, 0, 0.28);
}

h1, h2, h3 { font-family: var(--display); font-weight: 500; letter-spacing: -0.01em; margin: 0; color: var(--moss); }
.mono { font-family: var(--mono); font-size: 0.92em; }
.muted { color: var(--lichen); }

/* Buttons are white chips: no outline, a soft shadow. The primary one is a black pill. */
button {
  font: inherit; font-weight: 500; cursor: pointer; border-radius: 999px; padding: 5px 14px;
  border: 1px solid transparent; background: #fff; color: var(--moss); box-shadow: var(--chip-shadow);
  transition: background 0.15s, box-shadow 0.15s, color 0.15s;
}
button:hover { background: #fafafa; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.05), 0 2px 6px rgba(0, 0, 0, 0.1); }
button.primary { background: var(--fern); color: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2); }
button.primary:hover { background: var(--fern-deep); }
button.quiet { background: transparent; box-shadow: none; color: var(--lichen); padding: 4px 9px; }
button.quiet:hover { color: var(--moss); background: rgba(0, 0, 0, 0.05); box-shadow: none; }
button.danger:hover { color: var(--fault); }
button:disabled { opacity: 0.4; cursor: default; }
/* Flat, row-like or icon buttons: no chip shadow. */
button:is(.picker, .pv-run, .result, .check, .switch, .run-link, .pane-title, .rail-btn, .tab-close, .icon-btn), button:is(.picker, .pv-run, .result, .check, .switch, .run-link, .pane-title, .rail-btn, .tab-close, .icon-btn):hover { box-shadow: none; }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, [tabindex]:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }

input, textarea, select {
  font: inherit; color: var(--moss); width: 100%; padding: 8px 12px; border-radius: 12px;
  border: 1px solid var(--line); background: rgba(255, 255, 255, 0.8);
}
input:focus, textarea:focus, select:focus { border-color: rgba(0, 0, 0, 0.18); background: #fff; }
textarea { resize: vertical; min-height: 64px; line-height: 1.5; }
input::placeholder, textarea::placeholder { color: var(--faint); }
label.field-label { display: block; font-size: 12px; font-weight: 500; color: var(--lichen); margin: 12px 0 5px; }

/* Filter chips (two-way toggles): white chips; the chosen one sinks into a grey fill. */
.seg { display: inline-flex; flex-wrap: wrap; gap: 6px; }
.seg button { padding: 4px 13px; color: var(--moss); }
.seg button[aria-pressed="true"] { background: rgba(0, 0, 0, 0.06); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.06); }

/* Settings rows: label on the left, a compact control on the right, hairlines between. */
.rows { border-top: 1px solid var(--line); margin-top: 12px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 44px; padding: 5px 0; border-bottom: 1px solid var(--line); }
.row > .row-label { color: var(--lichen); font-size: 12.5px; white-space: nowrap; }
.row > .row-control { min-width: 0; display: flex; justify-content: flex-end; }

/* Dropdown: a white chip trigger, and a white card of roomy rows under it. */
.dd { position: relative; display: inline-flex; min-width: 0; max-width: 100%; }
.dd-trigger { display: inline-flex; align-items: center; gap: 7px; min-width: 0; max-width: 100%; padding: 4px 11px 4px 8px; color: var(--moss); }
.dd-trigger .dd-value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-flex; align-items: center; gap: 7px; }
.dd-trigger .dd-sub { color: var(--lichen); font-weight: 400; }
.dd-chev { flex: none; width: 6px; height: 6px; border-right: 1.5px solid var(--faint); border-bottom: 1.5px solid var(--faint); transform: translateY(-2px) rotate(45deg); margin-left: 1px; }
.dd-menu {
  position: absolute; z-index: 20; top: calc(100% + 6px); right: 0; min-width: 240px; max-width: min(320px, 92vw); max-height: 380px; overflow-y: auto;
  padding: 6px; border-radius: 14px; border: 1px solid rgba(0, 0, 0, 0.06); background: rgba(251, 251, 251, 0.97);
  backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.05), 0 18px 40px -12px rgba(0, 0, 0, 0.25);
}
.dd.left .dd-menu { right: auto; left: 0; }
/* Glass slabs are stacking contexts: lift the one holding an open menu above its neighbours. */
.glass:has(.dd-menu) { z-index: 30; }
.dd-group + .dd-group { border-top: 1px solid var(--line); margin: 6px 6px 0; padding-top: 6px; }
.dd-group + .dd-group .dd-item, .dd-group + .dd-group .dd-heading { margin: 0 -6px; width: calc(100% + 12px); }
.dd-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 12px 2px; font-size: 12px; color: var(--lichen); }
.dd-heading .dd-head-main { display: inline-flex; align-items: center; gap: 8px; color: var(--moss); font-weight: 500; }
.dd-heading .dd-note { color: var(--faint); }
.dd .dd-item { width: 100%; display: flex; align-items: center; gap: 10px; text-align: left; border: none; box-shadow: none; border-radius: 10px; background: transparent; padding: 8px 12px; font-weight: 450; white-space: normal; color: var(--moss); }
.dd .dd-item:hover:not(:disabled), .dd .dd-item:focus-visible { background: rgba(0, 0, 0, 0.045); outline: none; box-shadow: none; }
.dd .dd-item[aria-checked="true"] { background: rgba(0, 0, 0, 0.035); }
.dd-item .dd-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.dd-item .dd-hint { font-size: 11.5px; color: var(--lichen); font-weight: 400; }
.dd-check { flex: none; width: 14px; color: var(--moss); font-size: 12px; text-align: right; }
.dd-extra { padding: 8px 6px 2px; border-top: 1px solid var(--line); margin: 6px 6px 0; }
.dd-extra input { padding: 6px 10px; font-size: 12px; border-radius: 10px; }

/* Small coloured badges, one hue per agent (like Legora's source icons). */
.ico { flex: none; width: 18px; height: 18px; border-radius: 50%; display: inline-grid; place-items: center; font-size: 10px; font-weight: 600; color: #fff;
  background: linear-gradient(160deg, #b9b9be, #8e8e93); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35); }
.ico.claude { background: linear-gradient(160deg, #e8956f, #c4643e); }
.ico.codex { background: linear-gradient(160deg, #4a4a4f, #1c1c1e); }
.ico.cursor { background: linear-gradient(160deg, #9aa3ad, #66707b); }
.ico.copilot { background: linear-gradient(160deg, #b47be8, #7d45c4); }
.ico.local { background: linear-gradient(160deg, #6fa8e8, #3f78c4); }
.ico.pr { background: linear-gradient(160deg, #8f8fe8, #5d5dc4); }
.ico.cos { border-radius: 6px; background: linear-gradient(160deg, #3a3a3e, #111); font-size: 10px; }
.ico.off { opacity: 0.45; }

/* Pills and tags. */
.tag { display: inline-block; font-size: 11px; font-weight: 500; color: var(--blue); background: var(--soft); border-radius: 999px; padding: 0 8px; margin-left: 6px; line-height: 19px; }

/* Status: a dot plus a word, never color alone. */
.dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: #c7c7cc; }
.dot.live { background: var(--live); box-shadow: 0 0 0 0 rgba(31, 138, 85, 0.45); animation: breathe 2s ease-out infinite; }
.dot.waiting { background: var(--waiting); }
.dot.review { background: var(--review); }
.dot.fault { background: var(--fault); }
.dot.done { background: transparent; border: 1.5px solid var(--fern); }
@keyframes breathe { 70% { box-shadow: 0 0 0 6px rgba(31, 138, 85, 0); } 100% { box-shadow: 0 0 0 0 rgba(31, 138, 85, 0); } }

.notice { padding: 9px 12px; border-radius: 12px; font-size: 12px; }
.notice.error { background: rgba(180, 85, 61, 0.09); color: #8a3b27; border: 1px solid rgba(180, 85, 61, 0.22); white-space: pre-wrap; }
.notice.info { background: rgba(255, 255, 255, 0.7); color: var(--moss); border: 1px solid var(--rim); box-shadow: var(--chip-shadow); }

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
