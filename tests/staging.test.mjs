process.env.ORCH_ROUTING_LOCAL = new URL('./.routing-local-does-not-exist', import.meta.url).pathname;
delete process.env.ORCH_ROUTING;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realpathSync as realpathOf } from 'node:fs';
import { isGitRepo } from '../scripts/lib/gitstate.mjs';
import { createStaging, diffAgainst, landConflicts, landFiles, stagingRoot } from '../scripts/lib/staging.mjs';

function makeFolder() {
  const root = mkdtempSync(join(tmpdir(), 'orch-stg-'));
  const d = join(root, '实验 报告', 'Lab4');
  mkdirSync(join(d, '.orch'), { recursive: true });
  mkdirSync(join(d, 'data'), { recursive: true });
  writeFileSync(join(d, '.orch', 'old.txt'), 'old');
  writeFileSync(join(d, 'data', 'a.csv'), '1,2,3\n');
  writeFileSync(join(d, 'report.md'), '# 报告\n');
  writeFileSync(join(root, 'outside.txt'), 'outside');
  symlinkSync('../../outside.txt', join(d, 'out-link')); // points outside the folder
  symlinkSync('data/a.csv', join(d, 'in-link')); // stays inside
  return d;
}
const work = (d, id) => join(d, '.orch', 'runs', id, 'work');

test('staging skips .orch and outside-pointing links, keeps inside links as links', async () => {
  const d = makeFolder();
  const w = work(d, 'r1');
  const m = await createStaging(d, w);
  assert.ok(existsSync(join(w, 'report.md')) && existsSync(join(w, 'data', 'a.csv')));
  assert.ok(!existsSync(join(w, '.orch')));
  assert.ok(lstatSync(join(w, 'in-link')).isSymbolicLink());
  assert.ok(!existsSync(join(w, 'out-link')) && !lstatSync(join(w, 'out-link'), { throwIfNoEntry: false }));
  assert.deepEqual(m.externalLinks, ['out-link']);
});

test('diff is against the copy-time manifest, so the user\'s own edits are not reported', async () => {
  const d = makeFolder();
  const w = work(d, 'r2');
  const m = await createStaging(d, w);
  writeFileSync(join(w, 'report.md'), '# 报告\n新内容\n');
  mkdirSync(join(w, 'fig'));
  writeFileSync(join(w, 'fig', 'new.png'), 'png');
  rmSync(join(w, 'data', 'a.csv'));
  writeFileSync(join(d, 'notes-by-user.md'), 'user wrote this during the run');
  assert.deepEqual(await diffAgainst(m, w), { added: ['fig/new.png'], modified: ['report.md'], deleted: ['data/a.csv'] });
});

test('landing refuses files the user changed after dispatch', async () => {
  const d = makeFolder();
  const w = work(d, 'r3');
  const m = await createStaging(d, w);
  writeFileSync(join(w, 'report.md'), 'executor version');
  writeFileSync(join(w, 'new.md'), 'new');
  writeFileSync(join(d, 'report.md'), 'user version');
  writeFileSync(join(d, 'new.md'), 'user also made new.md');
  const c = await landConflicts(m, d, ['report.md', 'new.md']);
  assert.deepEqual(c.map((x) => x.path), ['report.md', 'new.md']);
  assert.deepEqual(await landConflicts(m, d, ['data/a.csv']), []);
});

test('landFiles copies listed files, lands symlinks as links, never deletes', async () => {
  const d = makeFolder();
  const w = work(d, 'r4');
  await createStaging(d, w);
  writeFileSync(join(w, 'report.md'), 'v2');
  mkdirSync(join(w, 'fig'));
  writeFileSync(join(w, 'fig', 'new.png'), 'png');
  symlinkSync('report.md', join(w, 'alias.md'));
  rmSync(join(w, 'data', 'a.csv'));
  const copied = await landFiles(w, d, ['fig/new.png', 'report.md', 'alias.md']);
  assert.deepEqual(copied, ['fig/new.png', 'report.md', 'alias.md']);
  assert.equal(readFileSync(join(d, 'report.md'), 'utf8'), 'v2');
  assert.equal(readlinkSync(join(d, 'alias.md')), 'report.md');
  assert.ok(existsSync(join(d, 'data', 'a.csv')));
});

