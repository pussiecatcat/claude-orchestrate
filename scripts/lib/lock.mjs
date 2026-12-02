import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_LOCK_AGE_MS = 12 * 3600e3;

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // exists but owned by someone else
  }
}

function tryCreate(lockDir, runId) {
  try {
    mkdirSync(lockDir);
  } catch (err) {
    if (err.code === 'EEXIST') return false;
    throw err;
  }
  writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, runId, startedAt: new Date().toISOString() }));
  return true;
}

// One writer per target folder. Returns { release } or null when another live run holds it.
export function acquireDirLock(targetDir, runId) {
  const orch = join(targetDir, '.orch');
  mkdirSync(orch, { recursive: true });
  const lockDir = join(orch, 'lock');
  if (!tryCreate(lockDir, runId)) {
    let owner = null;
    try {
      owner = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8'));
    } catch { /* half-written lock: treat as stale */ }
    // Held by a live process, unless it is older than any real run (the PID may have been reused after a reboot).
    const age = owner ? Date.now() - Date.parse(owner.startedAt) : Infinity;
    if (owner && pidAlive(owner.pid) && age < MAX_LOCK_AGE_MS) return null;
    rmSync(lockDir, { recursive: true, force: true });
    if (!tryCreate(lockDir, runId)) return null;
  }
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      rmSync(lockDir, { recursive: true, force: true });
    },
  };
}
