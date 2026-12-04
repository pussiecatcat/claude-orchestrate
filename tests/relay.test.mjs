process.env.ORCH_ROUTING_LOCAL = new URL('./.routing-local-does-not-exist', import.meta.url).pathname;
delete process.env.ORCH_ROUTING;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.ORCH_VENDOR_DIR = fileURLToPath(new URL('./fake-vendor', import.meta.url));
const { loadRouting, execSpec } = await import('../scripts/lib/config.mjs');
const { buildRelayInvocation, loadArtifacts, runRelay } = await import('../scripts/lib/relay.mjs');

process.env.ORCH_DEEPSEEK_ENV = new URL('./missing-deepseek.env', import.meta.url).pathname;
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
  assert.equal(inv.args[inv.args.indexOf('--effort') + 1], 'xhigh');
  assert.ok(!inv.args.includes('--model'));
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

test('agy counts generation calls across the entire log and chunk boundaries', async () => {
  const { writeFileSync } = await import('node:fs');
  const { countModelCalls, readTail } = await import('../scripts/lib/relay.mjs');
  const file = join(out(), 'agy.log');
  writeFileSync(file, 'x'.repeat(65530) + 'streamGenerateContent\n' + 'x'.repeat(3 * 1024 * 1024) + '\nW1203 quota project\n');
  assert.equal(countModelCalls(file), 1);
  assert.equal(readTail(file), 'W1203 quota project\n');
  assert.equal(countModelCalls(join(out(), 'missing')), null);
  assert.equal(countModelCalls(out()), null);
  const a = loadArtifacts({ status: 'stalled', logPath: file }, 'agy');
  assert.equal(a.modelCalls, 1);
  const { classifyFailure } = await import('../scripts/lib/quota.mjs');
  assert.equal(classifyFailure('agy', a, r.quota_patterns, new Date()).kind, 'other');
  assert.equal(classifyFailure('agy', loadArtifacts({ status: 'stalled' }, 'agy'), r.quota_patterns, new Date()).kind, 'other');
});

test('deepseek relay gets the same account as balance tracking', async () => {
  const { writeFileSync } = await import('node:fs');
  const file = join(out(), '.env');
  writeFileSync(file, 'DEEPSEEK_API_KEY=sk-local # account\n');
  const inv = buildRelayInvocation(execSpec(r, 'deepseek', 'easy'), common(out()), { ORCH_DEEPSEEK_ENV: file, ANTHROPIC_AUTH_TOKEN: 'global', ANTHROPIC_BASE_URL: 'https://other' });
  assert.equal(inv.env.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
  assert.equal(inv.env.ANTHROPIC_AUTH_TOKEN, 'sk-local');
});

test('fake relay rejects unknown flags and refuses writes in read-only mode', async () => {
  const inv = buildRelayInvocation(execSpec(r, 'codex', 'easy'), common(out()), process.env);
  inv.args.push('--unknown-option');
  assert.equal((await runRelay(inv)).exitCode, 2);
  const o = out();
  const ro = buildRelayInvocation(execSpec(r, 'codex', 'easy'), { ...common(o), cd: o, readOnly: true }, { ...process.env, FAKE_CODEX_WRITE: 'illegal.md' });
  const res = await runRelay(ro);
  assert.equal(res.result.status, 'failed');
  const { existsSync } = await import('node:fs');
  assert.equal(existsSync(join(o, 'illegal.md')), false);
});

test('aborting a relay clears the pending SIGKILL timer when the child exits', async () => {
  const { existsSync } = await import('node:fs');
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
  const killTimers = new Set();
  const controller = new AbortController(), o = out();
  const inv = buildRelayInvocation(execSpec(r, 'codex', 'easy'), common(o), { ...process.env, FAKE_CODEX_SCENARIO: 'hang' });
  let relay;
  try {
    globalThis.setTimeout = (fn, ms, ...args) => { const timer = originalSet(fn, ms, ...args); if (ms === 500) killTimers.add(timer); return timer; };
    globalThis.clearTimeout = (timer) => { killTimers.delete(timer); return originalClear(timer); };
    relay = runRelay(inv, { signal: controller.signal });
    for (let i = 0; i < 250 && !existsSync(join(o, 'env.json')); i++) await new Promise((r) => originalSet(r, 10));
    assert.ok(existsSync(join(o, 'env.json')));
    controller.abort();
    assert.equal(killTimers.size, 1);
    await relay;
    assert.equal(killTimers.size, 0);
  } finally {
    controller.abort();
    if (relay) await relay;
    for (const timer of killTimers) originalClear(timer);
    globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear;
  }
});

test('a DeepSeek answer split over several messages is put back together', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orch-claude-'));
  const events = join(dir, 'events.jsonl');
  const msg = (...text) => JSON.stringify({ type: 'assistant', message: { content: text.map((t) => ({ type: 'text', text: t })) } });
  writeFileSync(events, [
    msg('[进度] 开始 1\n先读材料。'),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read' }] } }),
    msg('<<<SUMMARY>>>\n结论：必须改：无。\n<<<FULL>>>\n## 一、问题清单\n前半段，以及'),
    msg('后半段。\n## 八、总体结论\n通过。'),
    '{"type":"result"',
  ].join('\n'));
  const a = loadArtifacts({ status: 'completed', finalMessage: '后半段。\n## 八、总体结论\n通过。', eventsPath: events }, 'claude');
  assert.equal(a.finalMessage, '<<<SUMMARY>>>\n结论：必须改：无。\n<<<FULL>>>\n## 一、问题清单\n前半段，以及后半段。\n## 八、总体结论\n通过。');
  // A whole answer, or another relay, is left as the relay gave it.
  assert.equal(loadArtifacts({ status: 'completed', finalMessage: '<<<SUMMARY>>>\nx\n<<<FULL>>>\ny', eventsPath: events }, 'claude').finalMessage, '<<<SUMMARY>>>\nx\n<<<FULL>>>\ny');
  assert.equal(loadArtifacts({ status: 'completed', finalMessage: 'tail', eventsPath: events }, 'codex').finalMessage, 'tail');
});

test('aborting kills tools of the relay that ignore SIGTERM, even after the relay itself exits', async () => {
  const { existsSync, readFileSync } = await import('node:fs');
  const controller = new AbortController(), o = out();
  const inv = buildRelayInvocation(execSpec(r, 'codex', 'easy'), common(o), { ...process.env, FAKE_CODEX_SCENARIO: 'stubborn-hang' });
  const relay = runRelay(inv, { signal: controller.signal });
  for (let i = 0; i < 250 && !existsSync(join(o, 'tool.pid')); i++) await new Promise((res) => setTimeout(res, 10));
  const pid = Number(readFileSync(join(o, 'tool.pid'), 'utf8'));
  await new Promise((res) => setTimeout(res, 100));
  controller.abort();
  await relay;
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    try { process.kill(pid, 0); await new Promise((res) => setTimeout(res, 20)); } catch { alive = false; }
  }
  if (alive) process.kill(pid, 'SIGKILL');
  assert.equal(alive, false);
});
