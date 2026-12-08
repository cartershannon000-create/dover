import { AgentKind } from '../core/types';
import { resolveBinary, runCapture } from './process';
import { AdapterSettings, AgentAdapter, AgentRun, DetectResult } from './types';

/**
 * Placeholder for CLIs not yet verified in M0 (not installed on the dev machine). detect() works,
 * so the Auth view can show install status; start() refuses with a clear message instead of
 * guessing at flags. Replace with a real adapter once the CLI's output format is captured (M2).
 */
export class UnverifiedAdapter implements AgentAdapter {
  readonly capabilities = { mcp: false, permissionRouting: false, multiTurnStdin: false, resume: false, verified: false };

  constructor(
    readonly kind: AgentKind,
    readonly label: string,
    private readonly binNames: string[],
    private readonly installHint: string,
    private readonly settings: () => AdapterSettings,
  ) {}

  async detect(): Promise<DetectResult> {
    const binPath = resolveBinary(this.binNames, this.settings().path || undefined);
    if (!binPath) return { installed: false, note: this.installHint };
    const v = await runCapture(binPath, ['--version']);
    return { installed: true, binPath, version: v.stdout.trim().split(/\r?\n/)[0], note: 'Adapter not verified yet (M2)' };
  }

  private refuse(): never {
    throw new Error(`${this.label} adapter isn't verified yet (milestone M2). Install the CLI and capture its output format first.`);
  }
  start(): AgentRun {
    this.refuse();
  }
  resume(): AgentRun {
    this.refuse();
  }
  async terminalCommand(sessionId: string) {
    const bin = resolveBinary(this.binNames, this.settings().path || undefined);
    if (!bin) this.refuse();
    return { cmd: bin, args: ['--resume', sessionId] };
  }
  nativeSessionPath(): string | undefined {
    return undefined;
  }
}
