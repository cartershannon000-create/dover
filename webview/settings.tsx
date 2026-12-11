import { useEffect, useState, type ReactNode } from 'react';
import type { AgentKind } from '../src/core/types';
import type { AgentInfo, SettingKey, SettingsView, WorkspaceRequest } from '../src/ui/workspaceView';
import { AgentIcon, Dropdown, type DropItem } from './menu';

// Settings (D32): appearance, the Chief of Staff, voice. Shown in place of the Workspace list
// (gear in its header, or the Meta-Harness: Settings command). Values live in VS Code settings.

const THEMES: { id: SettingsView['theme']; label: string; hint: string; swatch: string }[] = [
  { id: 'neutral', label: 'Neutral glass', hint: 'Grey frosted glass, black accents', swatch: 'linear-gradient(160deg, #e9e9ec, #8e8e94)' },
  { id: 'blue', label: 'Blue glass', hint: 'Cool sky glass, blue accents', swatch: 'linear-gradient(160deg, #cfe0fb, #3f73d9)' },
  { id: 'green', label: 'Green glass', hint: 'Soft sage glass, green accents', swatch: 'linear-gradient(160deg, #d3eadb, #2f8a5a)' },
  { id: 'night', label: 'Night', hint: 'Smoked glass on black', swatch: 'linear-gradient(160deg, #3a3a40, #0e0e10)' },
];
const ACT: { id: SettingsView['actOnUpdates']; label: string; hint: string }[] = [
  { id: 'important', label: 'Acts when needed', hint: 'Takes a short turn when a task is ready for review, fails, is done or answers' },
  { id: 'all', label: 'Acts on every update', hint: 'Also each finished turn and approval request' },
  { id: 'off', label: 'Waits for you', hint: 'Updates go with your next message' },
];
const SIZES: { id: SettingsView['size']; label: string; hint: string }[] = [
  { id: 'small', label: 'Small', hint: 'More on screen' },
  { id: 'medium', label: 'Medium', hint: '' },
  { id: 'large', label: 'Large', hint: 'Easier to read' },
];

export function Settings({
  s,
  agents,
  req,
  onClose,
}: {
  s: SettingsView;
  agents: AgentInfo[] | null;
  req: (r: WorkspaceRequest) => Promise<unknown>;
  onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  const set = (key: SettingKey, value: string | boolean) => req({ action: 'setSetting', key, value }).catch((e: Error) => setError(e.message));
  const [name, setName] = useState(s.cosName);
  useEffect(() => setName(s.cosName), [s.cosName]);
  const theme = THEMES.find((t) => t.id === s.theme) ?? THEMES[0];
  const size = SIZES.find((z) => z.id === s.size) ?? SIZES[0];

  const agentLabel = (k: AgentKind) => agents?.find((a) => a.kind === k)?.label ?? k;
  const cosAgentInfo = agents?.find((a) => a.kind === s.resolved.cosAgent);
  const modelLabel = (id: string) => cosAgentInfo?.models?.find((m) => m.id === id)?.label ?? id;
  const autoModel = s.resolved.cosModel && !s.cosModel ? modelLabel(s.resolved.cosModel) : undefined;

  return (
    <div className="settings">
      <header className="settings-head">
        <button className="quiet back" onClick={onClose} aria-label="Back to the workspace">
          <Chevron /> Workspace
        </button>
        <h2>Settings</h2>
      </header>
      {error && (
        <div className="notice error" role="alert" onClick={() => setError(undefined)}>
          {error}
        </div>
      )}

      <Section title="Appearance">
        <Row label="Theme">
          <Dropdown
            label="Theme"
            value={theme.label}
            icon={<Swatch bg={theme.swatch} />}
            groups={[{ key: 't', items: THEMES.map((t) => ({ key: t.id, label: t.label, hint: t.hint, icon: <Swatch bg={t.swatch} />, selected: t.id === s.theme, onSelect: () => void set('theme', t.id) })) }]}
          />
        </Row>
        <Row label="Size">
          <Dropdown label="Size" value={size.label} groups={[{ key: 'z', items: SIZES.map((z) => ({ key: z.id, label: z.label, hint: z.hint || undefined, selected: z.id === s.size, onSelect: () => void set('size', z.id) })) }]} />
        </Row>
      </Section>

      <Section title={s.cosName}>
        <Row label="Name">
          <input
            className="name-input"
            value={name}
            maxLength={40}
            aria-label="What to call the Chief of Staff"
            placeholder="Chief of Staff"
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() !== s.cosName && void set('cos.name', name.trim() || 'Chief of Staff')}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </Row>
        <Row label="Agent">
          <Dropdown
            label="Agent"
            value={s.cosAgent ? agentLabel(s.cosAgent) : `Main agent · ${agentLabel(s.resolved.cosAgent)}`}
            icon={<AgentIcon kind={s.resolved.cosAgent} />}
            groups={[
              {
                key: 'a',
                items: [
                  { key: '', label: 'Your main agent', hint: agentLabel(s.resolved.cosAgent), selected: !s.cosAgent, onSelect: () => void set('cos.agent', '') },
                  ...(agents ?? [])
                    .filter((a) => a.installed && a.verified)
                    .map((a): DropItem => ({ key: a.kind, label: a.label, icon: <AgentIcon kind={a.kind} />, selected: s.cosAgent === a.kind, onSelect: () => void set('cos.agent', a.kind) })),
                ],
              },
            ]}
          />
        </Row>
        <Row label="Model">
          <Dropdown
            label="Model"
            value={s.cosModel ? modelLabel(s.cosModel) : autoModel ? `Cheapest · ${autoModel}` : 'Default'}
            groups={[
              {
                key: 'm',
                items: [
                  {
                    key: '',
                    label: autoModel ? `Cheapest (${autoModel})` : 'Default',
                    hint: autoModel ? 'Fast and low-cost; follows the agent' : "The CLI's own choice",
                    selected: !s.cosModel,
                    onSelect: () => void set('cos.model', ''),
                  },
                  ...(cosAgentInfo?.models ?? []).map((m) => ({ key: m.id, label: m.label, selected: s.cosModel === m.id, onSelect: () => void set('cos.model', m.id) })),
                ],
              },
            ]}
          />
        </Row>
        <Row label="On task updates">
          <Dropdown
            label="What it does when its tasks move on"
            value={ACT.find((x) => x.id === s.actOnUpdates)?.label ?? 'Acts when needed'}
            groups={[{ key: 'act', items: ACT.map((x) => ({ key: x.id, label: x.label, hint: x.hint, selected: x.id === s.actOnUpdates, onSelect: () => void set('cos.actOnUpdates', x.id) })) }]}
          />
        </Row>
      </Section>

      <Section
        title="Voice"
        note={
          <>
            To talk instead of typing, use your system's dictation in any message box: press <kbd>Fn</kbd> twice on a Mac, or <kbd>Win</kbd>+<kbd>H</kbd> on Windows. With replies read aloud,
            that's a voice conversation with {s.cosName}. The waveform button in its chat turns this on and off.
          </>
        }
      >
        <Row label="Read replies aloud">
          <Toggle on={s.speakReplies} label="Read replies aloud" onChange={(v) => void set('voice.speakReplies', v)} />
        </Row>
        {s.speakReplies && (
          <Row label="Voice">
            <VoicePicker value={s.voice} onChange={(v) => void set('voice.voice', v)} />
          </Row>
        )}
      </Section>
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="settings-section">
      <h3>{title}</h3>
      <div className="settings-rows">{children}</div>
      {note && <p className="settings-note">{note}</p>}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <span className="settings-label">{label}</span>
      <span className="settings-control">{children}</span>
    </div>
  );
}

