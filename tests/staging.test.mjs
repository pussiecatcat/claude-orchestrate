import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStaging, diffAgainst, isGitRepo, landConflicts, landFiles } from '../scripts/lib/staging.mjs';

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
