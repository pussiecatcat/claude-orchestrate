import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireDirLock } from '../scripts/lib/lock.mjs';

const base = () => {
  const d = join(mkdtempSync(join(tmpdir(), 'orch-lock-')), '实验 报告', 'Lab4');
  mkdirSync(d, { recursive: true });
  return d;
};

test('second lock on the same folder is refused until released', () => {
  const d = base();
  const a = acquireDirLock(d, 'run-a');
  assert.ok(a);
  assert.equal(acquireDirLock(d, 'run-b'), null);
  a.release();
  const c = acquireDirLock(d, 'run-c');
  assert.ok(c);
  c.release();
});

test('a lock older than 12 hours is taken over even if its PID now belongs to someone else', () => {
  const d = base();
  mkdirSync(join(d, '.orch', 'lock'), { recursive: true });
  writeFileSync(join(d, '.orch', 'lock', 'owner.json'), JSON.stringify({ pid: process.pid, runId: 'old', startedAt: '2026-01-01T00:00:00Z' }));
  const l = acquireDirLock(d, 'new');
  assert.ok(l);
  l.release();
});

test('a lock left by a dead process is taken over', () => {
  const d = base();
  mkdirSync(join(d, '.orch', 'lock'), { recursive: true });
  writeFileSync(join(d, '.orch', 'lock', 'owner.json'), JSON.stringify({ pid: 999999, runId: 'old', startedAt: '2026-01-01T00:00:00Z' }));
  const l = acquireDirLock(d, 'new');
  assert.ok(l);
  l.release();
});