export function Toggle({ on, label, onChange }: { on: boolean; label: string; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={`toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)}>
      <i />
    </button>
  );
}

function Swatch({ bg }: { bg: string }) {
  return <span className="swatch" style={{ background: bg }} aria-hidden="true" />;
}

function Chevron() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 3.5 5.5 8l4.5 4.5" />
    </svg>
  );
}

/** The system's voices, as the page's speech synthesis sees them. */
function VoicePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    const synth = typeof speechSynthesis === 'undefined' ? undefined : speechSynthesis;
    if (!synth) return;
    const load = () => setVoices(synth.getVoices().filter((v) => v.lang.toLowerCase().startsWith('en')));
    load();
    synth.addEventListener('voiceschanged', load);
    return () => synth.removeEventListener('voiceschanged', load);
  }, []);
  if (!voices.length) return <span className="muted small">System default</span>;
  return (
    <Dropdown
      label="Voice"
      value={value || 'System default'}
      groups={[
        {
          key: 'v',
          items: [
            { key: '', label: 'System default', selected: !value, onSelect: () => onChange('') },
            ...voices.map((v) => ({ key: v.name, label: v.name, hint: v.lang, selected: value === v.name, onSelect: () => onChange(v.name) })),
          ],
        },
      ]}
    />
  );
}

export const SETTINGS_CSS = `
.settings { display: flex; flex-direction: column; gap: 14px; }
.settings-head { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
.settings-head .back { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px 3px 4px; margin-left: -4px; font-size: 12px; }
.settings-head h2 { font-size: 17px; font-weight: 600; letter-spacing: -0.02em; padding: 0 2px; }
.settings-section h3 { font-size: 11.5px; font-weight: 500; color: var(--lichen); margin: 0 4px 6px; letter-spacing: 0; }
.settings-rows { background: rgba(var(--surface-rgb), 0.72); border: 1px solid var(--line); border-radius: 12px; overflow: visible; }
.settings-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 40px; padding: 4px 6px 4px 12px; }
.settings-row + .settings-row { border-top: 1px solid var(--line); }
.settings-label { font-size: 12.5px; color: var(--moss); white-space: nowrap; }
.settings-control { min-width: 0; display: flex; justify-content: flex-end; }
.settings-control .dd-trigger { background: transparent; box-shadow: none; font-size: 12px; color: var(--lichen); font-weight: 450; padding: 3px 8px; border-radius: 8px; }
.settings-control .dd-trigger:hover { background: rgba(var(--ink-rgb), 0.05); color: var(--moss); }
.name-input { width: 150px; text-align: right; padding: 4px 8px; font-size: 12.5px; border-color: transparent; background: transparent; border-radius: 8px; }
.name-input:hover { background: rgba(var(--ink-rgb), 0.04); }
.name-input:focus { text-align: left; }
.swatch { flex: none; width: 14px; height: 14px; border-radius: 50%; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.12); }
.toggle { flex: none; width: 30px; height: 18px; padding: 0; border-radius: 999px; border: none; background: rgba(var(--ink-rgb), 0.14); position: relative; box-shadow: none; margin-right: 6px; }
.toggle:hover { background: rgba(var(--ink-rgb), 0.2); box-shadow: none; }
.toggle i { position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25); transition: left 0.15s; }
.toggle.on, .toggle.on:hover { background: var(--live); }
.toggle.on i { left: 14px; }
.settings-note { margin: 6px 6px 0; font-size: 11.5px; line-height: 1.5; color: var(--lichen); }
kbd { font-family: var(--sans); font-size: 10.5px; padding: 0 5px; border-radius: 4px; border: 1px solid var(--line-strong); background: var(--surface); color: var(--moss); }
`;
