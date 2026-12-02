import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.ORCH_HOME = mkdtempSync(join(tmpdir(), 'orch-budget-'));
const { budgetCheck, getBalanceCny, localDate, observeBalance, readDeepseekKey, spentToday } = await import('../scripts/lib/budget.mjs');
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
  assert.equal(budgetCheck(10, day).ok, true);
  assert.ok(close(await observeBalance(day, 9), 11));
  const r = budgetCheck(10, day);
  assert.equal(r.ok, false);
  assert.ok(close(r.spentToday, 11));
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
