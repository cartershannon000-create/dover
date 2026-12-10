// npm run preview: renders every page in scripts/preview/fixtures.ts to preview-out/<name>.png
// with headless Chrome (or Edge), using the built bundles in dist/. Run `npm run build` first.
// Set CHROME_PATH to use a particular browser.

import { execFileSync } from 'child_process';
import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(root, 'preview-out');
const only = process.argv.slice(2);

const BUNDLE = { app: 'app.js', workspace: 'workspace.js', chat: 'webview.js', reminders: 'reminders.js' };

function findBrowser() {
  const env = process.env.CHROME_PATH;
  if (env) return env;
  const pf = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const candidates =
    process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : process.platform === 'win32'
        ? pf.flatMap((d) => [path.join(d, 'Google/Chrome/Application/chrome.exe'), path.join(d, 'Microsoft/Edge/Application/msedge.exe')])
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  const hit = candidates.find((c) => fs.existsSync(c));
  if (!hit) throw new Error('No Chrome or Edge found. Set CHROME_PATH to a Chromium-based browser.');
  return hit;
}

for (const f of Object.values(BUNDLE)) {
  if (!fs.existsSync(path.join(root, 'dist', f))) throw new Error(`dist/${f} is missing: run npm run build first.`);
}

fs.mkdirSync(out, { recursive: true });
// The fixtures module is bundled twice: once for the page (mock.js), once here for the list.
await esbuild.build({ entryPoints: [path.join(root, 'scripts/preview/mock.ts')], outfile: path.join(out, 'mock.js'), bundle: true, format: 'iife', platform: 'browser', target: 'es2020', logLevel: 'warning' });
const listFile = path.join(out, 'scenarios.mjs');
await esbuild.build({ entryPoints: [path.join(root, 'scripts/preview/fixtures.ts')], outfile: listFile, bundle: true, format: 'esm', platform: 'node', logLevel: 'warning' });
const { SCENARIOS } = await import(pathToFileURL(listFile).href);

const browser = findBrowser();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-preview-'));
const dist = path.relative(out, path.join(root, 'dist')).split(path.sep).join('/');
let written = 0;
try {
  for (const s of SCENARIOS) {
    if (only.length && !only.some((o) => s.name.includes(o))) continue;
    const page = path.join(out, `${s.name}.html`);
    fs.writeFileSync(
      page,
      `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>` +
        `<body data-surface="${s.surface}" data-theme="${s.theme ?? 'neutral'}" data-size="${s.size ?? 'small'}" data-cos-name="${s.cosName ?? 'Chief of Staff'}" data-speak="${s.speak ? '1' : ''}"><div class="field" aria-hidden="true"></div><div id="root"></div>` +
        `<script>window.__SCENARIO=${JSON.stringify(s.name)}</script><script src="mock.js"></script><script src="${dist}/${BUNDLE[s.page]}"></script></body></html>`,
    );
    // Headless Chrome won't make a window narrower than ~500 px, so the page goes in an iframe
    // of the exact size and the screenshot is cropped to it.
    const frame = path.join(out, `${s.name}.frame.html`);
    fs.writeFileSync(
      frame,
      `<!DOCTYPE html><html><body style="margin:0;overflow:hidden"><iframe src="${s.name}.html" style="border:0;display:block;width:${s.width}px;height:${s.height}px"></iframe></body></html>`,
    );
    const png = path.join(out, `${s.name}.png`);
    execFileSync(
      browser,
      ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files', `--user-data-dir=${profile}`, `--window-size=${s.width},${s.height}`, '--virtual-time-budget=3000', `--screenshot=${png}`, pathToFileURL(frame).href],
      { stdio: 'ignore', timeout: 60_000 },
    );
    if (!fs.existsSync(png)) throw new Error(`${s.name}: the browser wrote no screenshot`);
    console.log(`  ${path.relative(root, png)}  (${s.width}×${s.height})`);
    written++;
  }
} finally {
  fs.rmSync(profile, { recursive: true, force: true });
}
console.log(`${written} preview${written === 1 ? '' : 's'} in preview-out/`);
