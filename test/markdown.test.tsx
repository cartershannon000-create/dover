import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown } from '../webview/markdown';

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

describe('Markdown (chat replies)', () => {
  it('renders headings, emphasis, strikethrough and inline code', () => {
    const out = html('## Title\n\nSome **bold**, *italic*, ~~gone~~ and `code`.');
    expect(out).toContain('<h2>Title</h2>');
    expect(out).toContain('<strong>bold</strong>');
    expect(out).toContain('<em>italic</em>');
    expect(out).toContain('<del>gone</del>');
    expect(out).toContain('<code>code</code>');
  });

  it('keeps ordered list numbers and nests lists', () => {
    const out = html('3. three\n4. four\n   - inner');
    expect(out).toContain('<ol start="3">');
    expect(out).toMatch(/<li>.*four.*<ul><li>.*inner.*<\/li><\/ul><\/li>/s);
  });

  it('draws task lists as read-only checkboxes', () => {
    const out = html('- [x] done\n- [ ] todo');
    expect(out).toContain('class="tasks"');
    expect((out.match(/type="checkbox"/g) ?? []).length).toBe(2);
    expect(out).toMatch(/checked=""[^>]*readOnly|readOnly[^>]*checked=""/i);
  });

  it('renders blockquotes, rules, tables and code blocks with a Copy button', () => {
    const out = html('> quoted\n\n---\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n```ts\nconst x = 1 < 2;\n```');
    expect(out).toContain('<blockquote><p>quoted</p></blockquote>');
    expect(out).toContain('<hr/>');
    expect(out).toContain('<th style="text-align:right">b</th>');
    expect(out).toContain('<span>ts</span>');
    expect(out).toContain('Copy');
    expect(out).toContain('const x = 1 &lt; 2;'); // escaped once by React, not twice
  });

  it('never passes raw HTML through', () => {
    const out = html('Hi <script>alert(1)</script> <b>x</b>\n\n<div onclick="x()">block</div>');
    expect(out).not.toContain('<script>');
    expect(out).not.toContain('<b>');
    expect(out).not.toContain('<div onclick');
    expect(out).toContain('&lt;script&gt;');
  });

  it('drops javascript: links but keeps their text', () => {
    const out = html('[bad](javascript:alert(1)) and [good](https://example.com)');
    expect(out).not.toContain('javascript:');
    expect(out).toContain('<span>bad</span>');
    expect(out).toContain('href="https://example.com"');
  });

  it('decodes entities once: quotes and ampersands read normally', () => {
    const out = html(`Tom & Jerry's "show"`);
    expect(out).toContain('Tom &amp; Jerry&#x27;s &quot;show&quot;');
  });
});
