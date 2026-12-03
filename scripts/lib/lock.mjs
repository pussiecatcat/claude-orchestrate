import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code !== 'ESRCH'; }
}
function inspectLock(dir) {
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (!st) return null;
  let raw = null, owner = null;
  try { raw = readFileSync(join(dir, 'owner.json'), 'utf8'); owner = JSON.parse(raw); } catch { /* ownerless lock */ }
  if (!owner || typeof owner !== 'object' || Array.isArray(owner)) owner = null;
  return { owner, raw, ino: st.ino, dev: st.dev, mtimeMs: st.mtimeMs };
}
function stale(lock) {
  if (!lock) return false;
  if (!lock.owner) return Date.now() - lock.mtimeMs > 10 * 60e3;
  const { pid, startedAt, timeoutSec } = lock.owner;
  return !pidAlive(pid) || (Number.isFinite(timeoutSec) && Date.now() - Date.parse(startedAt) > (timeoutSec + 3600) * 1000);
}
const sameLock = (a, b) => !!a && !!b && a.ino === b.ino && a.dev === b.dev && a.raw === b.raw && a.mtimeMs === b.mtimeMs;

function clearStaleGuard(guard) {
  const st = lstatSync(guard, { throwIfNoEntry: false });
  if (!st) return true;
  if (Date.now() - st.mtimeMs <= 60e3) return false;
  rmSync(guard, { recursive: true, force: true });
  return true;
}
function takeGuard(guard) {
  try { mkdirSync(guard); return true; }
  catch (err) {
    if (err.code !== 'EEXIST') throw err;
    if (!clearStaleGuard(guard)) return false;
    try { mkdirSync(guard); return true; }
    catch (retry) { if (retry.code === 'EEXIST') return false; throw retry; }
  }
}

export function acquireDirLock(targetDir, runId, { timeoutSec = 7200 } = {}) {
  const orch = join(targetDir, '.orch');
  mkdirSync(orch, { recursive: true });
  if (lstatSync(orch).isSymbolicLink()) throw new Error('.orch 必须是实际目录');
  const lockDir = join(orch, 'lock'), guard = join(orch, 'lock.takeover');
  if (!clearStaleGuard(guard)) return null;
  const token = randomBytes(24).toString('hex');
  const tmp = mkdtempSync(join(orch, 'lock.claim-'));
  const claim = () => {
    // Existing empty, ownerless locks also require the ten-minute stale check.
    if (lstatSync(lockDir, { throwIfNoEntry: false })) return false;
    try { renameSync(tmp, lockDir); return true; }
    catch (err) { if (['EEXIST', 'ENOTEMPTY'].includes(err.code)) return false; throw err; }
  };
  try {
    writeFileSync(join(tmp, 'owner.json'), JSON.stringify({ pid: process.pid, runId, token, startedAt: new Date().toISOString(), timeoutSec }));
    if (!claim()) {
      const observed = inspectLock(lockDir);
      if (!stale(observed) || !takeGuard(guard)) return null;
      try {
        const current = inspectLock(lockDir);
        if (!sameLock(observed, current) || !stale(current)) return null;
        const retired = join(orch, `lock.stale-${randomBytes(12).toString('hex')}`);
        renameSync(lockDir, retired);
        rmSync(retired, { recursive: true, force: true });
        if (!claim()) return null;
      } finally { rmSync(guard, { recursive: true, force: true }); }
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  let released = false;
  return {
    release(warnings = null) {
      if (released) return;
      released = true;
      try {
        if (inspectLock(lockDir)?.owner?.token !== token) return;
        const retired = join(orch, `lock.release-${token}`);
        renameSync(lockDir, retired);
        rmSync(retired, { recursive: true, force: true });
      } catch (err) {
        const message = `目录锁释放失败：${err.message}`;
        if (warnings) warnings.push(message);
        else process.stderr.write(`${message}\n`);
      }
    },
  };
}