test('landFiles checks every source before copying any', async () => {
  const d = makeFolder();
  const w = work(d, 'r5');
  await createStaging(d, w);
  writeFileSync(join(w, 'report.md'), 'v2');
  await assert.rejects(landFiles(w, d, ['report.md', 'missing.md']));
  assert.equal(readFileSync(join(d, 'report.md'), 'utf8'), '# 报告\n');
});

test('folders over the size limit are refused before copying', async () => {
  const d = makeFolder();
  await assert.rejects(createStaging(d, work(d, 'r6'), { maxBytes: 5 }), (e) => e.code === 'STAGING_TOO_LARGE');
});

test('isGitRepo is false for a plain folder', () => {
  assert.equal(isGitRepo(makeFolder()), false);
});

test('absolute internal links and indirect escapes are excluded; relative chains stay inside', async () => {
  const d = makeFolder(), w = work(d, 'links');
  symlinkSync(join(d, 'report.md'), join(d, 'absolute-internal'));
  symlinkSync('out-link', join(d, 'indirect-out'));
  symlinkSync('in-link', join(d, 'relative-chain'));
  symlinkSync('missing', join(d, 'broken'));
  const m = await createStaging(d, w);
  assert.deepEqual(m.externalLinks, ['absolute-internal', 'broken', 'indirect-out', 'out-link']);
  assert.equal(readFileSync(join(w, 'relative-chain'), 'utf8'), '1,2,3\n');
  for (const p of m.externalLinks) assert.equal(lstatSync(join(w, p), { throwIfNoEntry: false }), undefined);
});

test('landing replaces a destination symlink without touching its referent', async () => {
  const d = makeFolder(), w = work(d, 'atomic');
  await createStaging(d, w);
  const outside = join(mkdtempSync(join(tmpdir(), 'outside-')), 'secret');
  writeFileSync(outside, 'private');
  rmSync(join(d, 'report.md'));
  symlinkSync(outside, join(d, 'report.md'));
  writeFileSync(join(w, 'report.md'), 'new');
  await landFiles(w, d, ['report.md']);
  assert.equal(readFileSync(outside, 'utf8'), 'private');
  assert.equal(lstatSync(join(d, 'report.md')).isSymbolicLink(), false);
  assert.equal(readFileSync(join(d, 'report.md'), 'utf8'), 'new');
});

test('all destination parents are checked before any file is landed', async () => {
  const d = makeFolder(), w = work(d, 'parents');
  await createStaging(d, w);
  writeFileSync(join(w, 'report.md'), 'new');
  rmSync(join(d, 'data'), { recursive: true });
  const outside = mkdtempSync(join(tmpdir(), 'outside-'));
  symlinkSync(outside, join(d, 'data'));
  await assert.rejects(landFiles(w, d, ['report.md', 'data/a.csv']), /parent/);
  assert.equal(readFileSync(join(d, 'report.md'), 'utf8'), '# 报告\n');
  assert.equal(existsSync(join(outside, 'a.csv')), false);
  await assert.rejects(landConflicts({ files: {} }, d, ['data/a.csv']), /parent/);
});

test('only the requested task materials enter staging, excluding runs and lock', async () => {
  const d = makeFolder(), w = work(d, 'materials');
  for (const dir of ['task', 'task/runs', 'task/lock', 'other']) mkdirSync(join(d, '.orch', dir), { recursive: true });
  for (const p of ['task/materials-summary.md', 'task/task.json', 'task/runs/secret', 'task/lock/owner.json', 'other/private']) writeFileSync(join(d, '.orch', p), p);
  const m = await createStaging(d, w, { task: 'task' });
  assert.equal(readFileSync(join(w, '.orch/task/materials-summary.md'), 'utf8'), 'task/materials-summary.md');
  assert.ok(existsSync(join(w, '.orch/task/task.json')));
  for (const p of ['task/runs', 'task/lock', 'other']) assert.equal(existsSync(join(w, '.orch', p)), false);
  writeFileSync(join(w, '.orch/task/materials-summary.md'), 'changed');
  assert.deepEqual(await diffAgainst(m, w), { added: [], modified: [], deleted: [] });
  await assert.rejects(landFiles(w, d, ['.orch/task/materials-summary.md']), /unsafe/);
});

