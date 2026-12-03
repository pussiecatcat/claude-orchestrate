process.env.ORCH_ROUTING_LOCAL = new URL('./.routing-local-does-not-exist', import.meta.url).pathname;
delete process.env.ORCH_ROUTING;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

process.env.ORCH_HOME = mkdtempSync(join(tmpdir(), 'orch-state-'));
const { isAvailable, markExhausted, readJson, quotaFile, writeJsonAtomic } = await import('../scripts/lib/state.mjs');
const stateUrl = new URL('../scripts/lib/state.mjs', import.meta.url).href;

test('isAvailable respects resetAt', () => {
  const q = { codex: { resetAt: '2026-12-02T10:00:00Z' } };
  assert.equal(isAvailable(q, 'codex', new Date('2026-12-02T09:00:00Z')), false);
  assert.equal(isAvailable(q, 'codex', new Date('2026-12-02T10:00:01Z')), true);
  assert.equal(isAvailable(q, 'gemini', new Date('2026-12-02T09:00:00Z')), true);
});

test('readJson falls back on missing or broken files', () => {
  const f = join(process.env.ORCH_HOME, 'broken.json');
  assert.deepEqual(readJson(f, { a: 1 }), { a: 1 });
  writeJsonAtomic(f, { ok: true });
  assert.deepEqual(readJson(f, null), { ok: true });
});

test('markExhausted records resetAt', async () => {
  await markExhausted('codex', new Date('2026-12-02T23:27:00Z'), new Date('2026-12-02T19:00:00Z'));
  const q = readJson(quotaFile(), {});
  assert.equal(q.codex.resetAt, '2026-12-02T23:27:00.000Z');
  assert.equal(q.codex.exhaustedAt, '2026-12-02T19:00:00.000Z');
});

test('8 concurrent processes do not lose writes', async () => {
  await Promise.all(Array.from({ length: 8 }, (_, i) => new Promise((res, rej) => {
    const code = `const m = await import(${JSON.stringify(stateUrl)}); await m.markExhausted('par${i}', new Date(Date.now()+3600e3), new Date());`;
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env: process.env, stdio: 'inherit' });
    p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`child ${i} exited ${c}`))));
  })));
  const q = readJson(quotaFile(), null);
  assert.ok(q, 'quota.json parses');
  for (let i = 0; i < 8; i++) assert.ok(q[`par${i}`], `par${i} present`);
});

test('bad quota entries are available with warnings, while valid entries remain', async () => {
  const { readQuota } = await import('../scripts/lib/state.mjs');
  const { writeFileSync } = await import('node:fs');
  assert.equal(isAvailable({ codex: { resetAt: 'garbage' } }, 'codex', new Date()), true);
  writeJsonAtomic(quotaFile(), { codex: { resetAt: 'garbage' }, gemini: { resetAt: '2099-01-01T00:00:00Z' }, deepseek: null });
  const warnings = [], q = readQuota(warnings);
  assert.deepEqual(Object.keys(q), ['gemini']);
  assert.equal(warnings.length, 2);
  writeFileSync(quotaFile(), '{bad');
  const more = [];
  assert.deepEqual(readQuota(more), {});
  assert.match(more[0], /无法读取/);
});
