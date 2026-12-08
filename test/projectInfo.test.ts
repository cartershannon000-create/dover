import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { HarnessPaths } from '../src/core/paths';
import { projectOverview } from '../src/core/projectInfo';
import { ProjectRegistry } from '../src/core/registry';
import { RunRecord } from '../src/core/types';
import { makeRepo, tmpDir } from './helpers';

describe('projectOverview', () => {
  it('reports git state, notes, open tasks and counts', async () => {
    const registry = new ProjectRegistry(new HarnessPaths(tmpDir('mh-pi-')));
    const p = await registry.add({ folder: makeRepo(), defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto' });
    // The untouched template counts as "no notes".
    expect((await projectOverview(p, [])).context).toBe('');

    fs.writeFileSync(path.join(p.repoPath, '.metaharness', 'CONTEXT.md'), '# Project Context\n\n## Current state\nShipping v1.\n');
    fs.writeFileSync(path.join(p.repoPath, 'scratch.txt'), 'x');
    const now = new Date().toISOString();
    const run = (id: string, status: RunRecord['status']) => ({ runId: id, projectId: p.id, packetId: id, title: `T${id}`, status, updatedAt: now }) as RunRecord;
    const o = await projectOverview(p, [run('1', 'running'), run('2', 'review'), run('3', 'done')]);

    expect(o.git.branch).toBe('main');
    expect(o.git.changed).toBe(1); // scratch.txt; .metaharness/ is excluded
    expect(o.git.lastCommit?.subject).toBe('init');
    expect(o.context).toContain('Shipping v1.');
    expect(o.counts).toEqual({ working: 1, open: 2, finished: 1 });
    expect(o.openRuns.map((r) => r.runId)).toEqual(['1', '2']);
  });
});
