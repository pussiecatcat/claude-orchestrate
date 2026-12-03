import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { orchHome } from './config.mjs';
import { writeJsonAtomic } from './state.mjs';

const pad = (n) => String(n).padStart(2, '0');
export const newRunId = (d = new Date()) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${randomBytes(4).toString('hex')}`;
export function runDirectory(runId) {
  if (!/^\d{8}-\d{6}-[a-f0-9]+$/.test(runId)) throw new Error(`非法 runId：${runId}`);
  const date = `${runId.slice(0, 4)}-${runId.slice(4, 6)}-${runId.slice(6, 8)}`;
  return join(orchHome(), 'runs', date, runId);
}
export const writeSummary = (s) => writeJsonAtomic(join(runDirectory(s.runId), 'summary.json'), s);
export function findRun(runId) {
  const path = join(runDirectory(runId), 'summary.json');
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'));
    if (!s || s.runId !== runId) throw new Error(`运行记录格式错误：${path}`);
    return { path, s };
  } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}
export function listRunsByDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`非法日期：${date}`);
  const records = [];
  let unreadable = 0;
  let ids;
  try { ids = readdirSync(join(orchHome(), 'runs', date)); }
  catch (err) { return { records, unreadable: 0, directoryError: err.code === 'ENOENT' ? null : err.message }; }
  for (const id of ids) {
    if (id.startsWith('.')) continue;
    try {
      if (basename(dirname(runDirectory(id))) !== date) throw new Error('运行记录的日期目录与 runId 不符');
      const hit = findRun(id);
      if (hit) records.push(hit); else unreadable++;
    } catch { unreadable++; }
  }
  records.sort((a, b) => String(a.s.startedAt ?? a.s.runId).localeCompare(String(b.s.startedAt ?? b.s.runId)) || a.s.runId.localeCompare(b.s.runId));
  return { records, unreadable };
}
export function allRuns() {
  let days;
  try { days = readdirSync(join(orchHome(), 'runs')); } catch { return []; }
  return days.filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day)).sort().flatMap((day) => listRunsByDate(day).records).reverse();
}
export const stagingLineage = (staging) => allRuns().filter(({ s }) => s.staging && resolve(s.staging) === resolve(staging));

// Daily pending items may be superseded (or landed) on a later date.
export function latestLineageRuns(runs) {
  const groups = new Map();
  const order = (s) => `${s.startedAt ?? s.runId ?? ''}|${s.runId ?? ''}`;
  for (const s of [...allRuns().map((r) => r.s), ...runs]) {
    if (!s.staging) continue;
    const key = resolve(s.staging), group = groups.get(key) ?? { latest: s, landedAt: null };
    if (order(s) > order(group.latest)) group.latest = s;
    group.landedAt ||= s.landedAt;
    groups.set(key, group);
  }
  return runs.filter((s) => !s.staging || groups.get(resolve(s.staging)).latest.runId === s.runId)
    .map((s) => s.staging && groups.get(resolve(s.staging)).landedAt ? { ...s, landedAt: groups.get(resolve(s.staging)).landedAt } : s);
}
