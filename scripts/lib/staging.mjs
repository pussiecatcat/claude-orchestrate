import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, createReadStream, lstatSync, mkdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const IGNORE = ['.orch', '.git', 'node_modules', '.DS_Store'];

function hashFile(file) {
  return new Promise((res, rej) => {
    const h = createHash('sha1');
    createReadStream(file).on('data', (d) => h.update(d)).on('error', rej).on('end', () => res(h.digest('hex')));
  });
}

const toRel = (root, abs) => relative(root, abs).split(sep).join('/');
const inside = (root, p) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

// Resolve every component, including symlinked parents. Never let a target traverse above
// root, even temporarily: a link copied to a deeper workspace must keep the same meaning.
export function validateLink(root, file) {
  root = realpathSync(root);
  if (!inside(root, file)) throw new Error('link starts outside root');
  const pending = relative(root, file).split(sep);
  const parts = [];
  let hops = 0;
  while (pending.length) {
    const part = pending.shift();
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) throw new Error('link leaves root');
      parts.pop();
      continue;
    }
    const current = join(root, ...parts, part);
    const st = lstatSync(current);
    if (!st.isSymbolicLink()) {
      if (pending.length && !st.isDirectory()) throw new Error('link parent is not a directory');
      parts.push(part);
      continue;
    }
    if (++hops > 40) throw new Error('too many link hops');
    const target = readlinkSync(current);
    if (isAbsolute(target)) throw new Error('absolute link hop');
    if (!inside(root, resolve(dirname(current), target))) throw new Error('link target outside root');
    const lexical = [...parts];
    for (const segment of target.split(sep)) {
      if (segment === '..') {
        if (!lexical.length) throw new Error('link temporarily leaves root');
        lexical.pop();
      } else if (segment && segment !== '.') lexical.push(segment);
    }
    pending.unshift(...target.split(sep));
  }
  return join(root, ...parts);
}

// Manifest of a folder: { files: { rel: {type:'file', size, sha1} | {type:'link', target} }, totalBytes, externalLinks: [rel] }.
// Symlinks that resolve outside the folder are listed in externalLinks and left out of files.
export async function snapshot(root, { ignore = IGNORE, validateLinks = true, linkRoot = root } = {}) {
  root = realpathSync(root);
  linkRoot = realpathSync(linkRoot);
  const files = {};
  const externalLinks = [];
  const directories = [];
  let totalBytes = 0;
  async function walk(dir) {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      if (ignore.includes(ent.name)) continue;
      const abs = join(dir, ent.name);
      const rel = toRel(root, abs);
      if (ent.isSymbolicLink()) {
        const target = readlinkSync(abs);
        let safe = false;
        try { if (validateLinks) validateLink(linkRoot, abs); safe = true; } catch { /* unsafe, dangling or cyclic link */ }
        if (safe) files[rel] = { type: 'link', target };
        else externalLinks.push(rel);
      } else if (ent.isDirectory()) { directories.push(rel); await walk(abs); }
      else if (ent.isFile()) {
        const st = lstatSync(abs);
        totalBytes += st.size;
        files[rel] = { type: 'file', size: st.size, mode: st.mode & 0o777, sha1: await hashFile(abs) };
      }
    }
  }
  await walk(root);
  return { files, directories, totalBytes, externalLinks: externalLinks.sort() };
}

// A manifest from before modes were recorded has none: only compare modes both sides know.
const sameMode = (a, b) => a.mode === undefined || b.mode === undefined || a.mode === b.mode;
const same = (a, b) => !!a && !!b && a.type === b.type && (a.type === 'link' ? a.target === b.target : a.sha1 === b.sha1 && sameMode(a, b));

