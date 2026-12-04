process.env.ORCH_ROUTING_LOCAL = new URL('./.routing-local-does-not-exist', import.meta.url).pathname;
delete process.env.ORCH_ROUTING;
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
  assert.match(md, /降级 1 次/);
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

test('failed quota runs are counted separately from successful fallbacks; budget is merged', () => {
  const local = join(process.env.ORCH_HOME, 'routing.local.json');
  const missing = process.env.ORCH_ROUTING_LOCAL;
  writeFileSync(local, JSON.stringify({ deepseek_daily_budget_cny: 23 }));
  process.env.ORCH_ROUTING_LOCAL = local;
  try {
    const runs = [
      { status: 'completed', trail: [{ kind: 'unavailable' }] },
      { status: 'failed', trail: [{ kind: 'quota' }] },
      { status: 'all_exhausted', trail: [{ kind: 'quota' }] },
    ];
    const md = buildReport(DAY, runs);
    assert.match(md, /降级 1 次/);
    assert.match(md, /额度用完但没完成 2 次/);
    assert.match(md, /预算每天 23 元/);
  } finally { process.env.ORCH_ROUTING_LOCAL = missing; }
});

test('unreadable run records and corrupt budget records are visible in the report', () => {
  const dir = join(process.env.ORCH_HOME, 'runs/2026-12-06/20261206-000000-abcd');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'summary.json'), '{');
  const runs = collectRuns('2026-12-06');
  assert.equal(runs.length, 0);
  assert.match(buildReport('2026-12-06', runs), /未能读取的运行记录：1 条/);
  writeFileSync(join(process.env.ORCH_HOME, 'state/spend.json'), '{');
  assert.match(buildReport('2026-12-06', runs), /预算记录未能读取/);
});

test('invalid --date exits 2 and notification is darwin-only and tolerates failures', async () => {
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { notify, validDate } = await import('../scripts/daily-report.mjs');
  for (const date of ['../x', '2026-2-03', '2026-02-30']) {
    assert.equal(validDate(date), false);
    assert.throws(() => execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/daily-report.mjs', import.meta.url)), '--date', date], { stdio: 'pipe', env: process.env }), (err) => err.status === 2);
  }
  assert.equal(validDate('2026-12-03'), true);
  let called = 0;
  const exec = () => { called++; throw new Error('no notification permission'); };
  assert.equal(notify({ title: 't', body: 'b' }, '/tmp/report', { platform: 'linux', exec }), false);
  assert.equal(called, 0);
  assert.equal(notify({ title: 't', body: 'b' }, '/tmp/report', { platform: 'darwin', exec }), false);
  assert.equal(called, 1);
});

test('an unreadable run directory reports unknown count instead of fabricating zero runs', () => {
  writeFileSync(join(process.env.ORCH_HOME, 'runs/2026-12-07'), 'not a directory');
  const md = buildReport('2026-12-07', collectRuns('2026-12-07'));
  assert.match(md, /运行记录目录未能读取（记录数量未知）/);
  assert.ok(!md.includes('这一天没有派活。'));
});

test('pending items and notifications show only the latest staging lineage run', () => {
  const staging = '/tmp/reworked-copy';
  const runs = [
    { runId: 'old', status: 'failed', title: 'old failed', staging, reason: 'failed' },
    { runId: 'middle', status: 'completed', title: 'middle done', staging, landCommand: '--land middle' },
    { runId: 'new', status: 'completed', title: 'new done', staging, landCommand: '--land new' },
  ];
  // Chronology is explicit; lexical runId order need not be chronological.
  runs.forEach((r, i) => r.startedAt = new Date(2026, 11, 3, i).toISOString());
  const md = buildReport('2026-12-03', runs);
  const pending = md.slice(md.indexOf('## 待处理'));
  assert.ok(pending.includes('--land new'));
  assert.ok(!pending.includes('--land middle'));
  assert.ok(!pending.includes('old failed'));
  assert.match(notificationText('2026-12-03', runs).body, /1 项待处理/);
  runs[2].landedAt = new Date().toISOString();
  const landed = buildReport('2026-12-03', runs);
  assert.ok(!landed.includes('做了一半的内容在'));
  assert.ok(!landed.includes('还没复制回原文件夹'));
  assert.ok(!notificationText('2026-12-03', runs).body.includes('项待处理'));
});

test('pending items consult newer lineage records from other dates', () => {
  const old = { runId: '20261208-100000-aaaa', startedAt: '2026-12-08T10:00:00Z', status: 'completed', staging: '/tmp/cross-date-copy', landCommand: '--land old' };
  const dir = join(process.env.ORCH_HOME, 'runs/2026-12-09/20261209-100000-bbbb');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ ...old, runId: '20261209-100000-bbbb', startedAt: '2026-12-09T10:00:00Z', landedAt: new Date().toISOString() }));
  assert.ok(!buildReport('2026-12-08', [old]).includes('还没复制回原文件夹'));
  assert.ok(!notificationText('2026-12-08', [old]).body.includes('项待处理'));
});

test('the notification does not claim an empty day when the records could not be read', () => {
  const runs = [];
  Object.defineProperty(runs, 'unreadable', { value: 2 });
  assert.match(notificationText('2026-12-09', runs).body, /未能读取/);
});
