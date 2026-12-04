import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';

const git = (cd, args) => execFileSync('git', ['-C', cd, '-c', 'core.quotePath=false', ...args], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).toString();

// A link is hashed by where it points, not by the file it reaches; a file's mode counts too.
function contentHash(abs) {
  try {
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) return createHash('sha1').update(`link:${readlinkSync(abs)}`).digest('hex');
    if (!st.isFile()) return null;
    return createHash('sha1').update(`${st.mode & 0o777}:`).update(readFileSync(abs)).digest('hex');
  } catch {
    return null;
  }
}

// Dirty files under cd: Map<path relative to cd, { code, sha1 }>. Paths are unquoted (Chinese names
// stay readable), renames are keyed by the new path, and the dispatcher's own .orch/ is excluded.
// The content hash lets a file the user had already modified still show up if the executor edits it.
export function gitStatus(cd) {
  const prefix = git(cd, ['rev-parse', '--show-prefix']).replace(/\r?\n$/, '');
  const parts = git(cd, ['status', '--porcelain=v1', '-z', '-uall', '--', '.']).split('\0');
  const out = new Map();
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const repoPath = entry.slice(3);
    const renamed = code.includes('R');
    const old = (renamed || code.includes('C')) ? parts[++i] : null;
    if (renamed && old?.startsWith(prefix)) {
      const relOld = old.slice(prefix.length);
      if (relOld !== '.orch' && !relOld.startsWith('.orch/')) out.set(relOld, { code: ' D', sha1: null });
    }
    const rel = repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : repoPath;
    if (rel === '.orch' || rel.startsWith('.orch/')) continue;
    out.set(rel, { code: renamed || code.includes('C') ? 'A ' : code, sha1: contentHash(join(cd, rel)) });
  }
  return out;
}

export function gitDiffChanges(before, after) {
  const added = [], modified = [], deleted = [];
  for (const [rel, cur] of after) {
    const prev = before.get(rel);
    if (prev && prev.code === cur.code && prev.sha1 === cur.sha1) continue;
    if (cur.code.includes('?') || cur.code.includes('A')) added.push(rel);
    else if (cur.code.includes('D')) deleted.push(rel);
    else modified.push(rel);
  }
  // a file the user had dirty that the executor restored to HEAD
  for (const [rel, prev] of before) if (!after.has(rel)) {
    if (prev.code.includes('?')) deleted.push(rel);
    else modified.push(rel);
  }
  return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort() };
}

export const hasChanges = (d) => d.added.length + d.modified.length + d.deleted.length > 0;

export function isGitRepo(dir) {
  try {
    if (git(dir, ['rev-parse', '--is-inside-work-tree']).replace(/\r?\n$/, '') !== 'true') return false;
    try { git(dir, ['check-ignore', '--quiet', '--', '.']); return false; }
    catch (err) { if (err.status !== 1) return false; }
    return true;
  } catch { return false; }
}
