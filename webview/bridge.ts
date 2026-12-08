// One connection to the extension per webview page. A Meta-Harness tab (surface "app") hosts
// the Workspace, Chat and Reminders panes in a single page, so their messages travel on named
// channels; a standalone page (a side-bar section or a chat tab) uses the bare messages.

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void; getState(): unknown; setState(s: unknown): void };

export const api = acquireVsCodeApi();
export const SURFACE = document.body.dataset.surface ?? 'view';
export const APP = SURFACE === 'app';

export type ChannelName = 'workspace' | 'chat' | 'reminders' | 'app';

export interface Channel<In, Out> {
  post(msg: Out): void;
  listen(fn: (msg: In) => void): () => void;
}

export function channel<In, Out>(ch: ChannelName): Channel<In, Out> {
  return {
    post: (msg) => api.postMessage(APP ? { ch, msg } : msg),
    listen(fn) {
      const h = (e: MessageEvent) => {
        const d = e.data as { ch?: string; msg?: In };
        if (!APP) fn(d as In);
        else if (d && d.ch === ch) fn(d.msg as In);
      };
      window.addEventListener('message', h);
      return () => window.removeEventListener('message', h);
    },
  };
}

type Res = { type: 'res'; id: number; ok: boolean; value?: unknown; error?: string };

/** Request/response over a channel: `req(r)` resolves with the extension's answer. */
export function requester<Req>(ch: Channel<unknown, { type: 'req'; id: number; req: Req }>) {
  let nextId = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  ch.listen((m) => {
    const r = m as Res;
    if (r?.type !== 'res') return;
    const p = pending.get(r.id);
    pending.delete(r.id);
    if (r.ok) p?.resolve(r.value);
    else p?.reject(new Error(r.error ?? 'Something went wrong'));
  });
  return function req<T = unknown>(r: Req): Promise<T> {
    const id = nextId++;
    ch.post({ type: 'req', id, req: r });
    return new Promise<T>((resolve, reject) => pending.set(id, { resolve: resolve as (v: unknown) => void, reject }));
  };
}

/** Prefix every selector of a flat stylesheet (no @-rules) with `root`, so panes sharing a page don't collide. */
export function scope(css: string, root: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/([^{}]+)\{/g, (_m, sel: string) =>
      sel
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => (s === root || s.startsWith(`${root}.`) || s.startsWith(`${root} `) || s.startsWith(`${root}:`) ? s : `${root} ${s}`))
        .join(', ') + ' {',
    );
}
