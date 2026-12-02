import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BEGIN, END, installRule } from '../scripts/install-global-rule.mjs';

const count = (s, sub) => s.split(sub).length - 1;
const tmp = () => join(mkdtempSync(join(tmpdir(), 'orch-inst-')), 'CLAUDE.md');

test('creates the file when missing', () => {
  const f = tmp();
  installRule(f);
  const s = readFileSync(f, 'utf8');
  assert.equal(count(s, BEGIN), 1);
  assert.ok(s.includes('ORCH_ROLE=executor'));
});

test('keeps existing text and is idempotent', () => {
  const f = tmp();
  writeFileSync(f, '# 我的规则\nA\n');
  installRule(f);
  installRule(f);
  const s = readFileSync(f, 'utf8');
  assert.ok(s.startsWith('# 我的规则\nA\n'));
  assert.equal(count(s, BEGIN), 1);
  assert.equal(count(s, END), 1);
});

test('replaces an old block in place', () => {
  const f = tmp();
  writeFileSync(f, `前\n${BEGIN}\n旧内容\n${END}\n后\n`);
  installRule(f);
  const s = readFileSync(f, 'utf8');
  assert.ok(!s.includes('旧内容'));
  assert.ok(s.startsWith('前\n') && s.trimEnd().endsWith('后'));
});
