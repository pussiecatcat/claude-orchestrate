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
  assert.deepEqual([cx.model, cx.effort], ['gpt-6.1-sol', 'ultra']);
  const cm = resolveChain(r, 'write', 'medium').find((s) => s.executor === 'codex');
  assert.deepEqual([cm.model, cm.effort], ['gpt-6.1-sol', 'xhigh']);
  const ce = resolveChain(r, 'write', 'easy').find((s) => s.executor === 'codex');
  assert.deepEqual([ce.model, ce.effort], ['gpt-6.1-sol', 'high']);
  for (const lv of ['easy', 'medium', 'hard']) assert.equal(resolveChain(r, 'write', lv).find((s) => s.executor === 'deepseek').model, 'deepseek-flash');
});

test('plan goes to gemini first; gemini tiers: neon high / neon xhigh / carbon', () => {
  assert.deepEqual(names(resolveChain(r, 'plan', 'hard')), ['gemini', 'codex', 'deepseek']);
  assert.equal(resolveChain(r, 'plan', 'easy')[0].model, 'gemini-4-neon-high');
  assert.equal(resolveChain(r, 'plan', 'medium')[0].model, 'gemini-4-neon-xhigh');
  assert.equal(resolveChain(r, 'plan', 'hard')[0].model, 'gemini-4-carbon-high');
  assert.ok(r.read_only_types.includes('plan'));
});

test('hard reading uses Neon XHigh, not the slow and costly Carbon', () => {
  assert.equal(resolveChain(r, 'read-visual', 'hard')[0].model, 'gemini-4-neon-xhigh');
  assert.equal(resolveChain(r, 'read-text', 'hard')[0].model, 'gemini-4-neon-xhigh');
  assert.equal(resolveChain(r, 'read-visual', 'easy')[0].model, 'gemini-4-neon-high');
  assert.equal(resolveChain(r, 'review', 'hard', { exclude: ['codex'] })[0].model, 'gemini-4-carbon-high');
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
