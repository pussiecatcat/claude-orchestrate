process.env.ORCH_ROUTING_LOCAL = new URL('./.routing-local-does-not-exist', import.meta.url).pathname;
delete process.env.ORCH_ROUTING;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRouting, resolveChain } from '../scripts/lib/config.mjs';

const r = loadRouting();
const names = (chain) => chain.map((s) => s.executor);

test('hard writing goes to codex first', () => {
  assert.deepEqual(names(resolveChain(r, 'write', 'hard')), ['codex', 'gemini', 'deepseek']);
});

test('easy writing goes to gemini first', () => {
  assert.equal(resolveChain(r, 'write', 'easy')[0].executor, 'gemini');
});

test('read-visual never includes deepseek, even if listed', () => {
  assert.ok(!names(resolveChain(r, 'read-visual', 'medium')).includes('deepseek'));
  const r2 = structuredClone(r);
  r2.routes['read-visual']['*'] = ['gemini', 'deepseek', 'codex'];
  assert.deepEqual(names(resolveChain(r2, 'read-visual', 'medium')), ['gemini', 'codex']);
});

test('review excludes the author', () => {
  assert.equal(resolveChain(r, 'review', 'medium', { exclude: ['codex'] })[0].executor, 'gemini');
});

test('review needing vision drops deepseek and the author', () => {
  assert.deepEqual(names(resolveChain(r, 'review', 'hard', { exclude: ['gemini'], needsVision: true })), ['codex']);
});

test('level settings are applied', () => {
  const ds = resolveChain(r, 'write', 'easy').find((s) => s.executor === 'deepseek');
  assert.equal(ds.model, 'deepseek-flash');
  assert.equal(ds.paid, true);
  assert.equal(ds.relay, 'claude');
  const gm = resolveChain(r, 'write', 'easy').find((s) => s.executor === 'gemini');
  assert.equal(gm.binDir, '/Applications/Gemini.app/Contents/Helpers');
  const cx = resolveChain(r, 'code', 'hard')[0];
  assert.deepEqual([cx.model, cx.effort], [undefined, 'xhigh']);
  const cm = resolveChain(r, 'write', 'medium').find((s) => s.executor === 'codex');
  assert.deepEqual([cm.model, cm.effort], [undefined, 'high']);
  const ce = resolveChain(r, 'write', 'easy').find((s) => s.executor === 'codex');
  assert.deepEqual([ce.model, ce.effort], [undefined, 'medium']);
  for (const lv of ['medium', 'hard']) assert.equal(resolveChain(r, 'write', lv).find((s) => s.executor === 'deepseek').model, 'deepseek-v4-pro');
});

test('plan goes to gemini first and uses agy default models', () => {
  assert.deepEqual(names(resolveChain(r, 'plan', 'hard')), ['gemini', 'codex', 'deepseek']);
  assert.equal(resolveChain(r, 'plan', 'easy')[0].model, undefined);
  assert.equal(resolveChain(r, 'plan', 'medium')[0].model, undefined);
  assert.equal(resolveChain(r, 'plan', 'hard')[0].model, undefined);
  assert.ok(r.read_only_types.includes('plan'));
});

test('default reading uses agy default models', () => {
  assert.equal(resolveChain(r, 'read-visual', 'hard')[0].model, undefined);
  assert.equal(resolveChain(r, 'read-text', 'hard')[0].model, undefined);
  assert.equal(resolveChain(r, 'read-visual', 'easy')[0].model, undefined);
  assert.equal(resolveChain(r, 'review', 'hard', { exclude: ['codex'] })[0].model, undefined);
});

test('copy consults gemini first and is read-only; browse never reaches deepseek', () => {
  assert.deepEqual(names(resolveChain(r, 'copy', 'medium')), ['gemini', 'codex', 'deepseek']);
  assert.ok(r.read_only_types.includes('copy'));
  assert.deepEqual(names(resolveChain(r, 'browse', 'medium')), ['codex', 'gemini']);
  assert.ok(!r.read_only_types.includes('browse'));
});

test('unknown type or level throws', () => {
  assert.throws(() => resolveChain(r, 'bogus', 'easy'), /unknown type/);
  assert.throws(() => resolveChain(r, 'write', 'extreme'), /unknown level/);
});

test('model overrides shallow-merge a level rather than replacing its other fields', async () => {
  const { execSpec } = await import('../scripts/lib/config.mjs');
  const c = structuredClone(r);
  c.executors.codex.levels.hard = { model: 'base-model', effort: 'high' };
  c.model_overrides = { write: { codex: { hard: { effort: 'xhigh' } } } };
  assert.deepEqual([execSpec(c, 'codex', 'hard', 'write').model, execSpec(c, 'codex', 'hard', 'write').effort], ['base-model', 'xhigh']);
  c.model_overrides.write.codex.hard = { model: 'override' };
  assert.equal(execSpec(c, 'codex', 'hard', 'write').effort, 'high');
});

