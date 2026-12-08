import { GLASS_CSS } from './glass';

// Chat panel: one conversation with one agent, in the shared glass language (glass.ts).
export const CSS =
  GLASS_CSS +
  `
body { font-size: 13.5px; }
header.glass { position: sticky; top: 10px; z-index: 3; margin: 10px auto 0; max-width: 860px; width: calc(100% - 24px); padding: 14px 18px 12px; background: var(--pane-strong); }
.title { font-family: var(--serif); font-size: 21px; font-weight: 500; line-height: 1.2; letter-spacing: -0.01em; }
.packet { font-family: var(--mono); font-size: 12px; color: var(--lichen); margin-right: 6px; vertical-align: 2px; }
.sub { color: var(--lichen); margin-top: 3px; font-size: 12px; }
.sub code { font-family: var(--mono); font-size: 11.5px; background: rgba(47, 107, 79, 0.08); padding: 1px 6px; border-radius: 6px; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 12px; }
.status { display: inline-flex; align-items: center; gap: 7px; font-weight: 600; font-size: 12px; margin-right: 6px; }
.debug { margin-left: auto; color: var(--lichen); font-size: 11.5px; display: flex; gap: 5px; align-items: center; cursor: pointer; }
.debug input { width: auto; }
header .notice { margin-top: 10px; cursor: pointer; }

main { max-width: 860px; margin: 0 auto; padding: 18px 24px 170px; }
.msg { margin: 14px 0; line-height: 1.6; white-space: pre-wrap; word-wrap: break-word; }
.msg.assistant { padding: 2px 2px; }
.msg.user { margin-left: auto; max-width: 78%; width: fit-content; padding: 10px 14px; border-radius: 16px 16px 4px 16px; background: rgba(47, 107, 79, 0.1); border: 1px solid rgba(47, 107, 79, 0.16); }
.msg.system { text-align: center; color: var(--lichen); font-size: 12px; font-family: var(--serif); font-style: italic; margin: 16px 0; }
.msg.error { padding: 10px 14px; border-radius: 12px; color: #8a3b27; background: rgba(180, 85, 61, 0.08); border: 1px solid rgba(180, 85, 61, 0.22); }
.msg pre, .tool pre { font-family: var(--mono); font-size: 12px; background: rgba(255, 255, 255, 0.65); border: 1px solid var(--line); padding: 10px 12px; border-radius: 10px; overflow-x: auto; white-space: pre; }
code { font-family: var(--mono); font-size: 0.92em; background: rgba(47, 107, 79, 0.08); padding: 1px 5px; border-radius: 5px; }

.tool { margin: 3px 0; border-radius: 10px; }
.tool summary { cursor: pointer; display: flex; gap: 9px; align-items: baseline; padding: 4px 8px; border-radius: 10px; color: var(--lichen); list-style: none; }
.tool summary::-webkit-details-marker { display: none; }
.tool summary:hover { background: rgba(255, 255, 255, 0.55); }
.tool[open] { background: rgba(255, 255, 255, 0.4); padding-bottom: 6px; }
.tool[open] pre { margin: 6px 8px 0; }
.tool .name { color: var(--moss); font-weight: 600; font-size: 12px; }
.tool .hint { font-family: var(--mono); font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tool .icon { width: 12px; text-align: center; }
.tool.ok .icon { color: var(--live); }
.tool.fail .icon { color: var(--fault); }
.tool.pending .icon { color: var(--waiting); }
.tool .output { max-height: 320px; overflow: auto; }
.usage { color: var(--lichen); font-size: 11px; text-align: right; margin: 2px 0 14px; font-family: var(--mono); }
.working { display: flex; align-items: center; gap: 8px; color: var(--live); font-weight: 600; font-size: 12px; margin: 14px 0; }
.debugline { color: var(--lichen); font-family: var(--mono); font-size: 11px; margin: 2px 0; white-space: pre-wrap; }

footer.glass { position: fixed; bottom: 14px; left: 50%; transform: translateX(-50%); width: calc(100% - 24px); max-width: 860px; display: flex; gap: 10px; align-items: flex-end; padding: 10px; background: var(--pane-strong); border-radius: 18px; }
footer textarea { flex: 1; min-height: 46px; max-height: 220px; border: none; background: transparent; padding: 8px 10px; }
footer textarea:focus-visible { outline: none; }
footer:focus-within { border-color: rgba(47, 107, 79, 0.4); }
footer button { padding: 7px 18px; }
.empty { padding: 24px; color: var(--lichen); }
`;
