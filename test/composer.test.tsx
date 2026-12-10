import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Composer, type Command } from '../webview/composer';

const commands: Command[] = [
  { key: 'finish', label: '/finish', hint: 'Review and merge', group: 'Task', run: () => undefined },
  { key: 'agent:review', label: '/review', hint: 'Claude Code command', group: 'Claude Code', insert: '/review' },
  { key: 'agent:compact', label: '/compact', group: 'Claude Code', insert: '/compact' },
];
const html = (value: string, extra: Partial<Parameters<typeof Composer>[0]> = {}) =>
  renderToStaticMarkup(<Composer value={value} onChange={() => undefined} onSend={() => undefined} canSend placeholder="Message" commands={commands} {...extra} />);

describe('Composer', () => {
  it('opens the command menu on a leading slash, filtered by what follows', () => {
    const out = html('/re');
    expect(out).toContain('slash-menu');
    expect(out).toContain('/review');
    expect(out).not.toContain('/compact');
    expect(out).not.toContain('/finish');
  });

  it('keeps the menu closed for ordinary text and once a space follows the command', () => {
    expect(html('fix the bug')).not.toContain('slash-menu');
    expect(html('/review now')).not.toContain('slash-menu');
  });

  it('shows Stop instead of Send while the agent works, and the model on the tool row', () => {
    const busy = html('', { busy: true, onStop: () => undefined, model: { value: 'sonnet', models: [{ id: 'sonnet', label: 'Sonnet' }], onChange: () => undefined } });
    expect(busy).toContain('aria-label="Stop"');
    expect(busy).not.toContain('aria-label="Send"');
    expect(busy).toContain('Sonnet');
  });
});
