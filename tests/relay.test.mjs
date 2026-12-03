import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.ORCH_VENDOR_DIR = fileURLToPath(new URL('./fake-vendor', import.meta.url));
const { loadRouting, execSpec } = await import('../scripts/lib/config.mjs');
const { buildRelayInvocation, loadArtifacts, runRelay } = await import('../scripts/lib/relay.mjs');

const r = loadRouting();
const out = () => mkdtempSync(join(tmpdir(), 'orch-relay-'));
const common = (o) => ({ briefPath: '/tmp/brief.txt', cd: '/tmp', outDir: o, timeout: '2h', stallTimeout: '10m' });

test('gemini read-only: stall timeout and Gemini.app on PATH', () => {
  const inv = buildRelayInvocation(execSpec(r, 'gemini', 'medium'), { ...common(out()), readOnly: true }, { PATH: '/usr/bin' });
  assert.ok(inv.args.includes('--read-only'));
  const i = inv.args.indexOf('--stall-timeout');
  assert.equal(inv.args[i + 1], '10m');
  assert.ok(inv.env.PATH.startsWith('/Applications/Gemini.app/Contents/Helpers:'));
  assert.equal(inv.env.ORCH_ROLE, 'executor');
});

test('deepseek: desktop entrypoint removed, model passed', () => {
  const inv = buildRelayInvocation(execSpec(r, 'deepseek', 'easy'), common(out()), { PATH: '/usr/bin', CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' });
  assert.equal(inv.env.CLAUDE_CODE_ENTRYPOINT, undefined);
  assert.equal(inv.env.ORCH_ROLE, 'executor');
  const i = inv.args.indexOf('--model');
  assert.equal(inv.args[i + 1], 'deepseek-flash');
});

test('codex outside git: skip repo check, session flag', () => {
  const inv = buildRelayInvocation(execSpec(r, 'codex', 'hard'), { ...common(out()), gitRepo: false, session: 'abc' }, {});
  assert.ok(inv.args.includes('--skip-git-repo-check'));
  assert.deepEqual(inv.args.slice(inv.args.indexOf('--session'), inv.args.indexOf('--session') + 2), ['--session', 'abc']);
  assert.equal(inv.args[inv.args.indexOf('--effort') + 1], 'ultra');
  assert.equal(inv.args[inv.args.indexOf('--model') + 1], 'gpt-6.1-sol');
});

test('writable codex runs (including resumed ones) name the workspace-write sandbox', () => {
  const inv = buildRelayInvocation(execSpec(r, 'codex', 'easy'), { ...common(out()), session: 's1' }, {});
  assert.equal(inv.args[inv.args.indexOf('--sandbox') + 1], 'workspace-write');
  const ro = buildRelayInvocation(execSpec(r, 'codex', 'easy'), { ...common(out()), readOnly: true }, {});
  assert.ok(!ro.args.includes('--sandbox'));
});

test('agy print timeout follows --timeout instead of its own 30m default', () => {
  const inv = buildRelayInvocation(execSpec(r, 'gemini', 'hard'), common(out()), {});
  assert.equal(inv.args[inv.args.indexOf('--print-timeout') + 1], '2h');
});

test('browse runs give codex network access and live web search', () => {
  const inv = buildRelayInvocation(execSpec(r, 'codex', 'medium'), { ...common(out()), network: true }, {});
  assert.ok(inv.args.includes('--network-access'));
  assert.equal(inv.args[inv.args.indexOf('--web-search') + 1], 'live');
  const plain = buildRelayInvocation(execSpec(r, 'codex', 'medium'), common(out()), {});
  assert.ok(!plain.args.includes('--network-access'));
});

test('agy session uses --conversation', () => {
  const inv = buildRelayInvocation(execSpec(r, 'gemini', 'easy'), { ...common(out()), session: 'c1' }, {});
  assert.equal(inv.args[inv.args.indexOf('--conversation') + 1], 'c1');
});

test('runRelay reads result.json from the out dir', async () => {
  const o = out();
  process.env.FAKE_CODEX_SCENARIO = 'ok';
  const res = await runRelay(buildRelayInvocation(execSpec(r, 'codex', 'easy'), common(o), process.env));
  assert.equal(res.result.status, 'completed');
  const a = loadArtifacts(res.result, 'codex');
  assert.match(a.finalMessage, /fake codex ok/);
  assert.equal(a.sessionId, 'id-codex');
});
