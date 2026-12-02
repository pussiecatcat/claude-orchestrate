import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { orchHome } from './config.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmp, file);
}

const STALE_MS = 30_000;

// mkdir is atomic, so the first process to create the dir holds the lock.
export async function withFileLock(lockPath, fn, { timeoutMs = 5000 } = {}) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(lockPath);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > STALE_MS) rmSync(lockPath, { recursive: true, force: true });
      } catch { /* lock vanished between calls */ }
      if (Date.now() > deadline) throw new Error(`timed out waiting for lock ${lockPath}`);
      await sleep(20 + Math.random() * 30);
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lockPath, { recursive: true, force: true });
  }
}

export const stateDir = () => join(orchHome(), 'state');
export const quotaFile = () => join(stateDir(), 'quota.json');

export function isAvailable(quotaState, executor, now) {
  const e = quotaState?.[executor];
  if (!e?.resetAt) return true;
  return now.getTime() >= new Date(e.resetAt).getTime();
}

export async function markExhausted(executor, resetAt, now) {
  const file = quotaFile();
  await withFileLock(`${file}.lock`, () => {
    const q = readJson(file, {});
    q[executor] = { exhaustedAt: now.toISOString(), resetAt: resetAt.toISOString() };
    writeJsonAtomic(file, q);
  });
}
