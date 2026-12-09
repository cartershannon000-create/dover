/**
 * `Meta-Harness: Check for Updates` (spec §4.15, US-25): asks the GitHub Releases API for the
 * latest release of the extension's repo and finds its VSIX. Read-only.
 */

export interface Release {
  version: string;
  tag: string;
  url: string;
  vsix?: { name: string; url: string };
}

/** `owner/repo` from package.json's repository field (a string or `{ url }`). */
export function repoSlug(repository: unknown): string | undefined {
  const url = typeof repository === 'string' ? repository : (repository as { url?: string } | undefined)?.url;
  const m = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url ?? '') ?? /^([\w.-]+)\/([\w.-]+)$/.exec(url ?? '');
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/** 1 if a is newer than b, -1 if older, 0 if the same. Plain dotted numbers; a leading "v" is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/, '').split(/[.+-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0) ? 1 : -1;
  return 0;
}

export async function latestRelease(slug: string, fetchImpl: typeof fetch = fetch): Promise<Release | undefined> {
  const res = await fetchImpl(`https://api.github.com/repos/${slug}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'meta-harness' } });
  if (res.status === 404) return undefined; // no releases yet
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${slug}'s releases`);
  const r = (await res.json()) as { tag_name: string; html_url: string; assets?: { name: string; browser_download_url: string }[] };
  const asset = r.assets?.find((a) => a.name.endsWith('.vsix'));
  return { version: r.tag_name.replace(/^v/, ''), tag: r.tag_name, url: r.html_url, vsix: asset && { name: asset.name, url: asset.browser_download_url } };
}
