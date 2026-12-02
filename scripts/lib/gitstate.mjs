import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const git = (cd, args) => execFileSync('git', ['-C', cd, '-c', 'core.quotePath=false', ...args], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).toString();

function contentHash(abs) {
  try {
    if (!statSync(abs).isFile()) return null;
    return createHash('sha1').update(readFileSync(abs)).digest('hex');
  } catch {
    return null;
  }
}

// Dirty files under cd: Map<path relative to cd, { code, sha1 }>. Paths are unquoted (Chinese names
// stay readable), renames are keyed by the new path, and the dispatcher's own .orch/ is excluded.
// The content hash lets a file the user had already modified still show up if the executor edits it.
export function gitStatus(cd) {
  const prefix = git(cd, ['rev-parse', '--show-prefix']).trim();
  const parts = git(cd, ['status', '--porcelain=v1', '-z', '-uall', '--', '.']).split('\0');
  const out = new Map();
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const repoPath = entry.slice(3);
    if (code[0] === 'R' || code[0] === 'C') i++; // next field is the old path
    const rel = repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : repoPath;
    if (rel === '.orch' || rel.startsWith('.orch/')) continue;
    out.set(rel, { code, sha1: contentHash(join(cd, rel)) });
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
  for (const rel of before.keys()) if (!after.has(rel)) modified.push(rel);
  return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort() };
}

export const hasChanges = (d) => d.added.length + d.modified.length + d.deleted.length > 0;
