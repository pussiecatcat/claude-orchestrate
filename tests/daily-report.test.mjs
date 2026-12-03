import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.ORCH_HOME = mkdtempSync(join(tmpdir(), 'orch-report-'));
const { buildReport, collectRuns, notificationText } = await import('../scripts/daily-report.mjs');

const DAY = '2026-12-02';
function run(id, s) {
  const dir = join(process.env.ORCH_HOME, 'runs', DAY, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ runId: id, trail: [], files: { added: [], modified: [], deleted: [] }, warnings: [], ...s }));
}

run('20261202-090000-aaaa', {
  status: 'completed', type: 'read-visual', level: 'medium', title: '提取 Lab4 设计参数', task: 'lab4',
  executor: 'gemini', model: 'gemini-4-neon-high', startedAt: '2026-12-02T17:00:00Z', durationSec: 181,
  summary: '- **做了什么**：读取 [Lab4_Part1.pdf](file:///very/long/path/Lab4_Part1.pdf)，读出 Case-1、Case-2 的阻抗。\n第二行不显示', trail: [{ executor: 'gemini', status: 'completed', kind: 'ok' }],
});
run('20261202-100000-bbbb', {
  status: 'completed', type: 'write', level: 'hard', title: '写分析段落', executor: 'gemini', model: 'gemini-4-neon-xhigh',
  startedAt: '2026-12-02T18:00:00Z', durationSec: 95, summary: '写好 analysis.md',
  trail: [{ executor: 'codex', status: 'failed', kind: 'quota', resetAt: '2026-12-02T23:27:00Z' }, { executor: 'gemini', status: 'completed', kind: 'ok' }],
  staging: '/tmp/x/.orch/runs/20261202-100000-bbbb/work-gemini', landCommand: 'node dispatch.mjs --land 20261202-100000-bbbb',
  files: { added: ['analysis.md'], modified: [], deleted: [] },
});
run('20261202-110000-cccc', {
  status: 'needs_approval', type: 'write', level: 'easy', title: '批量改格式', executor: 'deepseek',
  startedAt: '2026-12-02T19:00:00Z', durationSec: 2, reason: 'DeepSeek 今天已花约 10 元',
  trail: [{ executor: 'gemini', status: 'skipped-quota', kind: 'quota' }, { executor: 'codex', status: 'skipped-quota', kind: 'quota' }],
});
mkdirSync(join(process.env.ORCH_HOME, 'state'), { recursive: true });
writeFileSync(join(process.env.ORCH_HOME, 'state', 'spend.json'), JSON.stringify({ [DAY]: { dayStart: 8.66, last: 8.43 } }));

test('collects every run of the day in start order', () => {
  assert.deepEqual(collectRuns(DAY).map((r) => r.runId), ['20261202-090000-aaaa', '20261202-100000-bbbb', '20261202-110000-cccc']);
  assert.deepEqual(collectRuns('2026-12-03'), []);
});

test('report covers totals, models, tasks, fallbacks, spend and open items', () => {
  const md = buildReport(DAY, collectRuns(DAY));
  assert.match(md, /派活 3 次/);
  assert.match(md, /gemini-4-neon-high/);
  assert.match(md, /gemini-4-neon-xhigh/);
  assert.match(md, /提取 Lab4 设计参数/);
  assert.match(md, /做了什么：读取 Lab4_Part1\.pdf，读出 Case-1/);
  assert.ok(!md.includes('file:///very/long/path'));
  assert.ok(!md.includes('第二行不显示'));
  assert.match(md, /降级 2 次/);
  assert.match(md, /codex 额度用完/);
  assert.match(md, /0\.23 元/);
  assert.match(md, /--land 20261202-100000-bbbb/); // landed? not yet -> listed as pending
  assert.match(md, /需要你批准/);
});

test('an empty day says so', () => {
  assert.match(buildReport('2026-12-05', []), /没有派活/);
});

test('notification text is one short line', () => {
  const n = notificationText(DAY, collectRuns(DAY));
  assert.match(n.title, /12-02/);
  assert.match(n.body, /3 次/);
  assert.ok(n.body.length < 120);
});
