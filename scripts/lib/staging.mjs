import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { cp, readdir } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

export const IGNORE = ['.orch', '.git', 'node_modules', '.DS_Store'];

export function isGitRepo(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() === 'true';
  } catch {
    return false;
  }
}

function hashFile(file) {
  return new Promise((res, rej) => {
    const h = createHash('sha1');
    createReadStream(file).on('data', (d) => h.update(d)).on('error', rej).on('end', () => res(h.digest('hex')));
  });
}

const toRel = (root, abs) => relative(root, abs).split(sep).join('/');
const inside = (root, p) => p === root || p.startsWith(root + sep);

// Manifest of a folder: { files: { rel: {type:'file', size, sha1} | {type:'link', target} }, totalBytes, externalLinks: [rel] }.
// Symlinks that resolve outside the folder are listed in externalLinks and left out of files.
export async function snapshot(root) {
  const files = {};
  const externalLinks = [];
  let totalBytes = 0;
  async function walk(dir) {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      if (IGNORE.includes(ent.name)) continue;
      const abs = join(dir, ent.name);
      const rel = toRel(root, abs);
      if (ent.isSymbolicLink()) {
        const target = readlinkSync(abs);
        if (inside(root, resolve(dir, target))) files[rel] = { type: 'link', target };
        else externalLinks.push(rel);
      } else if (ent.isDirectory()) await walk(abs);
      else if (ent.isFile()) {
        const size = lstatSync(abs).size;
        totalBytes += size;
        files[rel] = { type: 'file', size, sha1: await hashFile(abs) };
      }
    }
  }
  await walk(root);
  return { files, totalBytes, externalLinks: externalLinks.sort() };
}

const same = (a, b) => !!a && !!b && a.type === b.type && (a.type === 'link' ? a.target === b.target : a.sha1 === b.sha1);

// Copy srcDir into stagingDir (which lives under srcDir/.orch, so copy entry by entry), skipping
// IGNORE and symlinks that point outside the folder. Returns the manifest of srcDir at copy time.
export async function createStaging(srcDir, stagingDir, { maxBytes = Infinity } = {}) {
  const manifest = await snapshot(srcDir);
  if (manifest.totalBytes > maxBytes) {
    const mb = Math.round(manifest.totalBytes / 1048576);
    throw Object.assign(new Error(`文件夹有 ${mb} MB，超过副本上限 ${Math.round(maxBytes / 1048576)} MB；请把 --cd 指向更小的子文件夹，或先 git init 让执行者原地修改`), { code: 'STAGING_TOO_LARGE' });
  }
  const skip = new Set(manifest.externalLinks.map((rel) => join(srcDir, ...rel.split('/'))));
  mkdirSync(stagingDir, { recursive: true });
  for (const ent of await readdir(srcDir, { withFileTypes: true })) {
    if (IGNORE.includes(ent.name) || skip.has(join(srcDir, ent.name))) continue;
    await cp(join(srcDir, ent.name), join(stagingDir, ent.name), {
      recursive: true,
      verbatimSymlinks: true,
      filter: (src) => !IGNORE.includes(basename(src)) && !skip.has(src),
    });
  }
  return manifest;
}

// What the executor changed in its copy, relative to the manifest taken when the copy was made
// (not to the live folder, so the user's own edits during the run are never picked up).
export async function diffAgainst(manifest, workDir) {
  const now = (await snapshot(workDir)).files;
  const added = [], modified = [], deleted = [];
  for (const [rel, e] of Object.entries(now)) {
    if (!manifest.files[rel]) added.push(rel);
    else if (!same(manifest.files[rel], e)) modified.push(rel);
  }
  for (const rel of Object.keys(manifest.files)) if (!now[rel]) deleted.push(rel);
  return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort() };
}

async function entryAt(root, rel) {
  const abs = join(root, ...rel.split('/'));
  let st;
  try { st = lstatSync(abs); } catch { return null; }
  if (st.isSymbolicLink()) return { type: 'link', target: readlinkSync(abs) };
  if (st.isFile()) return { type: 'file', size: st.size, sha1: await hashFile(abs) };
  return { type: 'other' };
}

// Files in the target that changed since the copy was made: landing them would overwrite the user's work.
export async function landConflicts(manifest, targetDir, files) {
  const conflicts = [];
  for (const rel of files) {
    const base = manifest.files[rel];
    const cur = await entryAt(targetDir, rel);
    if (!base && cur) conflicts.push({ path: rel, reason: '原文件夹里后来出现了同名文件' });
    else if (base && !same(base, cur)) conflicts.push({ path: rel, reason: cur ? '原文件夹里的这个文件在派活后被改过' : '原文件夹里的这个文件在派活后被删除了' });
  }
  return conflicts;
}

export async function landFiles(workDir, targetDir, files) {
  const src = files.map((rel) => [rel, join(workDir, ...rel.split('/'))]);
  for (const [rel, abs] of src) if (!lstatSync(abs, { throwIfNoEntry: false })) throw new Error(`missing in staging: ${rel}`);
  const copied = [];
  for (const [rel, abs] of src) {
    const dest = join(targetDir, ...rel.split('/'));
    mkdirSync(dirname(dest), { recursive: true });
    if (lstatSync(abs).isSymbolicLink()) {
      rmSync(dest, { force: true });
      symlinkSync(readlinkSync(abs), dest);
    } else copyFileSync(abs, dest);
    copied.push(rel);
  }
  return copied;
}
