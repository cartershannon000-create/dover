/**
 * Where a page lives. A side-bar section has its own webview; a Meta-Harness tab hosts several
 * panes in one webview and wraps their messages in channels. Either way, a pane talks through a Port.
 */
export interface Port {
  post(msg: unknown): void;
  /** Bring the surface to the front (a tab reveals itself and opens the pane). */
  reveal?(): void;
  /** 'sidebar' for the side-bar sections, 'tab' for a Meta-Harness editor tab. */
  kind: 'sidebar' | 'tab';
}

export interface Connection<In> {
  receive(msg: In): void;
  dispose(): void;
}

type HubIn<Req> = { type: 'ready' } | { type: 'req'; id: number; req: Req };

/**
 * One state + request/response service (Workspace or Reminders) shared by every page that shows
 * it: each attached page gets the full state on start and again, debounced, after any change.
 */
export class StateHub<Req> {
  private ports = new Set<Port>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly snapshot: () => unknown,
    private readonly handle: (req: Req, from: Port) => Promise<unknown>,
  ) {}

  attach(port: Port): Connection<HubIn<Req>> {
    this.ports.add(port);
    return {
      receive: async (msg) => {
        if (msg.type === 'ready') return port.post({ type: 'state', state: this.snapshot() });
        try {
          const value = await this.handle(msg.req, port);
          port.post({ type: 'res', id: msg.id, ok: true, value });
        } catch (err) {
          port.post({ type: 'res', id: msg.id, ok: false, error: (err as Error).message });
        }
      },
      dispose: () => this.ports.delete(port),
    };
  }

  /** Debounced: state changes arrive in bursts while agents stream. */
  refresh(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const state = this.snapshot();
      for (const p of this.ports) p.post({ type: 'state', state });
    }, 80);
  }
}