// Where a folder's copies live: <cd>/.orch/runs, a real directory inside cd (never a link out of it).
export function stagingRoot(cd) {
  const root = join(realpathSync(cd), '.orch', 'runs');
  mkdirSync(root, { recursive: true });
  for (const p of [dirname(root), root]) if (lstatSync(p).isSymbolicLink()) throw new Error(`${p} 不能是链接`);
  if (realpathSync(root) !== root) throw new Error(`${root} 必须是实际目录`);
  return root;
}

// Copy srcDir into stagingDir (which lives under srcDir/.orch, so copy entry by entry), skipping
// IGNORE and symlinks that point outside the folder. Returns the manifest of srcDir at copy time.
export async function createStaging(srcDir, stagingDir, { maxBytes = Infinity, task = null } = {}) {
  if (task !== null && !validTask(task)) throw new Error(`非法 --task：${task}`);
  srcDir = realpathSync(srcDir);
  const manifest = await snapshot(srcDir);
  if (manifest.totalBytes > maxBytes) {
    const mb = Math.round(manifest.totalBytes / 1048576);
    throw Object.assign(new Error(`文件夹有 ${mb} MB，超过副本上限 ${Math.round(maxBytes / 1048576)} MB；请把 --cd 指向更小的子文件夹，或先 git init 让执行者原地修改`), { code: 'STAGING_TOO_LARGE' });
  }
  // Copy only manifest entries; directory symlinks remain links and are never traversed.
  const copyEntries = (root, dest, { files, directories }) => {
    for (const rel of directories) mkdirSync(join(dest, rel), { recursive: true });
    for (const [rel, entry] of Object.entries(files)) {
      const target = join(dest, rel);
      mkdirSync(dirname(target), { recursive: true });
      if (entry.type === 'link') symlinkSync(entry.target, target);
      else copyFileSync(join(root, rel), target);
    }
  };
  let materials = null;
  let taskDir;
  if (task) {
    taskDir = taskOutputDir(srcDir, task, false);
    if (lstatSync(taskDir, { throwIfNoEntry: false })) {
      materials = await snapshot(taskDir, { ignore: [...IGNORE, 'runs', 'lock'], linkRoot: srcDir });
      if (manifest.totalBytes + materials.totalBytes > maxBytes) throw Object.assign(new Error('任务材料超过副本上限'), { code: 'STAGING_TOO_LARGE' });
    }
  }
  mkdirSync(stagingDir, { recursive: true });
  copyEntries(srcDir, stagingDir, manifest);
  if (materials) {
    copyEntries(taskDir, join(stagingDir, '.orch', task), materials);
    manifest.externalLinks.push(...materials.externalLinks.map((rel) => `.orch/${task}/${rel}`));
  }
  return manifest;
}

// What the executor changed in its copy, relative to the manifest taken when the copy was made
// (not to the live folder, so the user's own edits during the run are never picked up).
export async function diffAgainst(manifest, workDir) {
  const now = (await snapshot(workDir, { validateLinks: false })).files;
  const added = [], modified = [], deleted = [];
  for (const [rel, e] of Object.entries(now)) {
    if (!manifest.files[rel]) added.push(rel);
    else if (!same(manifest.files[rel], e)) modified.push(rel);
  }
  for (const rel of Object.keys(manifest.files)) if (!now[rel]) deleted.push(rel);
  return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort() };
}