test('staging preserves empty directories and task links into the working folder', async () => {
  const d = makeFolder(), w = work(d, 'empty');
  mkdirSync(join(d, 'empty'));
  mkdirSync(join(d, '.orch/task'), { recursive: true });
  symlinkSync('../../report.md', join(d, '.orch/task/report-link'));
  const m = await createStaging(d, w, { task: 'task' });
  assert.ok(lstatSync(join(w, 'empty')).isDirectory());
  assert.equal(readFileSync(join(w, '.orch/task/report-link'), 'utf8'), '# 报告\n');
  assert.ok(!m.externalLinks.includes('.orch/task/report-link'));
});

test('landing rejects linked target roots and linked source parents before any writes', async () => {
  const d = makeFolder(), w = work(d, 'source-parent');
  await createStaging(d, w);
  const alias = join(mkdtempSync(join(tmpdir(), 'alias-')), 'target');
  symlinkSync(d, alias);
  await assert.rejects(landFiles(w, alias, ['report.md']), /directory is a link/);
  rmSync(join(w, 'data'), { recursive: true });
  symlinkSync(join(d, 'data'), join(w, 'data'));
  writeFileSync(join(w, 'report.md'), 'new');
  await assert.rejects(landFiles(w, d, ['report.md', 'data/a.csv']), /parent/);
  assert.equal(readFileSync(join(d, 'report.md'), 'utf8'), '# 报告\n');
});

function escapingLinkCases(root) {
  return {
    'relative-to-absolute': 'abs',
    'leave-and-return': `../${root.split('/').at(-1)}/report.md`,
    'root-roundtrip': '../'.repeat(100) + root.slice(1) + '/report.md',
    'absolute-parent': 'abs-dir/a.csv',
    'hidden-absolute': '.orch/abs',
  };
}
function linkDependencies(root) {
  mkdirSync(join(root, '.orch'), { recursive: true });
  symlinkSync(join(root, 'report.md'), join(root, 'abs'));
  symlinkSync(join(root, 'data'), join(root, 'abs-dir'));
  symlinkSync(join(root, 'report.md'), join(root, '.orch/abs'));
}
for (const scenario of Object.keys(escapingLinkCases('/root'))) {
  test(`staging rejects every unsafe link hop: ${scenario}`, async () => {
    const d = makeFolder(), w = work(d, 'hop');
    linkDependencies(d);
    symlinkSync(escapingLinkCases(d)[scenario], join(d, 'leak'));
    const m = await createStaging(d, w);
    assert.ok(m.externalLinks.includes('leak'));
    assert.equal(lstatSync(join(w, 'leak'), { throwIfNoEntry: false }), undefined);
    assert.equal(readFileSync(join(d, 'report.md'), 'utf8'), '# 报告\n');
  });
  test(`land rejects every unsafe link hop before copying: ${scenario}`, async () => {
    const d = makeFolder(), w = work(d, 'hop-land');
    await createStaging(d, w);
    linkDependencies(w);
    writeFileSync(join(w, 'report.md'), 'new');
    symlinkSync(escapingLinkCases(w)[scenario], join(w, 'leak'));
    await assert.rejects(landFiles(w, d, ['report.md', 'leak']), /unsafe source link/);
    assert.equal(readFileSync(join(d, 'report.md'), 'utf8'), '# 报告\n');
    assert.equal(lstatSync(join(d, 'leak'), { throwIfNoEntry: false }), undefined);
  });
}

test('relative directory-link parents are checked and safe chains still work', async () => {
  const d = makeFolder(), w = work(d, 'relative-parent');
  symlinkSync('data', join(d, 'dir-link'));
  symlinkSync('dir-link/a.csv', join(d, 'safe-chain'));
  symlinkSync(`../${d.split('/').at(-1)}/data`, join(d, 'return-dir'));
  symlinkSync('return-dir/a.csv', join(d, 'unsafe-chain'));
  const m = await createStaging(d, w);
  assert.equal(readFileSync(join(w, 'safe-chain'), 'utf8'), '1,2,3\n');
  assert.ok(m.externalLinks.includes('return-dir') && m.externalLinks.includes('unsafe-chain'));
  await landFiles(w, d, ['safe-chain']);
  assert.equal(readFileSync(join(d, 'safe-chain'), 'utf8'), '1,2,3\n');
});

