process.env.ORCH_ROUTING_LOCAL = new URL('./.routing-local-does-not-exist', import.meta.url).pathname;
delete process.env.ORCH_ROUTING;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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

test('a lock past its timeout plus one hour is taken over', () => {
  const d = base();
  mkdirSync(join(d, '.orch', 'lock'), { recursive: true });
  writeFileSync(join(d, '.orch', 'lock', 'owner.json'), JSON.stringify({ pid: process.pid, runId: 'old', timeoutSec: 7200, startedAt: '2026-01-01T00:00:00Z' }));
  const l = acquireDirLock(d, 'new');
  assert.ok(l);
  l.release();
});

test('a lock left by a dead process is taken over', () => {
  const d = base();
  mkdirSync(join(d, '.orch', 'lock'), { recursive: true });
  writeFileSync(join(d, '.orch', 'lock', 'owner.json'), JSON.stringify({ pid: 999999, runId: 'old', timeoutSec: 7200, startedAt: '2026-01-01T00:00:00Z' }));
  const l = acquireDirLock(d, 'new');
  assert.ok(l);
  l.release();
});

test('a live long-running lock is not stolen at twelve hours', () => {
  const d = base();
  const l = acquireDirLock(d, 'long', { timeoutSec: 24 * 3600 });
  const path = join(d, '.orch/lock/owner.json');
  const { token } = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ pid: process.pid, runId: 'long', token, timeoutSec: 24 * 3600, startedAt: new Date(Date.now() - 13 * 3600e3).toISOString() }));
  assert.equal(acquireDirLock(d, 'new'), null);
  l.release();
  assert.equal(existsSync(join(d, '.orch/lock')), false);
});

test('release does not delete a different token; owner is complete when acquired', () => {
  const d = base(), l = acquireDirLock(d, 'first', { timeoutSec: 60 });
  const path = join(d, '.orch/lock/owner.json');
  const owner = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(owner.pid, process.pid);
  assert.equal(owner.runId, 'first');
  assert.equal(owner.timeoutSec, 60);
  assert.ok(owner.token && owner.startedAt);
  assert.deepEqual(readdirSync(join(d, '.orch')), ['lock']);
  writeFileSync(path, JSON.stringify({ ...owner, token: 'another' }));
  l.release();
  assert.equal(existsSync(path), true);
});

test('an unreadable owner is busy rather than assumed stale', () => {
  const d = base();
  mkdirSync(join(d, '.orch/lock'), { recursive: true });
  writeFileSync(join(d, '.orch/lock/owner.json'), '{');
  assert.equal(acquireDirLock(d, 'new'), null);
});

test('ownerless locks recover only after ten minutes and fresh empty locks stay busy', async () => {
  const { utimesSync } = await import('node:fs');
  for (const bad of [null, '{']) {
    const d = base(), path = join(d, '.orch/lock');
    mkdirSync(path, { recursive: true });
    if (bad) writeFileSync(join(path, 'owner.json'), bad);
    assert.equal(acquireDirLock(d, 'fresh'), null);
    const old = new Date(Date.now() - 11 * 60e3); utimesSync(path, old, old);
    const lock = acquireDirLock(d, 'recovered');
    assert.ok(lock);
    lock.release();
    assert.deepEqual(readdirSync(join(d, '.orch')), []);
  }
});

