import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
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
