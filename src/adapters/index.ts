import { AgentKind } from '../core/types';
import { ClaudeAdapter } from './claude';
import { CodexAdapter } from './codex';
import { CursorAdapter } from './cursor';
import { AdapterSettings, AgentAdapter } from './types';
import { UnverifiedAdapter } from './unverified';

export type AdapterRegistry = Record<AgentKind, AgentAdapter>;

export function createAdapters(settingsFor: (kind: AgentKind) => AdapterSettings): AdapterRegistry {
  return {
    claude: new ClaudeAdapter(() => settingsFor('claude')),
    codex: new CodexAdapter(() => settingsFor('codex')),
    cursor: new CursorAdapter(() => settingsFor('cursor')),
    copilot: new UnverifiedAdapter('copilot', 'GitHub Copilot CLI', ['copilot'], 'Install: npm i -g @github/copilot', () => settingsFor('copilot')),
  };
}
