import { describe, expect, it } from 'vitest';
import { compareVersions, latestRelease, repoSlug } from '../src/core/updates';

describe('Check for Updates (WP-18)', () => {
  it('reads the repo from package.json and compares versions', () => {
    expect(repoSlug({ type: 'git', url: 'https://github.com/acme/dover' })).toBe('acme/dover');
    expect(repoSlug('git+https://github.com/acme/dover.git')).toBe('acme/dover');
    expect(repoSlug('acme/dover')).toBe('acme/dover');
    expect(repoSlug(undefined)).toBeUndefined();
    expect(compareVersions('0.2.0', '0.1.9')).toBe(1);
    expect(compareVersions('v0.10.0', '0.9.0')).toBe(1);
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0);
    expect(compareVersions('0.1.0', '1.0.0')).toBe(-1);
  });

  it('finds the latest release and its VSIX; no releases is not an error', async () => {
    const urls: string[] = [];
    const ok = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ tag_name: 'v0.2.0', html_url: 'https://github.com/acme/dover/releases/tag/v0.2.0', assets: [{ name: 'notes.txt', browser_download_url: 'x' }, { name: 'metaharness-0.2.0.vsix', browser_download_url: 'https://dl/vsix' }] }));
    }) as unknown as typeof fetch;
    expect(await latestRelease('acme/dover', ok)).toEqual({ version: '0.2.0', tag: 'v0.2.0', url: 'https://github.com/acme/dover/releases/tag/v0.2.0', vsix: { name: 'metaharness-0.2.0.vsix', url: 'https://dl/vsix' } });
    expect(urls).toEqual(['https://api.github.com/repos/acme/dover/releases/latest']);
    const none = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
    expect(await latestRelease('acme/dover', none)).toBeUndefined();
    const down = (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch;
    await expect(latestRelease('acme/dover', down)).rejects.toThrow(/500/);
  });
});
