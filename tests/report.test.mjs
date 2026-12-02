import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HEADER, splitReport, wrapBrief } from '../scripts/lib/report.mjs';

test('wrapBrief adds the executor header and the read footer', () => {
  const b = wrapBrief('X 任务正文', { type: 'read-visual' });
  assert.ok(b.startsWith(HEADER));
  assert.ok(b.includes('X 任务正文'));
  assert.ok(b.includes('<<<SUMMARY>>>') && b.includes('<<<FULL>>>'));
  assert.ok(b.includes('标出处'));
});

test('review footer asks for an issue list in two severity levels', () => {
  const b = wrapBrief('Y', { type: 'review' });
  assert.ok(b.includes('只读审查'));
  assert.ok(b.includes('「必须改」') && b.includes('「建议」') && b.includes('必须改：无'));
  assert.ok(!b.includes('标出处'));
});

test('plan footer asks for an independent plan', () => {
  assert.ok(wrapBrief('Z', { type: 'plan' }).includes('独立给出你自己的方案'));
});

test('each executor gets a note for its known weak spot', () => {
  assert.ok(wrapBrief('W', { type: 'write', executor: 'gemini' }).includes('推测：'));
  assert.ok(wrapBrief('W', { type: 'write', executor: 'codex' }).includes('先写结论'));
  assert.ok(wrapBrief('W', { type: 'read-text', executor: 'deepseek' }).includes('看不到图片'));
  assert.ok(!wrapBrief('W', { type: 'write' }).includes('推测：'));
});

test('copy footer: suggestions only, facts untouched; browse footer: no logins or submissions', () => {
  const c = wrapBrief('C', { type: 'copy' });
  assert.ok(c.includes('原文 → 建议改成 → 理由') && c.includes('不改动事实'));
  const w = wrapBrief('B', { type: 'browse' });
  assert.ok(w.includes('不要登录') && w.includes('付款') && w.includes('来源网址'));
});

test('splitReport separates the two parts', () => {
  assert.deepEqual(splitReport('<<<SUMMARY>>>\nshort\n<<<FULL>>>\nlong text', 1200), { summary: 'short', full: 'long text', formatWarning: false });
});

test('no markers: truncate summary, keep the whole text as full, warn', () => {
  const text = '字'.repeat(5000);
  const r = splitReport(text, 1200);
  assert.ok(r.summary.length <= 1200);
  assert.equal(r.full, text);
  assert.equal(r.formatWarning, true);
});

test('oversized summary is truncated and warned', () => {
  const r = splitReport(`<<<SUMMARY>>>\n${'a'.repeat(3000)}\n<<<FULL>>>\nfull`, 1200);
  assert.ok(r.summary.length <= 1200);
  assert.equal(r.full, 'full');
  assert.equal(r.formatWarning, true);
});

test('empty answer gives empty parts with a warning', () => {
  assert.deepEqual(splitReport('', 1200), { summary: '', full: '', formatWarning: true });
});
