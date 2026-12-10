import { describe, expect, it } from 'vitest';
import { isSignInError, signInAfter } from '../src/core/signin';

describe('sign-in failures learned from runs', () => {
  it('recognises the CLIs\' sign-in errors and nothing else', () => {
    expect(isSignInError('Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.')).toBe(true);
    expect(isSignInError('Invalid API key · Please run /login')).toBe(true);
    expect(isSignInError('Not logged in')).toBe(true);
    expect(isSignInError('npm test failed with exit code 1')).toBe(false);
    expect(isSignInError("There's an issue with the selected model")).toBe(false);
  });

  it('marks the agent on a sign-in error and clears it after a turn that finishes normally', () => {
    const now = new Date('2026-12-09T10:00:00Z');
    const failed = signInAfter({}, 'codex', { t: 'error', message: 'refresh token was already used\n→ Run codex logout' }, now)!;
    expect(failed).toEqual({ codex: { message: 'refresh token was already used', at: '2026-12-09T10:00:00.000Z' } });
    expect(signInAfter(failed, 'codex', { t: 'error', message: 'refresh token was already used' })).toBeUndefined();
    expect(signInAfter(failed, 'codex', { t: 'turn_end', reason: 'error' })).toBeUndefined();
    expect(signInAfter(failed, 'claude', { t: 'turn_end', reason: 'done' })).toBeUndefined();
    expect(signInAfter(failed, 'codex', { t: 'turn_end', reason: 'done' })).toEqual({});
  });
});
