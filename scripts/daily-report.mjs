#!/usr/bin/env node
// Daily log of everything dispatch.mjs did on one local day: how many runs, which executor and
// model, what each task was, fallbacks and quota events, DeepSeek spend, and anything still open.
// Usage: node daily-report.mjs [--date YYYY-MM-DD] [--out <dir>] [--notify]
//   --date defaults to yesterday (local time); --out defaults to $ORCH_REPORT_DIR or <ORCH_HOME>/reports.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { orchHome } from './lib/config.mjs';
import { readJson } from './lib/state.mjs';
import { localDate, spentToday } from './lib/budget.mjs';

const NAMES = { codex: 'Codex', gemini: 'Gemini', deepseek: 'DeepSeek' };
const STATUS = {
  completed: '完成', failed: '失败', all_exhausted: '额度全部用完', no_executor: '没有可用执行者',
  needs_approval: '等你批准', busy: '文件夹占用', refused: '被拒绝',
};
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

export function collectRuns(dateStr) {
  const dir = join(orchHome(), 'runs', dateStr);
  let ids = [];
  try { ids = readdirSync(dir); } catch { return []; }
  return ids
    .map((id) => readJson(join(dir, id, 'summary.json'), null))
    .filter(Boolean)
    .sort((a, b) => String(a.startedAt ?? a.runId).localeCompare(String(b.startedAt ?? b.runId)));
}