test('invalid configuration fields are rejected with their configuration path', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const file = join(mkdtempSync(join(tmpdir(), 'config-')), 'routing.json');
  const cases = [
    (c) => c.version = 9,
    (c) => c.routes.bogus = { '*': ['codex'] },
    (c) => c.routes.write.easy = ['missing'],
    (c) => c.vision_types.push('bogus'),
    (c) => c.read_only_types.push('bogus'),
    (c) => c.network_types.push('bogus'),
    (c) => c.executors.codex.relay = 'other',
    (c) => c.executors.codex.levels.extreme = {},
    (c) => c.routes.write.extreme = ['codex'],
    (c) => c.default_timeout = '',
    (c) => c.agy_stall_timeout = '3min',
    (c) => c.deepseek_daily_budget_cny = 0,
    (c) => c.deepseek_daily_budget_cny = '10',
    (c) => c.quota_patterns.codex.reset = '[',
    (c) => c.quota_patterns.codex.reset = 'try again at',
    (c) => c.staging_max_mb = 'unlimited',
    (c) => c.default_retry_minutes = 'oops',
    (c) => c.summary_max_chars = -1,
    (c) => c.summary_max_chars = 1.5,
    (c) => c.model_overrides = { bogus: { codex: { hard: {} } } },
    (c) => c.model_overrides = { write: { missing: { hard: {} } } },
    (c) => c.model_overrides = { write: { codex: { extreme: {} } } },
  ];
  for (const mutate of cases) {
    const c = structuredClone(r); mutate(c);
    writeFileSync(file, JSON.stringify(c));
    assert.throws(() => loadRouting(file), (err) => err.message.includes(file));
  }
});

test('personal example merges recursively, replaces arrays, and validates', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execSpec } = await import('../scripts/lib/config.mjs');
  const missing = process.env.ORCH_ROUTING_LOCAL;
  try {
    process.env.ORCH_ROUTING_LOCAL = new URL('../config/routing.local.example.json', import.meta.url).pathname;
    const c = loadRouting();
    assert.equal(execSpec(c, 'codex', 'hard', 'code').model, 'gpt-6.1-sol');
    assert.equal(execSpec(c, 'codex', 'hard', 'code').effort, 'ultra');
    assert.equal(execSpec(c, 'gemini', 'hard', 'write').model, 'gemini-4-carbon-high');
    assert.equal(execSpec(c, 'gemini', 'hard', 'read-text').model, 'gemini-4-neon-xhigh');
    assert.equal(execSpec(c, 'gemini', 'hard', 'read-visual').model, 'gemini-4-neon-xhigh');
    for (const lv of ['easy', 'medium', 'hard']) assert.equal(execSpec(c, 'deepseek', lv).model, 'deepseek-flash');
    assert.deepEqual(c.routes, r.routes);
    const file = join(mkdtempSync(join(tmpdir(), 'local-')), 'override.json');
    writeFileSync(file, JSON.stringify({ routes: { code: { easy: ['codex'] } }, deepseek_daily_budget_cny: 17 }));
    process.env.ORCH_ROUTING_LOCAL = file;
    const merged = loadRouting();
    assert.deepEqual(merged.routes.code.easy, ['codex']);
    assert.deepEqual(merged.routes.code.hard, r.routes.code.hard);
    assert.equal(merged.deepseek_daily_budget_cny, 17);
    writeFileSync(file, '{broken');
    assert.throws(() => loadRouting(), (err) => err.message.includes(file));
  } finally { process.env.ORCH_ROUTING_LOCAL = missing; }
});

test('default personal override is read from the selected ORCH_HOME and missing overrides are optional', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const savedHome = process.env.ORCH_HOME, savedLocal = process.env.ORCH_ROUTING_LOCAL;
  try {
    process.env.ORCH_HOME = mkdtempSync(join(tmpdir(), 'orch-local-home-'));
    delete process.env.ORCH_ROUTING_LOCAL;
    assert.equal(loadRouting().deepseek_daily_budget_cny, 10);
    writeFileSync(join(process.env.ORCH_HOME, 'routing.local.json'), JSON.stringify({ deepseek_daily_budget_cny: 31 }));
    assert.equal(loadRouting().deepseek_daily_budget_cny, 31);
  } finally {
    if (savedHome === undefined) delete process.env.ORCH_HOME; else process.env.ORCH_HOME = savedHome;
    process.env.ORCH_ROUTING_LOCAL = savedLocal;
  }
});
