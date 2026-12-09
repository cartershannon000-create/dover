import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { api, channel } from '../bridge';
import { ChatApp, selectCos, selectProject, selectRun } from '../chat';
import { mount } from '../mount';
import { REMINDERS_CSS, RemindersApp } from '../reminders';
import { CHAT_CSS } from '../styles';
import { OpenCos, OpenProject, OpenRun, WORKSPACE_CSS, WorkspaceApp } from '../workspace';

// A Meta-Harness tab: Workspace, Chat and Reminders side by side in one editor tab. Any number
// of tabs can be open; each keeps its own layout and its own conversation (saved with the tab,
// so they come back after a reload).

type PaneId = 'workspace' | 'chat' | 'reminders';
const PANES: { id: PaneId; label: string }[] = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'chat', label: 'Chat' },
  { id: 'reminders', label: 'Reminders' },
];

interface Layout {
  shown: Record<PaneId, boolean>;
  collapsed: Record<PaneId, boolean>;
  max?: PaneId;
  widths: { workspace: number; reminders: number };
}
interface Saved {
  layout?: Layout;
  chatRun?: string;
}

const DEFAULT: Layout = {
  shown: { workspace: true, chat: true, reminders: true },
  collapsed: { workspace: false, chat: false, reminders: false },
  widths: { workspace: 330, reminders: 300 },
};
const MIN_W = 220;
const MAX_W = 640;
const STACK_BELOW = 760;

const appCh = channel<{ type: 'show'; pane: PaneId }, never>('app');
const saved = (api.getState() as Saved | undefined) ?? {};

