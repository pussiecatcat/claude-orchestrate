process.env.ORCH_ROUTING_LOCAL = new URL('./.routing-local-does-not-exist', import.meta.url).pathname;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allRuns, findRun, listRunsByDate, newRunId, runDirectory, stagingLineage, writeSummary } from '../scripts/lib/runs.mjs';
import { briefTitle } from '../scripts/lib/report.mjs';
process.env.ORCH_HOME = mkdtempSync(join(tmpdir(), 'orch-runs-'));

test('run storage locates by date prefix, lists by day, and joins staging lineage across days', () => {
  const a = { runId: newRunId(new Date(2026, 11, 1, 10)), startedAt: '2026-12-01T10:00:00Z', staging: '/tmp/shared' };
  const b = { runId: newRunId(new Date(2026, 11, 2, 10)), startedAt: '2026-12-02T10:00:00Z', staging: '/tmp/shared' };
  writeSummary(a); writeSummary(b);
  assert.ok(runDirectory(a.runId).includes('/runs/2026-12-01/'));
  assert.equal(findRun(a.runId).s.runId, a.runId);
  assert.deepEqual(listRunsByDate('2026-12-01').records.map(({ s }) => s.runId), [a.runId]);
  assert.deepEqual(stagingLineage('/tmp/shared').map(({ s }) => s.runId), [b.runId, a.runId]);
  assert.equal(allRuns().length, 2);
  assert.throws(() => findRun('../../outside'), /非法 runId/);
  assert.equal(briefTitle('## 目标\n读取参数\n\n## 要求'), '读取参数');
});

test('hidden metadata is skipped while broken visible run records still count', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const dir = join(process.env.ORCH_HOME, 'runs/2026-12-03'); mkdirSync(dir);
  writeFileSync(join(dir, '.DS_Store'), 'finder');
  writeFileSync(join(dir, '.hidden'), 'metadata');
  mkdirSync(join(dir, '.hidden-dir'));
  mkdirSync(join(dir, '20261203-100000-aaaa'));
  const { records, unreadable } = listRunsByDate('2026-12-03');
  assert.deepEqual(records, []);
  assert.equal(unreadable, 1);
});
