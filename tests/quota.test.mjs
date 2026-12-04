process.env.ORCH_ROUTING_LOCAL = new URL('./.routing-local-does-not-exist', import.meta.url).pathname;
delete process.env.ORCH_ROUTING;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadRouting } from '../scripts/lib/config.mjs';
import { classifyFailure, parseResetTime } from '../scripts/lib/quota.mjs';

const P = loadRouting().quota_patterns;
const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const codexEvents = fx('codex-usage-limit.events.jsonl');
const base = { status: 'failed', eventsText: '', stderrText: '', errorText: '', finalMessage: '' };

test('real codex usage-limit event is a quota failure with parsed reset time', () => {
  const now = new Date(2026, 11, 1, 19, 13);
  const r = classifyFailure('codex', { ...base, eventsText: codexEvents }, P, now, 60);
  assert.equal(r.kind, 'quota');
  assert.equal(r.resetAt.getTime(), new Date(2026, 11, 1, 23, 27).getTime());
});

test('reset time across midnight rolls to tomorrow', () => {
  const r = parseResetTime('try again at 12:05 AM', new Date(2026, 11, 1, 23, 50), P.codex.reset);
  assert.equal(r.getTime(), new Date(2026, 11, 2, 0, 5).getTime());
});

test('the same words inside the executor answer do not count', () => {
  const r = classifyFailure('codex', { ...base, finalMessage: "You've hit your usage limit ... try again at 11:27 PM" }, P, new Date(), 60);
  assert.equal(r.kind, 'other');
});

test('agy stall without any model output is quota-like', () => {
  assert.equal(classifyFailure('agy', { ...base, status: 'stalled', modelCalls: 0 }, P, new Date(), 60).kind, 'quota');
  // made model calls, then sat in a long tool step: a real stall, not quota
  assert.equal(classifyFailure('agy', { ...base, status: 'stalled', modelCalls: 12 }, P, new Date(), 60).kind, 'other');
});

test('deepseek 402 is quota with default retry', () => {
  const now = new Date(2026, 11, 2, 10, 0);
  const r = classifyFailure('claude', { ...base, stderrText: 'API Error: 402 Insufficient Balance' }, P, now, 60);
  assert.equal(r.kind, 'quota');
  assert.equal(r.resetAt.getTime(), now.getTime() + 60 * 60e3);
});

test('missing CLI is unavailable, success is ok, anything else is other', () => {
  assert.equal(classifyFailure('codex', { ...base, status: 'codex_unavailable' }, P, new Date(), 60).kind, 'unavailable');
  assert.equal(classifyFailure('codex', { ...base, status: 'completed' }, P, new Date(), 60).kind, 'ok');
  assert.equal(classifyFailure('claude', { ...base, stderrText: 'TypeError: boom' }, P, new Date(), 60).kind, 'other');
});

test('dated reset form (another day) is parsed', () => {
  const r = parseResetTime('try again at Dec 5th, 2026 3:04 PM.', new Date(2026, 11, 2, 10, 0), P.codex.reset);
  assert.equal(r.getTime(), new Date(2026, 11, 5, 15, 4).getTime());
});

test('a stray word like "quota project" in agy logs is not a quota failure', () => {
  const r = classifyFailure('agy', { ...base, errorText: 'W1202 auth.go:12] using quota project from ADC' }, P, new Date(), 60);
  assert.equal(r.kind, 'other');
});

test('a reset pattern without a capture group finds no reset time instead of throwing', async () => {
  const { parseResetTime } = await import('../scripts/lib/quota.mjs');
  assert.equal(parseResetTime('please try again at 3:00 PM', new Date(), 'try again at'), null);
});