async function entryAt(root, rel) {
  const abs = checkedPath(realpathSync(root), rel);
  let st;
  try { st = lstatSync(abs); } catch { return null; }
  if (st.isSymbolicLink()) return { type: 'link', target: readlinkSync(abs) };
  if (st.isFile()) return { type: 'file', size: st.size, mode: st.mode & 0o777, sha1: await hashFile(abs) };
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

// Validate names and existing parents before creating anything or reading through them.
function checkedPath(root, rel) {
  if (typeof rel !== 'string' || isAbsolute(rel) || rel.split('/').some((p) => !p || p === '.' || p === '..' || p === '.orch' || p === '.git')) throw new Error(`unsafe path: ${rel}`);
  const abs = resolve(root, rel);
  if (!inside(root, abs)) throw new Error(`unsafe path: ${rel}`);
  let parent = dirname(abs);
  while (inside(root, parent)) {
    const st = lstatSync(parent, { throwIfNoEntry: false });
    if (st && (!st.isDirectory() || st.isSymbolicLink())) throw new Error(`parent is a link or not a directory: ${rel}`);
    if (parent === root) break;
    parent = dirname(parent);
  }
  return abs;
}

export const validTask = (task) => typeof task === 'string' && /^[a-zA-Z0-9\p{Script=Han}._-]{1,64}$/u.test(task) && task !== '.' && task !== '..' && !/^(?:lock(?:\.|$)|runs$)/i.test(task);
export function taskOutputDir(cd, task, create = true) {
  if (!validTask(task)) throw new Error(`非法 --task：${task}`);
  const root = join(realpathSync(cd), '.orch');
  const orch = lstatSync(root, { throwIfNoEntry: false });
  if (orch && (!orch.isDirectory() || orch.isSymbolicLink())) throw new Error('.orch 必须是实际目录');
  const dest = resolve(root, task);
  const st = lstatSync(dest, { throwIfNoEntry: false });
  if (!inside(root, dest) || st?.isSymbolicLink() || (st && !st.isDirectory())) throw new Error('任务最终路径必须在 <cd>/.orch/ 内');
  if (create) mkdirSync(dest, { recursive: true });
  if (create && !inside(realpathSync(root), realpathSync(dest))) throw new Error('任务最终路径必须在 <cd>/.orch/ 内');
  return dest;
}

export async function landFiles(workDir, targetDir, files) {
  if (lstatSync(targetDir).isSymbolicLink()) throw new Error('target directory is a link');
  workDir = realpathSync(workDir);
  targetDir = realpathSync(targetDir);
  const entries = files.map((rel) => {
    const src = checkedPath(workDir, rel);
    const dest = checkedPath(targetDir, rel);
    const st = lstatSync(src, { throwIfNoEntry: false });
    if (!st || (!st.isFile() && !st.isSymbolicLink())) throw new Error(`missing or unsupported in staging: ${rel}`);
    const cur = lstatSync(dest, { throwIfNoEntry: false });
    if (cur && !cur.isFile() && !cur.isSymbolicLink()) throw new Error(`unsupported destination: ${rel}`);
    const link = st.isSymbolicLink() ? readlinkSync(src) : null;
    if (link !== null) {
      try { validateLink(workDir, src); }
      catch (err) { throw new Error(`unsafe source link: ${rel} (${err.message})`); }
    }
    return { rel, src, dest, link, mode: st.mode & 0o777 };
  });
  const tmpName = (dest) => join(dirname(dest), `.orch-land-${randomBytes(12).toString('hex')}`);
  // A link safe in the copy can still point out of the folder from where it lands (its target there
  // may be a link the copy never had): check each one in place, before anything is replaced.
  for (const { rel, dest, link } of entries) {
    if (link === null || !lstatSync(dirname(dest), { throwIfNoEntry: false })) continue;
    const tmp = tmpName(dest);
    try { symlinkSync(link, tmp); validateLink(targetDir, tmp); }
    catch (err) { throw new Error(`unsafe link once landed: ${rel} (${err.message})`); }
    finally { rmSync(tmp, { force: true }); }
  }
  const applied = [];
  for (const { rel, src, dest, link, mode } of entries) {
    const tmp = tmpName(dest);
    try {
      mkdirSync(dirname(dest), { recursive: true });
      if (link !== null) { symlinkSync(link, tmp); validateLink(targetDir, tmp); }
      else { copyFileSync(src, tmp); chmodSync(tmp, mode); }
      renameSync(tmp, dest);
      applied.push(rel);
    } catch (err) {
      throw Object.assign(new Error(`${rel}: ${err.message}`), { applied });
    } finally { rmSync(tmp, { force: true }); }
  }
  return applied;
}
