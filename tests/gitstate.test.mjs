process.env.ORCH_ROUTING_LOCAL = new URL('./.routing-local-does-not-exist', import.meta.url).pathname;
delete process.env.ORCH_ROUTING;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitDiffChanges, gitStatus } from '../scripts/lib/gitstate.mjs';

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'orch-git-'));
  const g = (...a) => execFileSync('git', ['-C', root, ...a], { stdio: 'ignore' });
  g('init', '-q');
  mkdirSync(join(root, '课程', 'lab'), { recursive: true });
  writeFileSync(join(root, '课程', 'lab', '报告.md'), 'v1\n');
  writeFileSync(join(root, 'other.txt'), 'x\n');
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  return { root, cd: join(root, '课程', 'lab') };
}

test('paths are relative to cd, unquoted, and .orch is excluded', () => {
  const { root, cd } = repo();
  const before = gitStatus(cd);
  writeFileSync(join(cd, '报告.md'), 'v2\n');
  writeFileSync(join(cd, '新图.png'), 'png');
  mkdirSync(join(cd, '.orch'));
  writeFileSync(join(cd, '.orch', 'x.md'), 'x');
  writeFileSync(join(root, 'other.txt'), 'outside cd\n');
  assert.deepEqual(gitDiffChanges(before, gitStatus(cd)), { added: ['新图.png'], modified: ['报告.md'], deleted: [] });
});

test('the user\'s pre-existing edits are not attributed to the executor, but further edits are', () => {
  const { cd } = repo();
  writeFileSync(join(cd, '报告.md'), 'user edit\n');
  const before = gitStatus(cd);
  assert.deepEqual(gitDiffChanges(before, gitStatus(cd)), { added: [], modified: [], deleted: [] });
  writeFileSync(join(cd, '报告.md'), 'user edit + executor edit\n');
  assert.deepEqual(gitDiffChanges(before, gitStatus(cd)).modified, ['报告.md']);
});

test('ignored working directories use staging rather than git detection', async () => {
  const { isGitRepo } = await import('../scripts/lib/gitstate.mjs');
  const { root } = repo();
  mkdirSync(join(root, 'ignored'));
  writeFileSync(join(root, '.gitignore'), 'ignored/\n');
  assert.equal(isGitRepo(join(root, 'ignored')), false);
  assert.equal(isGitRepo(root), true);
});

test('a rename is old-path deletion plus new-path addition', () => {
  const { root, cd } = repo();
  const before = gitStatus(cd);
  execFileSync('git', ['-C', root, 'mv', '课程/lab/报告.md', '课程/lab/新报告.md']);
  assert.deepEqual(gitDiffChanges(before, gitStatus(cd)), { added: ['新报告.md'], modified: [], deleted: ['报告.md'] });
});

test('a previously untracked file that disappears is deleted', async () => {
  const { rmSync } = await import('node:fs');
  const { cd } = repo();
  writeFileSync(join(cd, 'untracked'), 'user file');
  const before = gitStatus(cd);
  rmSync(join(cd, 'untracked'));
  assert.deepEqual(gitDiffChanges(before, gitStatus(cd)), { added: [], modified: [], deleted: ['untracked'] });
});

test('git prefixes preserve trailing spaces and newlines in directory names', () => {
  const { root } = repo();
  const cd = join(root, 'folder \n');
  mkdirSync(cd);
  writeFileSync(join(cd, 'new'), 'content');
  assert.deepEqual([...gitStatus(cd).keys()], ['new']);
});

test('a link that already differed from HEAD is still seen when it is pointed elsewhere', () => {
  const { cd } = repo();
  writeFileSync(join(cd, 'b.txt'), 'same\n');
  writeFileSync(join(cd, 'c.txt'), 'same\n');
  symlinkSync('b.txt', join(cd, 'pick'));
  const before = gitStatus(cd);
  rmSync(join(cd, 'pick'));
  symlinkSync('c.txt', join(cd, 'pick'));
  const diff = gitDiffChanges(before, gitStatus(cd));
  assert.ok([...diff.added, ...diff.modified].includes('pick'));
});
