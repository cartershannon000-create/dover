// Bundles the extension host (Node/CJS) and the webview (browser/IIFE) with one tool.
import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');

const common = { bundle: true, sourcemap: !production, minify: production, logLevel: 'info' };

const builds = [
  {
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    external: ['vscode'],
  },
  {
    ...common,
    // The background process (D25): plain Node, no vscode; started with VS Code's own runtime.
    entryPoints: ['src/daemon/main.ts'],
    outfile: 'dist/daemon.js',
    platform: 'node',
    format: 'cjs',
    target: 'node18',
  },
  {
    ...common,
    // stdio → HTTP bridge to the MCP server, for CLIs that only speak stdio MCP (spec §4.7).
    entryPoints: ['src/daemon/mcpBridge.ts'],
    outfile: 'dist/mcp-bridge.js',
    platform: 'node',
    format: 'cjs',
    target: 'node18',
  },
  ...[
    ['webview/entries/chat.tsx', 'dist/webview.js'],
    ['webview/entries/workspace.tsx', 'dist/workspace.js'],
    ['webview/entries/reminders.tsx', 'dist/reminders.js'],
    ['webview/entries/app.tsx', 'dist/app.js'],
  ].map(([entry, outfile]) => ({
    ...common,
    entryPoints: [entry],
    outfile,
    platform: 'browser',
    format: 'iife',
    target: 'es2020',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': production ? '"production"' : '"development"' },
  })),
];

if (watch) {
  for (const b of builds) (await esbuild.context(b)).watch();
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
}
