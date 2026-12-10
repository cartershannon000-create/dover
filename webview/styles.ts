import { scope } from './bridge';

// Chat: one conversation with one agent, in the shared glass language (glass.ts). The pane
// scrolls on its own (header and composer stay put), so it works as a whole page, a side-bar
// section or one pane of a Meta-Harness tab; narrow widths tighten via a container query.
const CSS = `
.chat { height: 100%; display: flex; flex-direction: column; font-size: 13.5px; container-type: inline-size; position: relative; }
header.glass { flex: none; z-index: 3; margin: 10px auto 0; max-width: 860px; width: calc(100% - 24px); padding: 14px 18px 12px; background: var(--pane-strong); }
.title { font-family: var(--display); font-size: 21px; font-weight: 400; line-height: 1.25; letter-spacing: -0.015em; }
.packet { font-family: var(--mono); font-size: 12px; color: var(--lichen); margin-right: 6px; vertical-align: 2px; }
.sub { color: var(--lichen); margin-top: 3px; font-size: 12px; }
.sub code { font-family: var(--mono); font-size: 11.5px; background: rgba(var(--ink-rgb), 0.05); padding: 1px 6px; border-radius: 6px; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 12px; }
.status { display: inline-flex; align-items: center; gap: 7px; font-weight: 500; font-size: 12px; margin-right: 6px; }
.debug { margin-left: auto; color: var(--lichen); font-size: 11.5px; display: flex; gap: 5px; align-items: center; cursor: pointer; }
.debug input { width: auto; }
header .notice { margin-top: 10px; cursor: pointer; }

main { flex: 1; min-height: 0; overflow-y: auto; padding: 8px 24px 16px; }
.thread { max-width: 860px; margin: 0 auto; }
.msg { margin: 14px 0; line-height: 1.6; white-space: pre-wrap; word-wrap: break-word; }
.msg.assistant { padding: 2px 2px; }
.msg.user { margin-left: auto; max-width: 78%; width: fit-content; padding: 10px 14px; border-radius: 16px 16px 4px 16px; background: #fff; box-shadow: var(--chip-shadow); }
.msg.system { text-align: center; color: var(--lichen); font-size: 12px; margin: 16px 0; }
.msg.error { padding: 10px 14px; border-radius: 12px; color: #8a3b27; background: rgba(180, 85, 61, 0.08); border: 1px solid rgba(180, 85, 61, 0.22); }
.msg pre, .tool pre { font-family: var(--mono); font-size: 12px; background: var(--paper-hi); border: 1px solid var(--line); padding: 10px 12px; border-radius: 10px; overflow-x: auto; white-space: pre; }
code { font-family: var(--mono); font-size: 0.92em; background: rgba(var(--ink-rgb), 0.05); padding: 1px 5px; border-radius: 5px; }

.tool { margin: 3px 0; border-radius: 10px; }
.tool summary { cursor: pointer; display: flex; gap: 9px; align-items: baseline; padding: 4px 8px; border-radius: 10px; color: var(--lichen); list-style: none; }
.tool summary::-webkit-details-marker { display: none; }
.tool summary:hover { background: rgba(255, 255, 255, 0.55); }
.tool[open] { background: rgba(255, 255, 255, 0.4); padding-bottom: 6px; }
.tool[open] pre { margin: 6px 8px 0; }
.tool .name { color: var(--moss); font-weight: 500; font-size: 12px; }
.tool .hint { font-family: var(--mono); font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tool .icon { width: 12px; text-align: center; }
.tool.ok .icon { color: var(--live); }
.tool.fail .icon { color: var(--fault); }
.tool.pending .icon { color: var(--waiting); }
.tool .output { max-height: 320px; overflow: auto; }
.usage { color: var(--lichen); font-size: 11px; text-align: right; margin: 2px 0 14px; font-family: var(--mono); }
.working { display: flex; align-items: center; gap: 8px; color: var(--live); font-weight: 500; font-size: 12px; margin: 14px 0; }
.debugline { color: var(--lichen); font-family: var(--mono); font-size: 11px; margin: 2px 0; white-space: pre-wrap; }

footer.glass { flex: none; margin: 0 auto 12px; width: calc(100% - 24px); max-width: 860px; display: flex; flex-direction: column; gap: 4px; padding: 10px 10px 10px; background: linear-gradient(180deg, rgba(255, 255, 255, 0.9), rgba(255, 255, 255, 0.72)); border-radius: 20px; }
.composer-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 2px 0 6px; }
.composer-hint { font-size: 11.5px; color: var(--faint); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.send { width: 34px; height: 34px; padding: 0; border-radius: 50%; font-size: 17px; line-height: 1; display: grid; place-items: center; flex: none; }
footer textarea { min-height: 56px; max-height: 220px; border: none; background: transparent; padding: 6px 8px; resize: none; }
footer textarea:focus { background: transparent; }
footer textarea:focus-visible { outline: none; }
footer:focus-within { box-shadow: inset 0 1px 0 var(--dew), 0 0 0 1px rgba(0, 0, 0, 0.08), 0 20px 44px -26px rgba(0, 0, 0, 0.32); }
footer button:not(.send) { padding: 7px 18px; }
.empty { padding: 24px; color: var(--lichen); }

.docked-top { display: flex; gap: 4px; align-items: center; }
.picker { flex: 1; min-width: 0; font-family: var(--display); font-size: 15px; font-weight: 400; border: none; background: transparent; padding: 4px 4px; color: var(--moss); text-overflow: ellipsis; }
.picker:hover { background: rgba(255, 255, 255, 0.5); }
.docked-empty { padding: 18px 16px; color: var(--lichen); line-height: 1.5; }
.docked-empty .picker { margin-top: 8px; width: 100%; border: 1px solid var(--line); background: rgba(255, 255, 255, 0.6); }

.facts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.fact { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; padding: 3px 10px; border-radius: 999px; background: rgba(255, 255, 255, 0.6); border: 1px solid var(--line); color: var(--moss); }
.fact code { padding: 0 5px; }
.warn { color: var(--waiting); font-weight: 500; }
.small-line { font-size: 12px; margin: 14px 0 4px; }
.pv-section { margin: 18px 0; }
.pv-section h3 { font-family: var(--sans); font-size: 12px; font-weight: 500; color: var(--lichen); margin: 0 0 8px; }
.pv-runs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.pv-run { width: 100%; display: flex; align-items: center; gap: 9px; text-align: left; border: none; border-radius: 10px; background: transparent; padding: 7px 8px; font-weight: 400; }
.pv-run:hover { background: rgba(255, 255, 255, 0.65); }
.pv-title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
.notes { padding: 4px 16px 8px; border-radius: 14px; background: rgba(255, 255, 255, 0.5); border: 1px solid var(--line); line-height: 1.55; }
.notes h4 { font-family: var(--display); font-size: 16px; font-weight: 400; letter-spacing: -0.01em; margin: 14px 0 4px; }
.notes h5 { font-size: 12.5px; font-weight: 600; margin: 12px 0 2px; }
.notes ul { margin: 4px 0 8px; padding-left: 20px; }
.notes p { margin: 6px 0; }
.pv-history { list-style: none; margin: 0; padding: 0; }
.result { width: 100%; display: flex; flex-direction: column; gap: 3px; text-align: left; border: none; border-bottom: 1px solid var(--line); border-radius: 0; background: transparent; padding: 8px 8px; font-weight: 400; }
.result:hover { background: rgba(255, 255, 255, 0.65); border-radius: 10px; }
.result-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.result-head strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.result-when { flex: none; font-size: 11.5px; }
.result-summary { font-size: 12.5px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.msg.assistant > p { margin: 0 0 8px; }
.msg.assistant > p:last-child, .msg.assistant > ul:last-child, .msg.assistant > pre:last-child { margin-bottom: 0; }
.msg.assistant > ul { margin: 0 0 8px; padding-left: 20px; }
.msg.assistant > ul li { margin: 2px 0; }
.msg.assistant > h4, .msg.assistant > h5 { margin: 10px 0 4px; font-family: var(--display); font-weight: 500; }
.md-table { overflow-x: auto; margin: 0 0 8px; }
.md-table table { border-collapse: collapse; font-size: 12.5px; }
.md-table th, .md-table td { text-align: left; padding: 4px 10px 4px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
.md-table th { font-weight: 500; color: var(--lichen); font-size: 11.5px; }
.approval { flex: none; margin: 0 0 8px; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; max-height: 45%; overflow: auto; background: rgba(255, 255, 255, 0.9); box-shadow: inset 0 1px 0 var(--dew), 0 0 0 1px rgba(181, 112, 42, 0.28), 0 18px 40px -24px rgba(0, 0, 0, 0.35); }
.ap-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ap-badge { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 500; color: var(--waiting); }
.ap-tool { font-weight: 500; }
.ap-target { font-size: 11.5px; overflow-wrap: anywhere; color: var(--lichen); }
.ap-code { margin: 0; font-size: 11.5px; max-height: 220px; overflow: auto; white-space: pre-wrap; padding: 8px 10px; border-radius: 10px; background: rgba(0, 0, 0, 0.035); }
.ap-diff .del { color: var(--fault); }
.ap-diff .add { color: var(--live); }
.ap-actions, .ap-deny { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.ap-deny input { flex: 1 1 180px; min-width: 0; }
.danger-btn { background: var(--fault); border-color: var(--fault); color: #fff; }
.cos-intro { margin: 8px 4px; font-size: 13px; line-height: 1.55; }
.cos-intro p { margin: 0 0 8px; }
.cos-step { font-size: 12.5px; color: var(--lichen); margin: 2px 0; padding: 2px 4px; }
.cos-step summary { cursor: pointer; list-style: none; }
.cos-step summary::-webkit-details-marker { display: none; }
.cos-step .icon { display: inline-block; width: 14px; color: var(--live); }
.cos-step pre { font-size: 11.5px; max-height: 220px; overflow: auto; }
.cos-step.warn { color: var(--waiting); }
.dispatch { width: 100%; display: flex; flex-direction: column; align-items: flex-start; gap: 3px; text-align: left; padding: 10px 12px; margin: 6px 0; border-radius: 14px; font-weight: 400; background: #fff; border: none; box-shadow: var(--chip-shadow); }
.dispatch:hover { background: var(--pane-strong); }
.dispatch-top { display: flex; align-items: baseline; gap: 8px; min-width: 0; max-width: 100%; }
.dispatch-top strong { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dispatch-meta { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--lichen); }
.history-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 12.5px; }
.history-links { display: flex; gap: 4px; }
`;

// Narrow (side bar, or a slim pane): tighter everything.
const NARROW = `
@container (max-width: 520px) {
  .chat header.glass { margin: 6px 8px 0; width: auto; padding: 8px 10px 10px; }
  .chat .title { font-size: 16px; }
  .chat .sub { margin-top: 6px; font-size: 11.5px; }
  .chat .actions { margin-top: 8px; gap: 4px; }
  .chat .actions button { padding: 3px 10px; font-size: 12px; }
  .chat main { padding: 4px 12px 10px; }
  .chat .msg { margin: 10px 0; font-size: 13px; }
  .chat .msg.user { max-width: 90%; }
  .chat footer.glass { margin: 0 8px 8px; width: auto; padding: 8px; gap: 2px; border-radius: 16px; }
  .chat footer textarea { min-height: 42px; padding: 4px 6px; }
  .chat footer button:not(.send) { padding: 6px 12px; }
  .chat .send { width: 30px; height: 30px; font-size: 15px; }
}
`;

export const CHAT_CSS = scope(CSS, '.chat') + NARROW;
