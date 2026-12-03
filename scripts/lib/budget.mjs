import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { stateDir, withFileLock, writeJsonAtomic } from './state.mjs';

const pad = (n) => String(n).padStart(2, '0');
export const localDate = (now) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

export function readDeepseekKey(envFile = process.env.ORCH_DEEPSEEK_ENV ?? join(homedir(), '.deepseek', '.env')) {
  try {
    for (const line of readFileSync(envFile, 'utf8').split('\n')) {
      const m = /^\s*(?:export\s+)?DEEPSEEK_API_KEY\s*=\s*(.*?)\s*$/.exec(line);
      if (!m) continue;
      const quoted = /^(['"])(.*?)\1(?:\s*#.*)?$/.exec(m[1]);
      const value = quoted ? quoted[2] : m[1].replace(/\s*#.*$/, '').trim();
      return value || null;
    }
  } catch { /* missing file */ }
  return null;
}

export async function getBalanceCny(key, { url = process.env.ORCH_BALANCE_URL ?? 'https://api.deepseek.com/user/balance', fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('balance request timed out')); }, timeoutMs);
  });
  try {
    const body = await Promise.race([timeout, (async () => {
      if (String(url).startsWith('file://')) return JSON.parse(await readFile(new URL(url), 'utf8'));
      const res = await fetchImpl(url, { signal: controller.signal, headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
      if (!res.ok) throw new Error(`balance request failed: HTTP ${res.status}`);
      return res.json();
    })()]);
    const cny = body.balance_infos?.find((b) => b.currency === 'CNY');
    if (!cny) throw new Error('no CNY balance in response');
    const balance = Number(cny.total_balance);
    if (!['number', 'string'].includes(typeof cny.total_balance) || String(cny.total_balance).trim() === '' || !Number.isFinite(balance)) throw new Error('CNY balance must be a finite number');
    return balance;
  } finally { clearTimeout(timer); }
}

const spendFile = () => join(stateDir(), 'spend.json');
const round = (x) => Math.round(x * 1e6) / 1e6;
const spentOf = (e) => (e ? Math.max(0, round(e.dayStart - e.last)) : 0);
function readSpend() {
  const file = spendFile();
  let s;
  try { s = JSON.parse(readFileSync(file, 'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return {}; throw new Error(`预算记录无法读取 ${file}：${err.message}`); }
  if (!s || typeof s !== 'object' || Array.isArray(s) || Object.values(s).some((e) => !e || !Number.isFinite(e.dayStart) || !Number.isFinite(e.last))) throw new Error(`预算记录格式错误：${file}`);
  return s;
}
export const spentToday = (dateStr) => spentOf(readSpend()[dateStr]);
function recordBalance(dateStr, balance) {
  if (!Number.isFinite(balance)) throw new Error('balance must be finite');
  const s = readSpend();
  const e = s[dateStr];
  if (!e) s[dateStr] = { dayStart: balance, last: balance };
  else {
    if (balance > e.last) e.dayStart = round(e.dayStart + balance - e.last);
    e.last = balance;
  }
  writeJsonAtomic(spendFile(), s);
  return spentOf(s[dateStr]);
}
export async function observeBalance(dateStr, balance) {
  return withFileLock(`${spendFile()}.lock`, () => recordBalance(dateStr, balance));
}
// Both the observation and its accounting are serialized. Date is sampled after the observation.
export async function observeCurrentBalance(key, { now = () => new Date(), ...options } = {}) {
  return withFileLock(`${spendFile()}.lock`, async () => {
    const balance = await getBalanceCny(key, options);
    return recordBalance(localDate(now()), balance);
  }, { timeoutMs: 30_000 });
}