function App() {
  const [layout, setLayout] = useState<Layout>(saved.layout ?? DEFAULT);
  const chatRun = useRef(saved.chatRun);
  const box = useRef<HTMLDivElement>(null);
  const [stacked, setStacked] = useState(false);

  const persist = (l: Layout) => api.setState({ layout: l, chatRun: chatRun.current } satisfies Saved);
  const update = useCallback((f: (l: Layout) => Layout) => setLayout((prev) => {
    const next = f(prev);
    persist(next);
    return next;
  }), []);

  const show = useCallback(
    (id: PaneId) =>
      update((l) => ({ ...l, shown: { ...l.shown, [id]: true }, collapsed: { ...l.collapsed, [id]: false }, max: l.max && l.max !== id ? undefined : l.max })),
    [update],
  );

  // The extension asks for the Chat pane when it routes a task here (e.g. "Start task" on a reminder).
  useEffect(() => appCh.listen((m) => m.type === 'show' && show(m.pane)), [show]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setStacked(e.contentRect.width < STACK_BELOW));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const openRun = useCallback(
    (runId: string) => {
      selectRun(runId);
      show('chat');
    },
    [show],
  );

  const openProject = useCallback(
    (projectId: string) => {
      selectProject(projectId);
      show('chat');
    },
    [show],
  );

  const openCos = useCallback(() => {
    selectCos();
    show('chat');
  }, [show]);

  const visible = PANES.filter((p) => layout.shown[p.id] && (!layout.max || layout.max === p.id));
  const expanded = visible.filter((p) => !layout.collapsed[p.id]);
  // One pane takes the leftover space: Chat when it's open, otherwise the last open pane.
  const grow = layout.max ?? (expanded.some((p) => p.id === 'chat') ? 'chat' : expanded[expanded.length - 1]?.id);

  const content: Record<PaneId, ReactNode> = {
    workspace: <WorkspaceApp />,
    chat: (
      <ChatApp
        docked
        savedRunId={saved.chatRun}
        onRunChange={(id) => {
          chatRun.current = id;
          persist(layout);
        }}
      />
    ),
    reminders: <RemindersApp />,
  };

  const startResize = (id: 'workspace' | 'reminders', dir: 1 | -1) => (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = layout.widths[id];
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const w = Math.max(MIN_W, Math.min(MAX_W, startW + dir * (ev.clientX - startX)));
      setLayout((l) => ({ ...l, widths: { ...l.widths, [id]: w } }));
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      setLayout((l) => (persist(l), l));
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  return (
    <OpenRun.Provider value={openRun}>
      <OpenProject.Provider value={openProject}>
      <OpenCos.Provider value={openCos}>
      <div className="app">
        <header className="app-bar">
          <span className="wordmark">Meta-Harness</span>
          <div className="toggles" role="group" aria-label="Show panes">
            {PANES.map((p) => (
              <button
                key={p.id}
                aria-pressed={layout.shown[p.id]}
                title={layout.shown[p.id] ? `Hide ${p.label}` : `Show ${p.label}`}
                onClick={() =>
                  layout.shown[p.id] ? update((l) => ({ ...l, shown: { ...l.shown, [p.id]: false }, max: l.max === p.id ? undefined : l.max })) : show(p.id)
                }
              >
                {p.label}
              </button>
            ))}
          </div>
          {layout.max && (
            <button className="quiet restore" onClick={() => update((l) => ({ ...l, max: undefined }))}>
              Show all panes
            </button>
          )}
        </header>

        <div ref={box} className={`panes ${stacked ? 'rows' : 'cols'}`}>
          {visible.length === 0 && <p className="none muted">Every pane is hidden. Turn one back on above.</p>}
          {PANES.map((p) => {
            const isVisible = visible.some((v) => v.id === p.id);
            const collapsed = layout.collapsed[p.id] && !layout.max;
            const isGrow = grow === p.id;
            const fixedW = !stacked && !isGrow && !collapsed && p.id !== 'chat' ? layout.widths[p.id as 'workspace' | 'reminders'] : undefined;
            const idx = visible.findIndex((v) => v.id === p.id);
            const next = visible[idx + 1];
            // Drag handle after this pane when one side of it has a fixed width.
            const handle =
              !stacked && isVisible && next && !collapsed && !layout.collapsed[next.id]
                ? p.id === 'workspace' && !isGrow
                  ? startResize('workspace', 1)
                  : next.id === 'reminders' && grow !== 'reminders'
                    ? startResize('reminders', -1)
                    : undefined
                : undefined;
            return (
              <Pane
                key={p.id}
                id={p.id}
                label={p.label}
                hidden={!isVisible}
                collapsed={collapsed}
                grow={isGrow}
                width={fixedW}
                maxed={layout.max === p.id}
                stacked={stacked}
                onCollapse={() => update((l) => ({ ...l, collapsed: { ...l.collapsed, [p.id]: !l.collapsed[p.id] } }))}
                onMax={() => update((l) => ({ ...l, max: l.max === p.id ? undefined : p.id, collapsed: { ...l.collapsed, [p.id]: false } }))}
                onClose={() => update((l) => ({ ...l, shown: { ...l.shown, [p.id]: false }, max: l.max === p.id ? undefined : l.max }))}
                after={handle && <div className="resize" role="separator" aria-orientation="vertical" aria-label="Resize panes" onPointerDown={handle} />}
              >
                {content[p.id]}
              </Pane>
            );
          })}
        </div>
      </div>
      </OpenCos.Provider>
      </OpenProject.Provider>
    </OpenRun.Provider>
  );
}

function Pane(props: {
  id: PaneId;
  label: string;
  hidden: boolean;
  collapsed: boolean;
  grow: boolean;
  width?: number;
  maxed: boolean;
  stacked: boolean;
  onCollapse: () => void;
  onMax: () => void;
  onClose: () => void;
  after?: ReactNode;
  children: ReactNode;
}) {
  const { id, label, hidden, collapsed, grow, width, maxed, stacked } = props;
  const rail = collapsed && !stacked;
  return (
    <>
      <section
        className={`pane glass p-${id} ${collapsed ? 'collapsed' : ''} ${rail ? 'rail' : ''} ${grow ? 'grow' : ''}`}
        hidden={hidden}
        style={width ? { flex: `0 1 ${width}px` } : undefined}
        aria-label={label}
      >
        {rail ? (
          <button className="rail-btn" title={`Expand ${label}`} aria-label={`Expand ${label}`} onClick={props.onCollapse}>
            <span>{label}</span>
          </button>
        ) : (
          <div className="pane-head">
            <button className="pane-title" aria-expanded={!collapsed} title={collapsed ? `Expand ${label}` : `Collapse ${label}`} onClick={props.onCollapse}>
              <span className="chev" aria-hidden="true">
                {collapsed ? '▸' : '▾'}
              </span>
              {label}
            </button>
            <div className="pane-tools">
              <button className="quiet" title={maxed ? 'Show the other panes' : `Give ${label} the whole tab`} aria-label={maxed ? 'Restore' : `Maximize ${label}`} onClick={props.onMax}>
                {maxed ? '⤡' : '⤢'}
              </button>
              <button className="quiet" title={`Hide ${label}`} aria-label={`Hide ${label}`} onClick={props.onClose}>
                ✕
              </button>
            </div>
          </div>
        )}
        {/* Stays mounted while collapsed so drafts and scroll position survive. */}
        <div className="pane-body" hidden={collapsed}>
          {props.children}
        </div>
      </section>
      {!hidden && props.after}
    </>
  );
}

const APP_CSS = `
html, body, #root { height: 100%; }
body { overflow: hidden; min-height: 0; }
.app { height: 100%; display: flex; flex-direction: column; }
.app-bar { flex: none; display: flex; align-items: center; gap: 14px; padding: 10px 14px 8px; }
.wordmark { font-family: var(--serif); font-size: 17px; font-weight: 500; letter-spacing: -0.01em; color: var(--moss); }
.toggles { display: inline-flex; gap: 2px; padding: 2px; border-radius: 999px; background: rgba(47, 107, 79, 0.07); border: 1px solid var(--line); }
.toggles button { border: none; background: transparent; padding: 3px 12px; font-size: 12px; color: var(--lichen); }
.toggles button[aria-pressed="true"] { background: var(--pane-strong); color: var(--moss); box-shadow: 0 1px 2px rgba(29, 42, 35, 0.08), inset 0 1px 0 var(--dew); }
.toggles button:hover { background: rgba(255, 255, 255, 0.6); }
.restore { margin-left: auto; font-size: 12px; }

.panes { flex: 1; min-height: 0; display: flex; gap: 8px; padding: 0 10px 10px; }
.panes.cols { flex-direction: row; }
.panes.rows { flex-direction: column; gap: 8px; overflow-y: auto; }
.none { margin: 24px auto; }

.pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; padding: 0; }
.pane[hidden] { display: none; }
.panes.cols .pane.grow { flex: 1; min-width: 300px; }
.panes.cols .pane:not(.grow):not(.rail) { flex: none; min-width: 220px; }
.panes.rows .pane:not(.collapsed) { flex: 1 0 280px; }
.panes.rows .pane.grow:not(.collapsed) { flex: 2 0 360px; }
.panes.rows .pane.collapsed { flex: none; }

.pane-head { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 6px 6px 4px 10px; border-bottom: 1px solid var(--line); }
.pane.collapsed .pane-head { border-bottom: none; }
.pane-title { border: none; background: transparent; padding: 2px 6px 2px 2px; font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--lichen); display: inline-flex; align-items: center; gap: 6px; }
.pane-title:hover { background: transparent; color: var(--moss); }
.chev { font-size: 10px; width: 10px; }
.pane-tools { display: flex; gap: 0; opacity: 0.55; transition: opacity 0.15s; }
.pane:hover .pane-tools, .pane-tools:focus-within { opacity: 1; }
.pane-tools button { padding: 1px 8px; font-size: 12px; }
.pane-body { flex: 1; min-height: 0; overflow-y: auto; position: relative; }
.pane-body[hidden] { display: none; }
.p-chat .pane-body { overflow: hidden; }

.pane.rail { width: 34px; flex: none; }
.rail-btn { height: 100%; width: 100%; border: none; border-radius: 0; background: transparent; padding: 12px 0; display: flex; justify-content: center; }
.rail-btn span { writing-mode: vertical-rl; font-size: 10.5px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--lichen); }
.rail-btn:hover { background: rgba(255, 255, 255, 0.5); }
.rail-btn:hover span { color: var(--moss); }

.resize { flex: none; width: 8px; margin: 0 -8px; cursor: col-resize; position: relative; z-index: 2; }
.resize::after { content: ""; position: absolute; top: 40%; bottom: 40%; left: 3px; width: 2px; border-radius: 2px; background: transparent; transition: background 0.15s; }
.resize:hover::after { background: rgba(47, 107, 79, 0.35); }

/* Panes are glass cards already; the panes' own pages sit inside without a second field. */
.pane .ws, .pane .rm { max-width: none; }
.pane .chat header.glass { margin-top: 8px; }
`;

mount(<App />, WORKSPACE_CSS + CHAT_CSS + REMINDERS_CSS + APP_CSS, true);
