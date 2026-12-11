import { scope } from './bridge';
import { MD_CSS } from './markdown';
import { TURNS_CSS, TURNS_MOTION } from './turns';
import { COMPOSER_CSS } from './composer';

// Chat: one conversation with one agent, in the shared glass language (glass.ts). The pane
// scrolls on its own (header and composer stay put), so it works as a whole page, a side-bar
// section or one pane of a Meta-Harness tab; narrow widths tighten via a container query.
const CSS = `
.chat { height: 100%; display: flex; flex-direction: column; font-size: 13.5px; container-type: inline-size; position: relative; }
header.bar { flex: none; padding: 8px 16px 8px; border-bottom: 1px solid var(--line); }
header.bar > * { max-width: 720px; margin-left: auto; margin-right: auto; }
.bar-row { display: flex; align-items: center; gap: 8px; min-height: 30px; }
.bar-spacer { flex: 1; }
button.small { padding: 3px 11px; font-size: 12px; }
.title { font-family: var(--display); font-size: 14.5px; font-weight: 500; line-height: 1.3; letter-spacing: -0.01em; display: inline-flex; align-items: center; gap: 8px; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.title-dd .dd-trigger { background: transparent; box-shadow: none; font-size: 14.5px; padding: 3px 8px 3px 4px; max-width: 100%; }
.title-dd .dd-trigger:hover, .title-dd .dd-trigger[aria-expanded="true"] { background: rgba(var(--ink-rgb), 0.05); }
.title-dd { min-width: 0; flex: 0 1 auto; margin-left: -4px; }
.title-dd .dd-menu .dot { margin: 0 5px; }
.packet { font-family: var(--mono); font-size: 11.5px; color: var(--lichen); font-weight: 400; }
.sub { color: var(--lichen); margin-top: 1px; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sub code { font-family: var(--mono); font-size: 11.5px; background: rgba(var(--ink-rgb), 0.05); padding: 1px 6px; border-radius: 6px; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 8px; }
.actions button { padding: 3px 12px; font-size: 12px; }
.status { display: inline-flex; align-items: center; gap: 6px; font-weight: 400; font-size: 12px; color: var(--lichen); margin-right: 2px; white-space: nowrap; }
.bar-row > button:not(.icon-btn) { padding: 3px 12px; font-size: 12px; flex: none; }
.bar-row .icon-btn { flex: none; }
.debug { margin-left: auto; color: var(--lichen); font-size: 11.5px; display: flex; gap: 5px; align-items: center; cursor: pointer; }
.debug input { width: auto; }
header .notice { margin-top: 8px; cursor: pointer; }

main { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 24px 16px; }
.thread { max-width: 720px; margin: 0 auto; }
.msg { margin: 16px 0; line-height: 1.6; word-wrap: break-word; }
.msg.user { white-space: pre-wrap; margin: 22px 0 6px auto; max-width: 78%; width: fit-content; padding: 10px 16px; border-radius: 18px; background: var(--surface); line-height: 1.55; }
/* The answer, set the way Claude sets one: a size up, airy lines, room between blocks. */
.msg.assistant { padding: 0 2px; margin: 10px 0 22px; }
.msg.assistant .md { font-size: 14.5px; line-height: 1.7; }
.msg.assistant .md p { margin: 0 0 14px; }
.msg.assistant .md ul, .msg.assistant .md ol { margin: 0 0 14px; }
.msg.assistant .md li { margin: 5px 0; }
.msg.assistant .md h1 { font-size: 19px; margin: 26px 0 10px; }
.msg.assistant .md h2 { font-size: 16.5px; margin: 24px 0 8px; }
.msg.assistant .md h3 { font-size: 15px; margin: 20px 0 6px; }
.msg.assistant .md .md-code, .msg.assistant .md table { margin-bottom: 14px; }
.msg.system { text-align: center; color: var(--lichen); font-size: 12px; margin: 16px 0; }
.msg.error { padding: 10px 14px; border-radius: 12px; color: #8a3b27; background: rgba(180, 85, 61, 0.08); border: 1px solid rgba(180, 85, 61, 0.22); }
code { font-family: var(--mono); font-size: 0.88em; background: rgba(var(--ink-rgb), 0.055); padding: 1px 5px; border-radius: 5px; }

.debugline { color: var(--lichen); font-family: var(--mono); font-size: 11px; margin: 2px 0; white-space: pre-wrap; }

footer.glass { flex: none; margin: 0 auto 12px; width: calc(100% - 24px); max-width: 720px; display: flex; flex-direction: column; gap: 4px; padding: 10px 10px 10px; background: linear-gradient(180deg, rgba(var(--surface-rgb), 0.9), rgba(var(--surface-rgb), 0.72)); border-radius: 20px; }
.empty { padding: 24px; color: var(--lichen); }


.docked-empty { padding: 18px 16px; color: var(--lichen); line-height: 1.5; }
.docked-empty 
.facts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.fact { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; padding: 3px 10px; border-radius: 999px; background: rgba(var(--surface-rgb), 0.6); border: 1px solid var(--line); color: var(--moss); }
.fact code { padding: 0 5px; }
.warn { color: var(--waiting); font-weight: 500; }
.small-line { font-size: 12px; margin: 14px 0 4px; }
.pv-section { margin: 18px 0; }
.pv-section h3 { font-family: var(--sans); font-size: 12px; font-weight: 500; color: var(--lichen); margin: 0 0 8px; }
.pv-runs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.pv-run { width: 100%; display: flex; align-items: center; gap: 9px; text-align: left; border: none; border-radius: 10px; background: transparent; padding: 7px 8px; font-weight: 400; }
.pv-run:hover { background: rgba(var(--surface-rgb), 0.65); }
.pv-title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
.notes { padding: 12px 16px; border-radius: 14px; background: rgba(var(--surface-rgb), 0.6); box-shadow: var(--chip-shadow); }
.pv-history { list-style: none; margin: 0; padding: 0; }
.result { width: 100%; display: flex; flex-direction: column; gap: 3px; text-align: left; border: none; border-bottom: 1px solid var(--line); border-radius: 0; background: transparent; padding: 8px 8px; font-weight: 400; }
.result:hover { background: rgba(var(--surface-rgb), 0.65); border-radius: 10px; }
.result-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.result-head strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.result-when { flex: none; font-size: 11.5px; }
.result-summary { font-size: 12.5px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.approval { flex: none; margin: 0 0 8px; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; max-height: 45%; overflow: auto; background: rgba(var(--surface-rgb), 0.9); box-shadow: inset 0 1px 0 var(--dew), 0 0 0 1px rgba(181, 112, 42, 0.28), 0 18px 40px -24px rgba(0, 0, 0, 0.35); }
.ap-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ap-badge { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 500; color: var(--waiting); }
.ap-tool { font-weight: 500; }
.ap-target { font-size: 11.5px; overflow-wrap: anywhere; color: var(--lichen); }
.ap-code { margin: 0; font-size: 11.5px; max-height: 220px; overflow: auto; white-space: pre-wrap; padding: 8px 10px; border-radius: 10px; background: rgba(var(--ink-rgb), 0.035); }
.ap-diff .del { color: var(--fault); }
.ap-diff .add { color: var(--live); }
.ap-actions, .ap-deny { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.ap-deny input { flex: 1 1 180px; min-width: 0; }
.danger-btn { background: var(--fault); border-color: var(--fault); color: #fff; }
.cos-intro { margin: 8px 4px; font-size: 13px; line-height: 1.55; }
.cos-intro p { margin: 0 0 8px; }
.dispatch { cursor: pointer; width: 100%; display: flex; flex-direction: column; align-items: flex-start; gap: 3px; text-align: left; padding: 10px 12px; margin: 6px 0; border-radius: 14px; font-weight: 400; background: var(--surface); border: none; box-shadow: var(--chip-shadow); }
.dispatch:hover { background: var(--pane-strong); }
.dispatch-top { display: flex; align-items: baseline; gap: 8px; min-width: 0; width: 100%; }
.dispatch .pop { margin-left: auto; opacity: 0; width: 22px; height: 22px; padding: 0; font-size: 12px; }
.dispatch:hover .pop, .dispatch .pop:focus-visible { opacity: 1; }

/* D34: the Chief of Staff's tasks, its updates, and messages waiting their turn. */
.strip-row { display: flex; align-items: flex-start; gap: 4px; min-width: 0; }
.strip-row > .strip-back { flex: none; display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px 3px 6px; margin-top: 0; border-radius: 999px; font-size: 11.5px; font-weight: 500; background: var(--surface); box-shadow: 0 0 0 1px var(--line); color: var(--moss); }
.strip-row > .strip-back .ico.cos { width: 15px; height: 15px; font-size: 8px; border-radius: 4px; }
.task-strip { flex: 1; min-width: 0; display: flex; gap: 4px; overflow-x: auto; padding: 2px 2px 8px; margin: -2px -2px 0; scrollbar-width: none; -webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 28px), transparent); mask-image: linear-gradient(90deg, #000 calc(100% - 28px), transparent); }
.task-strip::-webkit-scrollbar { display: none; }
.task-strip button { flex: none; display: inline-flex; align-items: center; gap: 6px; max-width: 210px; padding: 3px 10px 3px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 450; background: rgba(var(--surface-rgb), 0.7); box-shadow: 0 0 0 1px var(--line); color: var(--moss); }
.task-strip button:hover { background: var(--surface); box-shadow: 0 0 0 1px var(--line-strong); }
.task-strip .strip-chip.on { background: var(--surface); box-shadow: 0 0 0 1.5px rgba(var(--ink-rgb), 0.45); }
.strip-project { font-weight: 550; flex: none; }
.strip-title { color: var(--lichen); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }

.update { margin: 8px 0; padding: 8px 12px 8px; border-radius: 12px; background: rgba(var(--surface-rgb), 0.6); box-shadow: 0 0 0 1px var(--line); }
.update.bad { box-shadow: 0 0 0 1px rgba(196, 72, 48, 0.35); }
.update-head { width: 100%; display: flex; align-items: center; gap: 7px; padding: 0; background: transparent; box-shadow: none; font-weight: 400; font-size: 12px; text-align: left; min-width: 0; }
.update-head:hover { background: transparent; box-shadow: none; }
.update-head:hover .update-title { color: var(--moss); }
.update-who { font-weight: 600; color: var(--moss); flex: none; }
.update-title { color: var(--lichen); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; }
.update-what { flex: none; color: var(--lichen); font-size: 11.5px; }
.update-go { flex: none; color: var(--faint); }
.update-body { margin-top: 4px; font-size: 13px; }
.update-body .md { font-size: 13px; line-height: 1.6; }
.update-body.clamped { max-height: 8.6em; overflow: hidden; -webkit-mask-image: linear-gradient(180deg, #000 60%, transparent); mask-image: linear-gradient(180deg, #000 60%, transparent); }
.update-more { margin: 2px 0 0 -6px; font-size: 11.5px; }
.auto-turn { display: flex; align-items: center; gap: 10px; margin: 18px 0 4px; font-size: 11px; color: var(--lichen); }
.auto-turn::before, .auto-turn::after { content: ''; flex: 1; height: 1px; background: var(--line); }
.msg.user.queued { opacity: 0.6; border: 1px dashed var(--line-strong); background: transparent; }
.queued-tag { display: block; margin-top: 2px; font-size: 10.5px; color: var(--lichen); }
.dispatch-top strong { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dispatch-meta { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--lichen); }
.history-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 12.5px; }
.history-links { display: flex; gap: 4px; }
`;

// Narrow (side bar, or a slim pane): tighter everything.
const NARROW = `
@container (max-width: 520px) {
  .chat header.bar { padding: 6px 10px 6px; }
  .chat .title, .chat .title-dd .dd-trigger { font-size: 13.5px; }
  .chat .sub { font-size: 11.5px; }
  .chat .actions { margin-top: 8px; gap: 4px; }
  .chat .actions button { padding: 3px 10px; font-size: 12px; }
  .chat main { padding: 4px 12px 10px; }
  .chat .msg { margin: 12px 0; }
  .chat .md, .chat .msg.assistant .md { font-size: 13.5px; }
  .chat .msg.user { max-width: 90%; }
  .chat footer.glass { margin: 0 8px 8px; width: auto; padding: 8px; gap: 2px; border-radius: 16px; }
  .chat footer.composer { margin: 0 8px 8px; width: auto; }
  .chat .composer-box { padding: 6px 6px 4px; border-radius: 14px; }
}
`;

export const CHAT_CSS = scope(CSS + MD_CSS + TURNS_CSS + COMPOSER_CSS, '.chat') + TURNS_MOTION + NARROW;