test('takeover guard serializes simultaneous stale-lock contenders', async () => {
  const { spawn } = await import('node:child_process');
  const d = base(), path = join(d, '.orch/lock');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'owner.json'), JSON.stringify({ pid: 999999, token: 'dead', timeoutSec: 1, startedAt: new Date(0).toISOString() }));
  const moduleUrl = new URL('../scripts/lib/lock.mjs', import.meta.url).href;
  const gates = mkdtempSync(join(tmpdir(), 'orch-lock-gates-'));
  const contenders = Array.from({ length: 2 }, (_, i) => {
    const code = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const ownerPath = ${JSON.stringify(join(path, 'owner.json'))};
      const gates = ${JSON.stringify(gates)}, index = ${i};
      const sleep = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      const wait = (name) => { const deadline = Date.now() + 10000; while (!fs.existsSync(gates + '/' + name)) { if (Date.now() > deadline) throw new Error('gate timed out: ' + name); sleep(); } };
      const read = fs.readFileSync; let observations = 0;
      fs.readFileSync = function(file, ...args) {
        const data = read(file, ...args);
        if (file === ownerPath) {
          observations++;
          if (observations === 1) { fs.writeFileSync(gates + '/observed-' + index, ''); wait('observed-' + (1-index)); }
          if (observations === 2) { fs.writeFileSync(gates + '/rechecked-' + index, ''); wait('proceed-' + index); }
        }
        return data;
      };
      syncBuiltinESMExports();
      const { acquireDirLock } = await import(${JSON.stringify(moduleUrl)});
      process.stdout.write('ready\\n');
      process.stdin.once('data', () => {
        const lock = acquireDirLock(${JSON.stringify(d)}, 'candidate-${i}');
        process.stdout.write((lock ? 'held' : 'busy') + '\\n');
        process.stdin.once('data', () => { lock?.release(); process.exit(0); });
      });`;

    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', stderr = '';
    child.stdout.on('data', (b) => output += b);
    child.stderr.on('data', (b) => stderr += b);
    const exited = new Promise((r) => child.on('exit', (c) => r(c)));
    return { child, exited, output: () => output, stderr: () => stderr };
  });
  const until = async (predicate) => { for (let i = 0; i < 250; i++) { if (predicate()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('contender timed out'); };
  try {
    await until(() => contenders.every((c) => c.output().includes('ready')));
    for (const c of contenders) c.child.stdin.write('start\n');
    // Both contenders have already observed the same stale owner. With a guard, only
    // one reaches the second read. Without it, force the loser to remove the winner's new lock.
    await until(() => [0, 1].every((i) => existsSync(join(gates, `rechecked-${i}`))) || contenders.some((c) => c.output().includes('busy')));
    const first = existsSync(join(gates, 'rechecked-0')) ? 0 : 1;
    writeFileSync(join(gates, `proceed-${first}`), '');
    await until(() => contenders[first].output().includes('held'));
    writeFileSync(join(gates, `proceed-${1-first}`), '');
    await until(() => contenders.every((c) => /held|busy/.test(c.output())));
    assert.equal(contenders.filter((c) => c.output().includes('held')).length, 1);
    assert.equal(contenders.filter((c) => c.output().includes('busy')).length, 1);
    for (const c of contenders) c.child.stdin.write('release\n');
    for (const c of contenders) assert.equal(await c.exited, 0, c.stderr());
    assert.deepEqual(readdirSync(join(d, '.orch')), []);
  } finally { for (const c of contenders) c.child.kill('SIGKILL'); }
});

test('fresh takeover guards are busy and guards older than sixty seconds recover', async () => {
  const { utimesSync } = await import('node:fs');
  const d = base(), guard = join(d, '.orch/lock.takeover');
  mkdirSync(guard, { recursive: true });
  assert.equal(acquireDirLock(d, 'fresh'), null);
  const old = new Date(Date.now() - 61e3); utimesSync(guard, old, old);
  const lock = acquireDirLock(d, 'recovered');
  assert.ok(lock); lock.release();
  assert.deepEqual(readdirSync(join(d, '.orch')), []);
});

test('release renames the live lock before removal and reports cleanup failures', async () => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const d = base(), lock = acquireDirLock(d, 'release');
  const original = fs.rmSync, removed = [];
  const warnings = [];
  try {
    fs.rmSync = (path, ...args) => {
      removed.push(path);
      assert.notEqual(path, join(d, '.orch/lock'));
      if (String(path).includes('lock.release-')) throw new Error('simulated cleanup failure');
      return original(path, ...args);
    };
    syncBuiltinESMExports();
    assert.doesNotThrow(() => lock.release(warnings));
    assert.ok(removed.some((p) => p.includes('lock.release-')));
    assert.ok(warnings.some((w) => w.includes('simulated cleanup failure')));
    assert.equal(existsSync(join(d, '.orch/lock')), false);
  } finally { fs.rmSync = original; syncBuiltinESMExports(); }
});
