import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SettingsView } from '../src/ui/workspaceView';
import { Composer } from '../webview/composer';
import { Settings } from '../webview/settings';
import { speakable } from '../webview/speakable';

const base: SettingsView = {
  theme: 'neutral',
  size: 'small',
  cosName: 'Chief of Staff',
  cosAgent: '',
  cosModel: '',
  actOnUpdates: 'important',
  resolved: { cosAgent: 'claude', cosModel: 'haiku' },
  speakReplies: false,
  voice: '',
};
const agents = [{ kind: 'claude' as const, label: 'Claude Code', installed: true, verified: true, models: [{ id: 'opus', label: 'Opus' }, { id: 'haiku', label: 'Haiku' }] }];
const render = (s: Partial<SettingsView> = {}) => renderToStaticMarkup(<Settings s={{ ...base, ...s }} agents={agents} req={async () => undefined} onClose={() => undefined} />);

describe('Settings (D32)', () => {
  it('shows the theme, the size and the Chief of Staff defaults as they resolve', () => {
    const out = render();
    expect(out).toContain('Neutral glass');
    expect(out).toContain('Small');
    expect(out).toContain('Main agent · Claude Code');
    expect(out).toContain('Cheapest · Haiku');
    expect(out).not.toContain('aria-label="Voice"');
  });

  it('uses the name the user gave and an explicit model', () => {
    const out = render({ cosName: 'Ada', cosModel: 'opus', theme: 'night', speakReplies: true });
    expect(out).toContain('value="Ada"');
    expect(out).toContain('>Ada</h3>');
    expect(out).toContain('Opus');
    expect(out).toContain('Night');
    expect(out).toContain('aria-checked="true"');
  });
});

describe('voice', () => {
  it('reads markdown as plain words, skipping code', () => {
    expect(speakable('## Done\n\n**Fixed** the [race](src/a.ts) in `refresh()`.\n\n```ts\nconst x = 1;\n```\n- one\n- two')).toBe('Done\nFixed the race in refresh().\n(code omitted)\none\ntwo');
  });

  it('puts a voice-mode switch on the composer, and says when it is reading', () => {
    const props = { value: '', onChange: () => undefined, onSend: () => undefined, canSend: true, placeholder: 'Message' };
    const off = renderToStaticMarkup(<Composer {...props} voice={{ on: false, speaking: false, toggle: () => undefined, stop: () => undefined }} />);
    expect(off).toContain('aria-label="Voice mode"');
    expect(off).toContain('aria-pressed="false"');
    const reading = renderToStaticMarkup(<Composer {...props} voice={{ on: true, speaking: true, toggle: () => undefined, stop: () => undefined }} />);
    expect(reading).toContain('aria-pressed="true"');
    expect(reading).toContain('Reading aloud');
  });
});
