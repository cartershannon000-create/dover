import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Dropdown, type DropGroup } from './menu';

// The message box, laid out like Claude's in VS Code: a slim box that grows as you type, with a
// tool row under it: + (add files), / (commands), the model, and Send (Stop while the agent works).
// Enter sends; Shift+Enter is a new line. Typing "/" at the start opens the command menu.
// Styles: COMPOSER_CSS (scoped by the chat).

export interface Command {
  key: string;
  label: string;
  hint?: string;
  /** Menu section, e.g. "Task" or "Claude Code". */
  group: string;
  /** Run at once (an action), or leave undefined to insert `insert` into the box (an agent slash command). */
  run?: () => void;
  insert?: string;
}

export interface ModelPick {
  value: string;
  /** What '' (the CLI's default) is called here. */
  defaultLabel?: string;
  models: { id: string; label: string }[];
  onChange: (model: string) => void;
}

export function Composer({
  value,
  onChange,
  onSend,
  canSend,
  busy,
  onStop,
  placeholder,
  disabled,
  commands = [],
  model,
  onAddFiles,
  listenPicked,
  notice,
  voice,
}: {
  value: string;
  onChange: (v: string) => void;
  /** Called with the full message (mentioned files last, as @paths). */
  onSend: (text: string) => void;
  canSend: boolean;
  busy?: boolean;
  onStop?: () => void;
  placeholder: string;
  disabled?: boolean;
  commands?: Command[];
  model?: ModelPick;
  onAddFiles?: () => void;
  /** Subscribes to files picked after onAddFiles; returns an unsubscribe. */
  listenPicked?: (fn: (paths: string[]) => void) => () => void;
  notice?: ReactNode;
  /** Voice mode (D32): replies read aloud; the hint says how to dictate. */
  voice?: { on: boolean; speaking: boolean; toggle: () => void; stop: () => void };
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [forced, setForced] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);

  useEffect(() => listenPicked?.((paths) => setFiles((f) => [...f, ...paths.filter((p) => !f.includes(p))])), [listenPicked]);

  // Grow with the text, up to a limit; then scroll.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [value]);

  const slash = /^\/(\S*)$/.exec(value);
  const query = forced ? '' : slash?.[1]?.toLowerCase();
  const shown = useMemo(
    () => (query === undefined || dismissed ? [] : commands.filter((c) => !query || c.key.toLowerCase().includes(query) || c.label.toLowerCase().includes(query))),
    [commands, query, dismissed],
  );
  const menuOpen = shown.length > 0;
  useEffect(() => setActive(0), [query, forced]);
  useEffect(() => {
    if (!value.startsWith('/')) setDismissed(false);
  }, [value]);

  const choose = (c: Command) => {
    setForced(false);
    if (c.run) {
      if (slash) onChange('');
      c.run();
    } else if (c.insert) {
      onChange(slash || !value ? `${c.insert} ` : `${c.insert} ${value}`);
    }
    box.current?.focus();
  };

  const send = () => {
    if (!canSend || !value.trim()) return;
    onSend(files.length ? `${value.trim()}\n\n${files.map((f) => `@${f}`).join(' ')}` : value.trim());
    setFiles([]);
  };

  const groups = useMemo(() => {
    const m = new Map<string, Command[]>();
    for (const c of shown) m.set(c.group, [...(m.get(c.group) ?? []), c]);
    return [...m.entries()];
  }, [shown]);

  return (
    <footer className="composer">
      {menuOpen && (
        <div className="slash-menu" role="listbox" aria-label="Commands">
          {groups.map(([g, list]) => (
            <div key={g} className="slash-group">
              <div className="slash-head">{g}</div>
              {list.map((c) => {
                const i = shown.indexOf(c);
                return (
                  <button
                    key={c.key}
                    type="button"
                    role="option"
                    aria-selected={i === active}
                    className={`slash-item ${i === active ? 'on' : ''}`}
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(c)}
                  >
                    <span className="slash-label">{c.label}</span>
                    {c.hint && <span className="slash-hint">{c.hint}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
      <div className="composer-box">
        {files.length > 0 && (
          <div className="file-chips">
            {files.map((f) => (
              <span key={f} className="file-chip" title={f}>
                <span className="file-at">@</span>
                {f.split('/').pop()}
                <button type="button" className="file-x" aria-label={`Remove ${f}`} onClick={() => setFiles((all) => all.filter((x) => x !== f))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={box}
          rows={1}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => {
            setForced(false);
            onChange(e.target.value);
          }}
          onBlur={() => setForced(false)}
          onKeyDown={(e) => {
            if (menuOpen) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length);
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                choose(shown[active] ?? shown[0]);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setForced(false);
                setDismissed(true);
                return;
              }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="composer-tools">
          {onAddFiles && (
            <button type="button" className="tool-btn" title="Add files to the message" aria-label="Add files" disabled={disabled} onClick={onAddFiles}>
              <Icon d="M8 3v10M3 8h10" />
            </button>
          )}
          {commands.length > 0 && (
            <button
              type="button"
              className={`tool-btn ${menuOpen ? 'on' : ''}`}
              title="Commands (type / )"
              aria-label="Commands"
              aria-expanded={menuOpen}
              disabled={disabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setDismissed(false);
                setForced((f) => !f);
                box.current?.focus();
              }}
            >
              <span className="slash-glyph" aria-hidden="true">
                /
              </span>
            </button>
          )}
          {voice && (
            <button
              type="button"
              className={`tool-btn voice ${voice.on ? 'on' : ''} ${voice.speaking ? 'speaking' : ''}`}
              title={voice.speaking ? 'Stop reading aloud' : voice.on ? 'Voice mode is on: replies are read aloud. Click to turn it off' : 'Voice mode: read replies aloud, and dictate your messages'}
              aria-label="Voice mode"
              aria-pressed={voice.on}
              disabled={disabled}
              onClick={() => {
                if (voice.speaking) return voice.stop();
                voice.toggle();
                box.current?.focus();
              }}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <path d="M2.5 6.5v3M5 4.5v7M7.75 2.5v11M10.5 5v6M13.25 7v2" />
              </svg>
            </button>
          )}
          {(notice || voice?.speaking) && <span className="composer-notice">{notice ?? 'Reading aloud…'}</span>}
          <span className="composer-spacer" />
          {model && <ModelMenu pick={model} disabled={disabled} />}
          {/* Busy: Stop, unless there's text to send and sending is allowed (it then waits its turn). */}
          {busy && onStop && !(canSend && value.trim()) ? (
            <button type="button" className="primary send stop" aria-label="Stop" title="Stop the agent (it keeps its work so far)" onClick={onStop}>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" rx="2" fill="currentColor" /></svg>
            </button>
          ) : (
            <button type="button" className="primary send" aria-label="Send" title={busy ? 'Send when it finishes (Enter) · new line: Shift+Enter' : 'Send (Enter) · new line: Shift+Enter'} disabled={!canSend || !value.trim()} onClick={send}>
              <Icon d="M8 13V3.5M3.75 7.5 8 3.25l4.25 4.25" w={1.8} />
            </button>
          )}
        </div>
      </div>
    </footer>
  );
}

function Icon({ d, w = 1.5 }: { d: string; w?: number }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function ModelMenu({ pick, disabled }: { pick: ModelPick; disabled?: boolean }) {
  const [custom, setCustom] = useState('');
  const label = (id: string) => pick.models.find((m) => m.id === id)?.label ?? id;
  const groups: DropGroup[] = [
    {
      key: 'models',
      heading: 'Model',
      items: [
        { key: '', label: pick.defaultLabel ?? 'Default', hint: 'The CLI’s own choice', selected: !pick.value, onSelect: () => pick.onChange('') },
        ...pick.models.map((m) => ({ key: m.id, label: m.label, selected: pick.value === m.id, onSelect: () => pick.onChange(m.id) })),
        ...(pick.value && !pick.models.some((m) => m.id === pick.value) ? [{ key: pick.value, label: pick.value, selected: true, onSelect: () => undefined }] : []),
      ],
    },
  ];
  if (disabled) return <span className="model-static">{pick.value ? label(pick.value) : (pick.defaultLabel ?? 'Default')}</span>;
  return (
    <Dropdown
      label="Model"
      className="model-dd up"
      value={pick.value ? label(pick.value) : (pick.defaultLabel ?? 'Default')}
      groups={groups}
      extra={(close) => (
        <input
          className="mono small-input"
          placeholder="Other model… ↵"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && custom.trim()) {
              pick.onChange(custom.trim());
              setCustom('');
              close();
            }
          }}
        />
      )}
    />
  );
}

export const COMPOSER_CSS = `
footer.composer { flex: none; position: relative; width: calc(100% - 24px); max-width: 720px; margin: 0 auto 12px; }
.composer-box { display: flex; flex-direction: column; gap: 2px; padding: 8px 8px 6px; border-radius: 16px; background: var(--surface); border: 1px solid rgba(var(--ink-rgb), 0.08); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 10px 28px -18px rgba(0, 0, 0, 0.28); transition: border-color 0.12s, box-shadow 0.12s; }
.composer-box:focus-within { border-color: rgba(var(--ink-rgb), 0.2); }
.composer-box textarea { min-height: 22px; max-height: 220px; border: none; background: transparent; padding: 3px 6px; resize: none; font-size: 13.5px; line-height: 1.5; box-shadow: none; overflow-y: auto; }
.composer-box textarea:focus, .composer-box textarea:focus-visible { background: transparent; outline: none; box-shadow: none; }
.composer-tools { display: flex; align-items: center; gap: 2px; min-width: 0; }
.composer-spacer { flex: 1; }
.tool-btn.voice.on { color: var(--live); }
.tool-btn.voice.speaking svg { animation: mh-pulse 1.2s ease-in-out infinite; }
.composer-notice { font-size: 11.5px; color: var(--lichen); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-left: 4px; }
.tool-btn { flex: none; width: 28px; height: 28px; padding: 0; display: grid; place-items: center; border-radius: 8px; background: transparent; box-shadow: none; color: var(--lichen); }
.tool-btn:hover:not(:disabled), .tool-btn.on { background: rgba(var(--ink-rgb), 0.055); color: var(--moss); box-shadow: none; }
.slash-glyph { font-family: var(--mono); font-size: 13px; font-weight: 500; line-height: 1; }
.send { width: 28px; height: 28px; padding: 0; border-radius: 50%; display: grid; place-items: center; flex: none; margin-left: 4px; }
.send:disabled { opacity: 1; background: var(--g4); border-color: var(--g4); color: #fff; }
.model-dd .dd-trigger { background: transparent; box-shadow: none; padding: 3px 8px; font-size: 12px; color: var(--lichen); font-weight: 450; border-radius: 8px; }
.model-dd .dd-trigger:hover { background: rgba(var(--ink-rgb), 0.055); color: var(--moss); }
.dd.up .dd-menu { top: auto; bottom: calc(100% + 8px); }
.model-static { font-size: 12px; color: var(--faint); padding: 0 8px; }
.file-chips { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 2px 4px; }
.file-chip { display: inline-flex; align-items: center; gap: 3px; max-width: 220px; padding: 2px 4px 2px 8px; border-radius: 7px; background: rgba(var(--ink-rgb), 0.05); font-size: 12px; color: var(--moss); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.file-at { color: var(--faint); font-family: var(--mono); }
.file-x { width: 18px; height: 18px; padding: 0; border-radius: 5px; background: transparent; box-shadow: none; color: var(--lichen); font-size: 13px; line-height: 1; }
.file-x:hover { background: rgba(var(--ink-rgb), 0.07); box-shadow: none; }
.slash-menu { position: absolute; left: 0; right: 0; bottom: calc(100% + 6px); z-index: 40; max-height: 300px; overflow-y: auto; padding: 6px; border-radius: 14px; border: 1px solid rgba(var(--ink-rgb), 0.06); background: rgba(var(--menu-rgb), 0.98); box-shadow: 0 2px 6px rgba(0, 0, 0, 0.05), 0 18px 40px -12px rgba(0, 0, 0, 0.25); }
.slash-group + .slash-group { border-top: 1px solid var(--line); margin-top: 4px; padding-top: 4px; }
.slash-head { font-size: 11.5px; color: var(--faint); padding: 4px 10px 2px; }
.slash-item { width: 100%; display: flex; align-items: baseline; gap: 10px; text-align: left; padding: 6px 10px; border-radius: 9px; background: transparent; box-shadow: none; font-weight: 400; color: var(--moss); }
.slash-item.on, .slash-item:hover { background: rgba(var(--ink-rgb), 0.05); box-shadow: none; }
.slash-label { flex: none; font-size: 12.5px; }
.slash-hint { min-width: 0; font-size: 11.5px; color: var(--lichen); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;
