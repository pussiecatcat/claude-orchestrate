import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJson, stateDir, withFileLock, writeJsonAtomic } from './state.mjs';

const pad = (n) => String(n).padStart(2, '0');
export const localDate = (now) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

export function readDeepseekKey(envFile = process.env.ORCH_DEEPSEEK_ENV ?? join(homedir(), '.deepseek', '.env')) {
  try {
    for (const line of readFileSync(envFile, 'utf8').split('\n')) {
      const m = /^\s*(?:export\s+)?DEEPSEEK_API_KEY\s*=\s*(.+?)\s*$/.exec(line);
      if (m) return m[1].replace(/^['"]|['"]$/g, '');
    }
  } catch { /* missing file */ }
  return null;
}

export async function getBalanceCny(key, { url = process.env.ORCH_BALANCE_URL ?? 'https://api.deepseek.com/user/balance', fetchImpl = fetch } = {}) {
  const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`balance request failed: HTTP ${res.status}`);
  const body = await res.json();
  const cny = body.balance_infos?.find((b) => b.currency === 'CNY');
  if (!cny) throw new Error('no CNY balance in response');
  return Number(cny.total_balance);
}

// DeepSeek's balance endpoint lags by several minutes, so a before/after diff around one run
// reads 0. Instead track, per local day, the first balance seen (dayStart) and the latest one:
// spent today = dayStart - latest. A balance that goes UP is a top-up: shift dayStart by the
// same amount so earlier spend is kept. Shape: { "YYYY-MM-DD": { dayStart, last } }.
const spendFile = () => join(stateDir(), 'spend.json');
const round = (x) => Math.round(x * 1e6) / 1e6;
const spentOf = (e) => (e ? Math.max(0, round(e.dayStart - e.last)) : 0);

export const spentToday = (dateStr) => spentOf(readJson(spendFile(), {})[dateStr]);

export async function observeBalance(dateStr, balance) {
  const file = spendFile();
  return withFileLock(`${file}.lock`, () => {
    const s = readJson(file, {});
    const e = s[dateStr];
    if (!e || typeof e !== 'object') s[dateStr] = { dayStart: balance, last: balance };
    else {
      if (balance > e.last) e.dayStart = round(e.dayStart + (balance - e.last));
      e.last = balance;
    }
    writeJsonAtomic(file, s);
    return spentOf(s[dateStr]);
  });
}

export function budgetCheck(limitCny, dateStr) {
  const spent = spentToday(dateStr);
  return { ok: spent < limitCny, spentToday: spent };
}
