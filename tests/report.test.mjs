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

test('review footer asks for an issue list only', () => {
  const b = wrapBrief('Y', { type: 'review' });
  assert.ok(b.includes('只读审查'));
  assert.ok(!b.includes('标出处'));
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