const modelLabel = (r) => r.model ?? (r.effort ? `默认模型 · ${r.effort}` : '默认模型');
const execLabel = (r) => (r.executor ? `${NAMES[r.executor] ?? r.executor}（${modelLabel(r)}）` : '—');
const hhmm = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? '—' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const dur = (s) => (s == null ? '—' : s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`);
// First non-empty line, with markdown links reduced to their text and emphasis markers dropped.
const firstLine = (t) => String(t ?? '')
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/\*\*|__|`/g, '')
  .split('\n').map((l) => l.replace(/^[-*#\s]+/, '').trim()).find(Boolean) ?? '';
const cell = (t) => String(t).replace(/\|/g, '／').replace(/\n/g, ' ');
const fellBack = (r) => r.trail?.some((t) => t.kind === 'quota' || t.kind === 'unavailable');

export function buildReport(dateStr, runs) {
  const d = new Date(`${dateStr}T12:00:00`);
  const out = [`# 派活日志 ${dateStr}（周${WEEK[d.getDay()]}）`, ''];
  const spent = spentToday(dateStr);
  if (!runs.length) {
    out.push('这一天没有派活。', '');
    if (spent > 0) out.push(`DeepSeek 当天花费约 ${spent.toFixed(2)} 元。`, '');
    return out.join('\n');
  }

  const byStatus = {};
  for (const r of runs) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  const fallbacks = runs.filter(fellBack).length;
  out.push('## 概览', '');
  out.push(`- 派活 ${runs.length} 次：${Object.entries(byStatus).map(([s, n]) => `${STATUS[s] ?? s} ${n}`).join('，')}`);
  out.push(`- 降级 ${fallbacks} 次（首选执行者额度用完或不可用，改由下一家完成）`);
  out.push(`- DeepSeek 当天花费约 ${spent.toFixed(2)} 元（按余额计算，有几分钟延迟；预算每天 10 元）`);
  out.push('');

  // per executor + model
  const groups = new Map();
  for (const r of runs.filter((x) => x.executor)) {
    const k = `${r.executor}|${modelLabel(r)}`;
    const g = groups.get(k) ?? { r, n: 0, ok: 0, secs: [] };
    g.n++;
    if (r.status === 'completed') g.ok++;
    if (r.durationSec != null) g.secs.push(r.durationSec);
    groups.set(k, g);
  }
  out.push('## 按执行者和模型', '', '| 执行者 | 模型 / 档位 | 次数 | 完成 | 平均用时 |', '|---|---|---|---|---|');
  for (const g of groups.values()) {
    const avg = g.secs.length ? Math.round(g.secs.reduce((a, b) => a + b, 0) / g.secs.length) : null;
    out.push(`| ${NAMES[g.r.executor] ?? g.r.executor} | ${modelLabel(g.r)} | ${g.n} | ${g.ok} | ${dur(avg)} |`);
  }
  out.push('');

  out.push('## 任务明细', '', '| 时间 | 任务 | 类型 · 难度 | 执行者（模型） | 结果 | 用时 | 摘要 |', '|---|---|---|---|---|---|---|');
  for (const r of runs) {
    const what = r.title || r.task || r.runId;
    out.push(`| ${hhmm(r.startedAt)} | ${cell(what)} | ${r.type} · ${r.level} | ${cell(execLabel(r))} | ${STATUS[r.status] ?? r.status} | ${dur(r.durationSec)} | ${cell(firstLine(r.summary || r.reason).slice(0, 80))} |`);
  }
  out.push('');

  const events = [];
  for (const r of runs) {
    for (const t of r.trail ?? []) {
      if (t.status === 'skipped-quota') continue;
      if (t.kind === 'quota') events.push(`- ${hhmm(r.startedAt)} ${t.executor} 额度用完${t.resetAt ? `，预计 ${new Date(t.resetAt).toLocaleString('zh-CN', { hour12: false })} 恢复` : ''}（${cell(r.title || r.runId)}）`);
      if (t.kind === 'unavailable') events.push(`- ${hhmm(r.startedAt)} ${t.executor} 不可用：${t.reason ?? ''}`);
    }
  }
  if (events.length) out.push('## 额度和可用性事件', '', ...events, '');

  const open = [];
  for (const r of runs) {
    if (r.status === 'needs_approval') open.push(`- 需要你批准：${cell(r.title || r.runId)} — ${r.reason ?? ''}`);
    if (r.status === 'failed') open.push(`- 失败待查：${cell(r.title || r.runId)} — ${r.reason ?? ''}${r.staging ? `（做了一半的内容在 ${r.staging}）` : ''}`);
    if (r.status === 'completed' && r.staging && !r.landedAt) open.push(`- 还没复制回原文件夹：${cell(r.title || r.runId)} — \`${r.landCommand}\``);
    for (const w of r.warnings ?? []) open.push(`- 提醒（${cell(r.title || r.runId)}）：${w}`);
  }
  if (open.length) out.push('## 待处理', '', ...open, '');
  return out.join('\n');
}

export function notificationText(dateStr, runs) {
  const title = `派活日志 ${dateStr.slice(5)}`;
  if (!runs.length) return { title, body: '这一天没有派活。' };
  const counts = {};
  for (const r of runs.filter((x) => x.executor)) counts[r.executor] = (counts[r.executor] ?? 0) + 1;
  const per = Object.entries(counts).map(([e, n]) => `${NAMES[e] ?? e} ${n}`).join(' · ');
  const spent = spentToday(dateStr);
  const open = runs.filter((r) => r.status === 'needs_approval' || r.status === 'failed' || (r.status === 'completed' && r.staging && !r.landedAt)).length;
  const parts = [`派活 ${runs.length} 次${per ? `：${per}` : ''}`, `降级 ${runs.filter(fellBack).length} 次`];
  if (spent > 0) parts.push(`DeepSeek 约 ${spent.toFixed(2)} 元`);
  if (open) parts.push(`${open} 项待处理`);
  return { title, body: parts.join('；') };
}

function notify({ title, body }, path) {
  // Pass text as arguments, never interpolated into the script, so quotes in task titles are safe.
  execFileSync('osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv) subtitle (item 3 of argv)', '-e', 'end run', title, body, path]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { date: { type: 'string' }, out: { type: 'string' }, notify: { type: 'boolean' } } });
  const y = new Date();
  y.setDate(y.getDate() - 1);
  const dateStr = values.date ?? localDate(y);
  const runs = collectRuns(dateStr);
  const dir = values.out ?? process.env.ORCH_REPORT_DIR ?? join(orchHome(), 'reports');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${dateStr}.md`);
  writeFileSync(path, `${buildReport(dateStr, runs)}\n`);
  if (values.notify) notify(notificationText(dateStr, runs), path);
  console.log(path);
}
