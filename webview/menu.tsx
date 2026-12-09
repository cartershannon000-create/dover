import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentKind } from '../src/core/types';
import type { AgentInfo } from '../src/ui/workspaceView';

// A compact dropdown: a white chip trigger ("● Claude Code · Opus ⌄") that opens a white card of
// roomy rows under it, each with an optional coloured badge (after Legora's menus). Used instead of tile grids and native selects wherever a form picks one value.
// Styles live in glass.ts (.dd-*).

export interface DropItem {
  key: string;
  label: ReactNode;
  hint?: ReactNode;
  /** A small badge before the label (see AgentIcon). */
  icon?: ReactNode;
  selected?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}
export interface DropGroup {
  key: string;
  heading?: ReactNode;
  icon?: ReactNode;
  note?: ReactNode;
  items: DropItem[];
}

export function Dropdown({
  label,
  value,
  sub,
  icon,
  groups,
  extra,
  align = 'right',
  className = '',
}: {
  /** Accessible name of the trigger, e.g. "Agent and model". */
  label: string;
  value: ReactNode;
  /** Muted text after the value, e.g. the model. */
  sub?: ReactNode;
  icon?: ReactNode;
  groups: DropGroup[];
  /** Shown under the items while open (e.g. a free-text model box). */
  extra?: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = Array.from(box.current?.querySelectorAll<HTMLButtonElement>('.dd-item:not(:disabled)') ?? []);
        if (!items.length) return;
        e.preventDefault();
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
        items[at < 0 ? 0 : next].focus();
      }
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key, true);
    // Focus the selected item (or the first) so arrows and Enter work at once.
    requestAnimationFrame(() => {
      const el = box.current?.querySelector<HTMLButtonElement>('.dd-item[aria-checked="true"]:not(:disabled)') ?? box.current?.querySelector<HTMLButtonElement>('.dd-item:not(:disabled)');
      el?.focus();
    });
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key, true);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div className={`dd ${align} ${className}`} ref={box}>
      <button ref={trigger} type="button" className="dd-trigger" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="dd-value">
          {icon}
          <span>{value}</span>
          {sub ? <span className="dd-sub">{sub}</span> : null}
        </span>
        <span className="dd-chev" aria-hidden="true" />
      </button>
      {open && (
        <div className="dd-menu" role="menu" aria-label={label}>
          {groups.map((g) => (
            <div className="dd-group" key={g.key} role="group">
              {g.heading && (
                <div className="dd-heading">
                  <span className={g.icon ? 'dd-head-main' : ''}>
                    {g.icon}
                    {g.heading}
                  </span>
                  {g.note && <span className="dd-note">{g.note}</span>}
                </div>
              )}
              {g.items.map((it) => (
                <button
                  key={it.key}
                  type="button"
                  role="menuitemradio"
                  aria-checked={!!it.selected}
                  className="dd-item"
                  disabled={it.disabled}
                  onClick={() => {
                    it.onSelect();
                    close();
                  }}
                >
                  {it.icon}
                  <span className="dd-text">
                    <span>{it.label}</span>
                    {it.hint && <span className="dd-hint">{it.hint}</span>}
                  </span>
                  <span className="dd-check" aria-hidden="true">
                    {it.selected ? '✓' : ''}
                  </span>
                </button>
              ))}
            </div>
          ))}
          {extra && <div className="dd-extra">{extra(close)}</div>}
        </div>
      )}
    </div>
  );
}

/** A coloured badge with the agent's initial. */
export function AgentIcon({ kind, off }: { kind: AgentKind; off?: boolean }) {
  return (
    <span className={`ico ${kind}${off ? ' off' : ''}`} aria-hidden="true">
      {kind[0].toUpperCase()}
    </span>
  );
}

/** Why an agent can't be picked, or undefined when it can. */
export function agentBlocker(a: AgentInfo): string | undefined {
  if (!a.installed) return 'Not installed';
  if (!a.verified) return 'Coming soon';
  return undefined;
}

export function modelLabel(a: AgentInfo | undefined, model: string): string {
  if (!model) return a?.defaultModel ? (a.models?.find((m) => m.id === a.defaultModel)?.label ?? a.defaultModel) : 'Default model';
  return a?.models?.find((m) => m.id === model)?.label ?? model;
}

/**
 * Agent, and optionally model, in one compact dropdown: each agent is a group, its models the
 * items. '' model = that agent's default. Agents that can't run are listed, greyed, with why.
 */
export function AgentModelMenu({
  agents,
  agent,
  model = '',
  onChange,
  withModels = true,
  align,
  label = withModels ? 'Agent and model' : 'Agent',
}: {
  agents: AgentInfo[] | null;
  agent: AgentKind;
  model?: string;
  onChange: (agent: AgentKind, model: string) => void;
  withModels?: boolean;
  align?: 'left' | 'right';
  label?: string;
}) {
  const [custom, setCustom] = useState('');
  if (!agents) return <span className="muted small">Looking for agents…</span>;
  const info = agents.find((a) => a.kind === agent);

  const groups: DropGroup[] = withModels
    ? agents.map((a) => {
        const blocked = agentBlocker(a);
        const models = a.models ?? [];
        const signIn = !blocked && a.loggedIn === false ? 'Sign in needed' : undefined;
        return {
          key: a.kind,
          heading: a.label,
          icon: <AgentIcon kind={a.kind} off={!!blocked} />,
          note: blocked ?? signIn,
          items: [
            {
              key: '',
              label: models.length ? `Default${a.defaultModel ? ` (${modelLabel(a, '')})` : ''}` : 'Default model',
              selected: agent === a.kind && !model,
              disabled: !!blocked,
              onSelect: () => onChange(a.kind, ''),
            },
            ...models.map((m) => ({ key: m.id, label: m.label, selected: agent === a.kind && model === m.id, disabled: !!blocked, onSelect: () => onChange(a.kind, m.id) })),
            ...(agent === a.kind && model && !models.some((m) => m.id === model) ? [{ key: model, label: model, selected: true, onSelect: () => undefined }] : []),
          ],
        };
      })
    : [
        {
          key: 'agents',
          items: agents.map((a) => {
            const blocked = agentBlocker(a);
            return {
              key: a.kind,
              label: a.label,
              icon: <AgentIcon kind={a.kind} off={!!blocked} />,
              hint: blocked ?? (a.loggedIn === false ? 'Sign in needed' : a.isDefault ? 'Your main agent' : undefined),
              selected: agent === a.kind,
              disabled: !!blocked,
              onSelect: () => onChange(a.kind, ''),
            };
          }),
        },
      ];

  return (
    <Dropdown
      label={label}
      align={align}
      value={info?.label ?? agent}
      icon={<AgentIcon kind={agent} />}
      sub={withModels ? modelLabel(info, model) : undefined}
      groups={groups}
      extra={
        withModels
          ? (close) => (
              <input
                className="mono small-input"
                placeholder={`Other ${info?.label ?? ''} model… ↵`}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && custom.trim()) {
                    onChange(agent, custom.trim());
                    setCustom('');
                    close();
                  }
                }}
              />
            )
          : undefined
      }
    />
  );
}