test('createStaging independently rejects reserved task directory names', async () => {
  const d = makeFolder();
  for (const task of ['lock', 'LOCK', 'runs', 'Runs', 'lock.takeover', 'LoCk.claim-x']) {
    await assert.rejects(createStaging(d, work(d, task), { task }), /task/);
    assert.equal(existsSync(work(d, task)), false);
  }
});

test('lock temporary directories remain excluded from staging, diff, and land', async () => {
  const d = makeFolder(), w = work(d, 'lock-temporaries');
  for (const name of ['lock.takeover', 'lock.claim-test', 'lock.stale-test', 'lock.release-test']) {
    mkdirSync(join(d, '.orch', name));
    writeFileSync(join(d, '.orch', name, 'owner.json'), 'private token');
  }
  const m = await createStaging(d, w);
  assert.equal(existsSync(join(w, '.orch')), false);
  mkdirSync(join(w, '.orch/lock.takeover'), { recursive: true });
  writeFileSync(join(w, '.orch/lock.takeover/new'), 'private');
  assert.deepEqual(await diffAgainst(m, w), { added: [], modified: [], deleted: [] });
  await assert.rejects(landFiles(w, d, ['.orch/lock.takeover/new']), /unsafe path/);
});

test('link validation rejects cycles and non-directory intermediate components', async () => {
  const d = makeFolder(), w = work(d, 'invalid-components');
  symlinkSync('cycle', join(d, 'cycle'));
  symlinkSync('report.md/../report.md', join(d, 'not-a-directory'));
  const m = await createStaging(d, w);
  assert.ok(m.externalLinks.includes('cycle'));
  assert.ok(m.externalLinks.includes('not-a-directory'));
});

test('a mode change in the copy is detected and landed', async () => {
  const d = makeFolder();
  const work = join(d, '.orch', 'runs', 'r1', 'work');
  const manifest = await createStaging(d, work);
  chmodSync(join(work, 'report.md'), 0o755);
  const diff = await diffAgainst(manifest, work);
  assert.deepEqual(diff.modified, ['report.md']);
  await landFiles(work, d, diff.modified);
  assert.equal(statSync(join(d, 'report.md')).mode & 0o777, 0o755);
});

test('a link that is safe in the copy but leaves the folder once landed is refused before any file changes', async () => {
  const d = makeFolder(), root = join(d, '..', '..');
  writeFileSync(join(d, 'anchor'), 'inside\n');
  const work = join(d, '.orch', 'runs', 'r2', 'work');
  await createStaging(d, work);
  writeFileSync(join(work, 'report.md'), 'changed\n');
  symlinkSync('anchor', join(work, 'alias'));
  rmSync(join(d, 'anchor'));
  symlinkSync('../../outside.txt', join(d, 'anchor')); // after the copy was made
  await assert.rejects(landFiles(work, d, ['report.md', 'alias']), /unsafe link once landed: alias/);
  assert.equal(readFileSync(join(d, 'report.md'), 'utf8'), '# 报告\n');
  assert.equal(existsSync(join(d, 'alias')), false);
  assert.ok(root);
});

test('a land that fails part way says which files were already copied', async () => {
  const d = makeFolder();
  const work = join(d, '.orch', 'runs', 'r3', 'work');
  await createStaging(d, work);
  writeFileSync(join(work, 'report.md'), 'new report\n');
  writeFileSync(join(work, 'data', 'a.csv'), '9\n');
  chmodSync(join(d, 'data'), 0o500);
  try {
    await assert.rejects(landFiles(work, d, ['report.md', 'data/a.csv']), (err) => {
      assert.deepEqual(err.applied, ['report.md']);
      return /data\/a\.csv/.test(err.message);
    });
  } finally { chmodSync(join(d, 'data'), 0o755); }
  assert.equal(readFileSync(join(d, 'report.md'), 'utf8'), 'new report\n');
});

test('the copies folder may not be a link out of the working folder', () => {
  const d = makeFolder(), root = join(d, '..', '..');
  mkdirSync(join(root, 'elsewhere'));
  symlinkSync(join(root, 'elsewhere'), join(d, '.orch', 'runs'));
  assert.throws(() => stagingRoot(d), /不能是链接|实际目录/);
  rmSync(join(d, '.orch', 'runs'));
  assert.equal(stagingRoot(d), join(realpathOf(d), '.orch', 'runs'));
});
