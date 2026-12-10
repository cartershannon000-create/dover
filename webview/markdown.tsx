import { Lexer, type Token, type Tokens } from 'marked';
import { useState, type ReactNode } from 'react';

// Agent replies, notes and summaries as Markdown (CommonMark + GFM), the way Claude shows them.
// marked only tokenizes; every token is drawn here as a React element, so no HTML from a reply
// ever reaches the page (raw HTML shows as text). Links never navigate the webview: `onLink`
// hands them to the extension. Styles: MD_CSS below, scoped by the caller.

export type LinkHandler = (href: string) => void;

export function Markdown({ text, onLink }: { text: string; onLink?: LinkHandler }) {
  const tokens = Lexer.lex(text.replace(/<!--[\s\S]*?-->/g, ''), { gfm: true, breaks: false });
  return <div className="md">{blocks(tokens, onLink)}</div>;
}

function blocks(tokens: Token[], onLink?: LinkHandler): ReactNode[] {
  return tokens.map((t, i) => block(t, i, onLink)).filter((n) => n !== null);
}

function block(t: Token, key: number, onLink?: LinkHandler): ReactNode {
  switch (t.type) {
    case 'space':
      return null;
    case 'heading': {
      const h = t as Tokens.Heading;
      const Tag = (['h1', 'h2', 'h3', 'h4', 'h4', 'h4'] as const)[h.depth - 1];
      return <Tag key={key}>{inline(h.tokens, onLink)}</Tag>;
    }
    case 'paragraph':
      return <p key={key}>{inline((t as Tokens.Paragraph).tokens, onLink)}</p>;
    case 'text': {
      const tt = t as Tokens.Text;
      return <p key={key}>{tt.tokens ? inline(tt.tokens, onLink) : tt.text}</p>;
    }
    case 'code': {
      const c = t as Tokens.Code;
      return <CodeBlock key={key} code={c.text} lang={c.lang?.split(/\s/)[0] ?? ''} />;
    }
    case 'blockquote':
      return <blockquote key={key}>{blocks((t as Tokens.Blockquote).tokens, onLink)}</blockquote>;
    case 'hr':
      return <hr key={key} />;
    case 'list': {
      const l = t as Tokens.List;
      const items = l.items.map((it, n) => (
        <li key={n} className={it.task ? 'task' : undefined}>
          {it.task && <input type="checkbox" checked={!!it.checked} readOnly tabIndex={-1} aria-label={it.checked ? 'done' : 'not done'} />}
          {/* A tight list item holds bare text tokens: draw them inline, not as paragraphs. */}
          {l.loose ? blocks(it.tokens, onLink) : tight(it.tokens, onLink)}
        </li>
      ));
      return l.ordered ? (
        <ol key={key} start={typeof l.start === 'number' && l.start !== 1 ? l.start : undefined}>
          {items}
        </ol>
      ) : (
        <ul key={key} className={l.items.some((it) => it.task) ? 'tasks' : undefined}>
          {items}
        </ul>
      );
    }
    case 'table': {
      const tb = t as Tokens.Table;
      const align = (n: number) => tb.align[n] ?? undefined;
      return (
        <div className="md-table" key={key}>
          <table>
            <thead>
              <tr>
                {tb.header.map((c, n) => (
                  <th key={n} style={{ textAlign: align(n) }}>
                    {inline(c.tokens, onLink)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tb.rows.map((r, m) => (
                <tr key={m}>
                  {r.map((c, n) => (
                    <td key={n} style={{ textAlign: align(n) }}>
                      {inline(c.tokens, onLink)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case 'html':
      return <p key={key}>{(t as Tokens.HTML).text}</p>;
    default:
      return 'text' in t && typeof t.text === 'string' ? <p key={key}>{t.text}</p> : null;
  }
}

function tight(tokens: Token[], onLink?: LinkHandler): ReactNode[] {
  return tokens.map((t, i) => (t.type === 'text' ? <span key={i}>{(t as Tokens.Text).tokens ? inline((t as Tokens.Text).tokens!, onLink) : (t as Tokens.Text).text}</span> : block(t, i, onLink)));
}

function inline(tokens: Token[] | undefined, onLink?: LinkHandler): ReactNode[] {
  return (tokens ?? []).map((t, i) => {
    switch (t.type) {
      case 'text':
      case 'escape': {
        const tt = t as Tokens.Text;
        return tt.tokens ? <span key={i}>{inline(tt.tokens, onLink)}</span> : decode(tt.text);
      }
      case 'strong':
        return <strong key={i}>{inline((t as Tokens.Strong).tokens, onLink)}</strong>;
      case 'em':
        return <em key={i}>{inline((t as Tokens.Em).tokens, onLink)}</em>;
      case 'del':
        return <del key={i}>{inline((t as Tokens.Del).tokens, onLink)}</del>;
      case 'codespan':
        return <code key={i}>{decode((t as Tokens.Codespan).text)}</code>;
      case 'br':
        return <br key={i} />;
      case 'link':
      case 'image': {
        const l = t as Tokens.Link | Tokens.Image;
        const label = t.type === 'image' ? l.text || l.href : inline((l as Tokens.Link).tokens, onLink);
        const safe = !/^\s*(javascript|data|vbscript):/i.test(l.href);
        return safe ? (
          <a
            key={i}
            href={l.href}
            title={l.title ?? l.href}
            onClick={(e) => {
              e.preventDefault();
              onLink?.(l.href);
            }}
          >
            {label}
          </a>
        ) : (
          <span key={i}>{label}</span>
        );
      }
      case 'html':
        return decode((t as Tokens.HTML).text);
      default:
        return 'text' in t && typeof t.text === 'string' ? decode(t.text) : null;
    }
  });
}

/** marked escapes &, <, >, " and ' in text; React escapes again, so undo marked's. */
function decode(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e] ?? _);
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };
  return (
    <div className="md-code">
      <div className="md-code-bar">
        <span>{lang || 'text'}</span>
        <button type="button" className="quiet md-copy" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** Reply typography. Scope it under the pane's root class (see styles.ts). */
export const MD_CSS = `
.md { font-size: 13.5px; line-height: 1.65; color: var(--moss); overflow-wrap: anywhere; }
.md > :first-child { margin-top: 0; }
.md > :last-child { margin-bottom: 0; }
.md p { margin: 0 0 10px; }
.md h1, .md h2, .md h3, .md h4 { font-family: var(--display); font-weight: 600; letter-spacing: -0.01em; line-height: 1.3; margin: 18px 0 8px; color: var(--moss); }
.md h1 { font-size: 17px; }
.md h2 { font-size: 15.5px; }
.md h3 { font-size: 14px; }
.md h4 { font-size: 13.5px; color: var(--lichen); }
.md ul, .md ol { margin: 0 0 10px; padding-left: 22px; }
.md li { margin: 3px 0; padding-left: 2px; }
.md li > p { margin: 0 0 6px; }
.md li > ul, .md li > ol { margin: 4px 0 4px; }
.md ul { list-style: disc; }
.md ul ul { list-style: circle; }
.md ol { list-style: decimal; }
.md ol ol { list-style: lower-alpha; }
.md li::marker { color: var(--lichen); }
.md ul.tasks { list-style: none; padding-left: 4px; }
.md li.task { display: flex; gap: 8px; align-items: baseline; }
.md li.task input { width: auto; margin: 0; flex: none; transform: translateY(1px); }
.md strong { font-weight: 600; }
.md em { font-style: italic; }
.md del { color: var(--lichen); }
.md a { color: var(--blue); text-decoration: underline; text-decoration-color: rgba(44, 90, 160, 0.35); text-underline-offset: 2px; cursor: pointer; }
.md a:hover { text-decoration-color: currentColor; }
.md code { font-family: var(--mono); font-size: 0.88em; background: rgba(var(--ink-rgb), 0.055); padding: 1px 5px; border-radius: 5px; }
.md blockquote { margin: 0 0 10px; padding: 2px 0 2px 12px; border-left: 3px solid rgba(var(--ink-rgb), 0.12); color: var(--lichen); }
.md blockquote p { margin: 4px 0; }
.md hr { border: none; border-top: 1px solid var(--line); margin: 16px 0; }
.md-code { margin: 0 0 12px; border-radius: 12px; overflow: hidden; background: var(--surface); box-shadow: var(--chip-shadow); }
.md-code-bar { display: flex; align-items: center; justify-content: space-between; padding: 3px 6px 3px 12px; font-size: 11.5px; color: var(--lichen); background: rgba(var(--ink-rgb), 0.03); border-bottom: 1px solid var(--line); }
.md-copy { padding: 1px 8px; font-size: 11.5px; }
.md-code pre { margin: 0; padding: 10px 12px; overflow-x: auto; font-family: var(--mono); font-size: 12px; line-height: 1.55; background: transparent; border: none; border-radius: 0; white-space: pre; }
.md-code pre code { background: none; padding: 0; font-size: inherit; }
.md-table { overflow-x: auto; margin: 0 0 12px; }
.md-table table { border-collapse: collapse; font-size: 12.5px; min-width: 60%; }
.md-table th, .md-table td { text-align: left; padding: 6px 14px 6px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
.md-table th { font-weight: 500; color: var(--lichen); font-size: 12px; }
`;
