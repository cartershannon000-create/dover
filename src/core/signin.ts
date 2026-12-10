import type { AgentKind, HarnessEventBody } from './types';

/**
 * A CLI can say it is signed in (`codex login status`) and still fail every run because its token
 * can't be refreshed. So the agents list also learns from real runs: a sign-in error marks the
 * agent "Sign in needed" until one of its turns finishes normally.
 */

const SIGN_IN = /refresh token|sign in again|log ?in again|please (run )?\/?log ?in|not (logged|signed) in|invalid api key|unauthori[sz]ed|authentication (failed|required)|\b401\b/i;

export function isSignInError(message: string): boolean {
  return SIGN_IN.test(message);
}

export type SignInState = Partial<Record<AgentKind, { message: string; at: string }>>;

/** The new state after an event from one of `agent`'s runs, or undefined when nothing changed. */
export function signInAfter(state: SignInState, agent: AgentKind, ev: HarnessEventBody, now = new Date()): SignInState | undefined {
  if (ev.t === 'error' && isSignInError(ev.message)) {
    const message = ev.message.split('\n')[0].slice(0, 300);
    if (state[agent]?.message === message) return undefined;
    return { ...state, [agent]: { message, at: now.toISOString() } };
  }
  if (ev.t === 'turn_end' && ev.reason === 'done' && state[agent]) {
    const next = { ...state };
    delete next[agent];
    return next;
  }
  return undefined;
}
