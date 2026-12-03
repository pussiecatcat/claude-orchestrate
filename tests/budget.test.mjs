process.env.ORCH_ROUTING_LOCAL = new URL('./.routing-local-does-not-exist', import.meta.url).pathname;
delete process.env.ORCH_ROUTING;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.ORCH_HOME = mkdtempSync(join(tmpdir(), 'orch-budget-'));
const { getBalanceCny, localDate, observeBalance, readDeepseekKey, spentToday } = await import('../scripts/lib/budget.mjs');
const close = (a, b) => Math.abs(a - b) < 1e-9;

test('getBalanceCny picks the CNY entry', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ balance_infos: [{ currency: 'USD', total_balance: '1' }, { currency: 'CNY', total_balance: '8.66' }] }) });
  assert.equal(await getBalanceCny('k', { fetchImpl }), 8.66);
});

// The balance API lags by minutes, so spend = first balance seen today - latest balance.
test('spend is measured against the first balance seen that day', async () => {
  const day = '2026-12-02';
  assert.equal(await observeBalance(day, 20), 0);
  assert.equal(await observeBalance(day, 20), 0); // lagging: no change yet
  assert.ok(close(await observeBalance(day, 17.5), 2.5));
  assert.ok(close(spentToday(day), 2.5));
  assert.ok(close(await observeBalance(day, 9), 11));
  assert.ok(close(spentToday(day), 11));
  assert.equal(spentToday('2026-12-03'), 0);
});

test('a top-up during the day is not counted as negative spend', async () => {
  const day = '2026-12-04';
  await observeBalance(day, 10);
  await observeBalance(day, 8); // spent 2
  assert.ok(close(await observeBalance(day, 58), 2)); // topped up 50
  assert.ok(close(await observeBalance(day, 57), 3));
});

test('readDeepseekKey reads the env file', () => {
  const f = join(process.env.ORCH_HOME, '.env');
  writeFileSync(f, '# comment\nDEEPSEEK_API_KEY=sk-test\n');
  assert.equal(readDeepseekKey(f), 'sk-test');
  assert.equal(readDeepseekKey(join(process.env.ORCH_HOME, 'missing.env')), null);
});

test('localDate uses the local calendar day', () => {
  assert.equal(localDate(new Date(2026, 11, 2, 0, 30)), '2026-12-02');
});

test('balance timeout and invalid numeric balances fail, including local JSON', async () => {
  await assert.rejects(getBalanceCny('k', { timeoutMs: 20, fetchImpl: async () => new Promise(() => {}) }), /timed out/);
  for (const value of ['NaN', 'Infinity', '', null, {}]) {
    await assert.rejects(getBalanceCny('k', { fetchImpl: async () => ({ ok: true, json: async () => ({ balance_infos: [{ currency: 'CNY', total_balance: value }] }) }) }), /finite/);
  }
  const file = join(process.env.ORCH_HOME, 'balance.json');
  writeFileSync(file, JSON.stringify({ balance_infos: [{ currency: 'CNY', total_balance: '12.3' }] }));
  const { pathToFileURL } = await import('node:url');
  assert.equal(await getBalanceCny('k', { url: pathToFileURL(file).href }), 12.3);
});

test('observation and accounting share a lock and sample the day after observation', async () => {
  const { observeCurrentBalance } = await import('../scripts/lib/budget.mjs');
  let active = 0, max = 0, calls = 0;
  const values = [30, 27, 25];
  let time = new Date(2027, 0, 1, 23, 59, 59);
  const fetchImpl = async () => {
    max = Math.max(max, ++active);
    const value = values[calls++];
    await new Promise((r) => setTimeout(r, 25));
    time = new Date(2027, 0, 2, 0, 0, 1);
    active--;
    return { ok: true, json: async () => ({ balance_infos: [{ currency: 'CNY', total_balance: value }] }) };
  };
  const results = await Promise.all(Array.from({ length: 3 }, () => observeCurrentBalance('key', { fetchImpl, now: () => time })));
  assert.equal(max, 1);
  assert.deepEqual(results.slice().sort((a, b) => a - b), [0, 3, 5]);
  assert.equal(spentToday('2027-01-01'), 0);
  assert.equal(spentToday('2027-01-02'), 5);
});

test('corrupt spend records fail instead of becoming an empty ledger', async () => {
  const file = join(process.env.ORCH_HOME, 'state/spend.json');
  const { readFileSync } = await import('node:fs');
  const saved = readFileSync(file, 'utf8');
  try {
    for (const bad of ['{', '[]', '{"2026-12-02":{"dayStart":"bad","last":3}}']) {
      writeFileSync(file, bad);
      assert.throws(() => spentToday('2026-12-02'), /预算记录/);
      await assert.rejects(observeBalance('2026-12-02', 10), /预算记录/);
      assert.equal(readFileSync(file, 'utf8'), bad);
    }
  } finally { writeFileSync(file, saved); }
});

test('unquoted key strips trailing comments while quoted hashes are retained', () => {
  const file = join(process.env.ORCH_HOME, 'comment.env');
  for (const [line, key] of [["DEEPSEEK_API_KEY=sk-test # comment", 'sk-test'], ['DEEPSEEK_API_KEY="sk-#test" # comment', 'sk-#test'], ["export DEEPSEEK_API_KEY='sk-test'", 'sk-test']]) {
    writeFileSync(file, line);
    assert.equal(readDeepseekKey(file), key);
  }
});
