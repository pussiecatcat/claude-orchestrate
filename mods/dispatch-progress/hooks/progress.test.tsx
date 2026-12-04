import { expect, test } from 'claude-code/testing'

import { dispatchCall, joinPath, runMatches, duration, parseBrief, progressIn, readAgy, readClaude, readCodex, stepIcon, fallbackNote, claimRuns } from './register'

// Shaped like the cross-review brief sent to Gemini on 2026-12-03.
const BRIEF = [
  '## 审查对象',
  '南科大 EE315《数据通信与网络》期末项目的一次缺陷修复（作者：Codex）。',
  '',
  '## 对照依据',
  '- 修复任务原文',
  '',
  '## 重点',
  '1. **硬性约束有没有被破坏**：`cable.py` 是否逐字节未改',
  '2. **17 项是否真的做到，而不是只改了注释或测试**。逐项给结论',
  '3. **新增测试是否真的测到了要测的东西**：有没有……',
  '4. **实验数字**：results/*.json 的新数字',
  '5. **有没有修出新问题**：死锁可能',
  '',
  '「必须改」只放能说清具体怎么出错的问题。',
].join('\n')

test('a dispatch call is recognised by its --brief, and --land is not', () => {
  const brief = (c: string) => dispatchCall(c, '/Users/me')?.brief ?? null
  expect(brief('cd ~ && node ~/.claude/skills/orchestrate/scripts/dispatch.mjs --type review --level hard --brief "/a b/brief-1.md" --cd "/a b"')).toBe('/a b/brief-1.md')
  expect(brief("node dispatch.mjs --brief '/x/y.md' --cd /x")).toBe('/x/y.md')
  expect(brief('node dispatch.mjs --brief=/x/y.md --cd /x')).toBe('/x/y.md')
  expect(brief('node dispatch.mjs --brief /tmp/--land.md --cd /x')).toBe('/tmp/--land.md')
  expect(dispatchCall('node dispatch.mjs --land 20261203-002241-f520', '/Users/me')).toBe(null)
  expect(dispatchCall('ls -la', '/Users/me')).toBe(null)
})

test('variables the command sets and a cd before the call are followed', () => {
  // The shape of a call that left a card stuck on "等待执行者" on 2026-12-03.
  const c = dispatchCall('cd ~ && O="/Users/me/Desktop/DSP 期末 mini/.orch/instrument"; node ~/.claude/skills/orchestrate/scripts/dispatch.mjs --type code --level medium --brief "$O/brief-1.md" --cd "/Users/me/Desktop/DSP 期末 mini" --task instrument-id --timeout 1h > "$O/r1.json" 2>&1', '/Users/me')
  expect(c?.brief).toBe('/Users/me/Desktop/DSP 期末 mini/.orch/instrument/brief-1.md')
  expect(c?.task).toBe('instrument-id')
  expect(c?.relative).toBe(false)
  const r = dispatchCall('cd "/Users/me/Desktop/DSP 期末 mini" && node ~/x/dispatch.mjs --type code --level hard --brief .orch/report/brief-1.md --cd . --task report', '/Users/me')
  expect(r?.brief).toBe('/Users/me/Desktop/DSP 期末 mini/.orch/report/brief-1.md')
  expect(r?.cd).toBe('/Users/me/Desktop/DSP 期末 mini')
  const bare = dispatchCall('node dispatch.mjs --brief .orch/a/brief.md --cd . --task a', '/Users/me')
  expect(bare?.relative).toBe(true)
  expect(dispatchCall('node dispatch.mjs --brief "$(pwd)/b.md" --task t', '/Users/me')?.brief).toBe(null)
  expect(joinPath('/a/b', '../c/./d')).toBe('/a/c/d')
  // 2026-12-04, with stderr sent to a file too.
  const d = dispatchCall('cd ~ && O="/Users/me/Desktop/DSP 期末 mini/.orch/styleD"; node ~/.claude/skills/orchestrate/scripts/dispatch.mjs --type code --level hard --brief "$O/brief-1.md" --cd "/Users/me/Desktop/DSP 期末 mini" --task style-d --timeout 2h > "$O/r1.json" 2>"$O/r1.err"; echo "exit $?"', '/Users/me')
  expect(d?.brief).toBe('/Users/me/Desktop/DSP 期末 mini/.orch/styleD/brief-1.md')
  expect(d?.task).toBe('style-d')
})

test('a run folder is this call\'s by its brief and --task, or by --task alone when the brief cannot be read', () => {
  expect(runMatches({ task: null }, 'B', 'B\n', null)).toBe(true)
  expect(runMatches({ task: 'x' }, 'B', 'B', { task: 'y' })).toBe(false)
  expect(runMatches({ task: 'x' }, null, null, { task: 'x' })).toBe(true)
  expect(runMatches({ task: null }, null, null, { task: null })).toBe(false)
})

test('the brief gives a title and a numbered checklist', () => {
  const { title, steps } = parseBrief(BRIEF)
  expect(title).toBe('南科大 EE315《数据通信与网络》期末项目的一次缺陷修复（作者：Codex）。')
  expect(steps.map((s) => s.n)).toEqual([1, 2, 3, 4, 5])
  expect(steps[0]?.text).toBe('硬性约束有没有被破坏')
  expect(steps[1]?.text).toBe('17 项是否真的做到，而不是只改了注释或测试')
  expect(parseBrief('## 目标\n写一段话\n').steps).toEqual([])
})

test('[进度] lines tick steps', () => {
  expect(progressIn(['先看代码。\n[进度] 开始 1', '[进度] 完成 1\n[进度] 开始 2'])).toEqual({ started: [1, 2], done: [1] })
})

test('Codex events give the command count, the latest activity and its messages', () => {
  const events = [
    { type: 'thread.started', thread_id: 't' },
    { type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: '先检查仓库结构。\n[进度] 开始 1' } },
    { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: "/bin/zsh -lc 'git status --short'" } },
    { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: "/bin/zsh -lc 'git status --short'" } },
    { type: 'item.started', item: { id: 'i2', type: 'command_execution', command: "/bin/zsh -lc 'npm test'" } },
  ].map((e) => JSON.stringify(e)).join('\n')
  const live = readCodex(`${events}\n{"type":"item.comp`)
  expect(live.calls).toBe(1)
  expect(live.activity).toBe("运行：'npm test'")
  expect(progressIn(live.texts)).toEqual({ started: [1], done: [] })
})

test('DeepSeek stream-json and the Gemini log are read too', () => {
  const ds = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '[进度] 完成 2\n读完了附录' }, { type: 'tool_use', name: 'Read' }] } })
  const live = readClaude(ds)
  expect(live.calls).toBe(1)
  expect(live.activity).toBe('使用 Read')
  expect(progressIn(live.texts).done).toEqual([2])
  const agy = readAgy('I1203 08:08:38 URL: https://x/v1internal:streamGenerateContent?alt=sse\nI1203 08:08:52 URL: https://x/v1internal:streamGenerateContent?alt=sse\n')
  expect(agy.calls).toBe(2)
})

test('durations read the way the task list does', () => {
  expect(duration(9)).toBe('9 秒')
  expect(duration(760)).toBe('12 分 40 秒')
  expect(duration(3725)).toBe('1 小时 02 分')
})

const CARD = {
  id: 'toolu_1', startedMs: 0, nowMs: 545000, briefPath: '/b.md', title: 'EE323 报告交叉审',
  steps: [{ n: 1, text: '数字核对' }, { n: 2, text: '课程硬性要求' }, { n: 3, text: '附录代码比对' }],
  runDir: '/r', executor: 'codex', tried: ['gemini'], started: [1, 2, 3], done: [1, 2], calls: 14,
  activity: '运行：python3 -c ...', lastMs: 537000, finished: null,
}

test('the terminal card shows executor, time, glyph ticks and activity', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'cards-1', value: { toolu_1: CARD } }, version: 1 } }))
  const ui = await $.ui.mount({
    plugin: 'dispatch-progress', surface: 'terminal', component: 'ToolUse',
    props: { tool_use_id: 'toolu_1', tool: 'Bash', input: { command: 'node dispatch.mjs' }, isRunning: false, isErrored: false, isInterrupted: false },
  })
  expect((await ui.find({ type: 'Text', text: /9 分 05 秒/ }))?.text).toBe('9 分 05 秒')
  expect((await ui.find({ type: 'Text', text: /Gemini 额度用完/ }))?.text).toBe('Gemini 额度用完，换成 Codex')
  expect((await ui.find({ type: 'Text', text: /附录代码比对/ }))?.text).toContain('◐')
  expect((await ui.find({ type: 'Text', text: /数字核对/ }))?.text).toContain('✓')
  expect((await ui.find({ type: 'Text', text: /^运行：/ }))?.text).toBe('运行：python3 -c ...\u2003\u20038 秒')
  await ui.unmount()
})

test('the desktop card is the task card: logo, name and time on top, an icon and plain text per row', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'cards-1', value: { toolu_1: CARD } }, version: 1 } }))
  const ui = await $.ui.mount({
    plugin: 'dispatch-progress', surface: 'desktop', component: 'ToolUse',
    props: { tool_use_id: 'toolu_1', tool: 'Bash', input: { command: 'node dispatch.mjs' }, isRunning: false, isErrored: false, isInterrupted: false },
  })
  expect((await ui.find({ type: 'Text', text: /9 分 05 秒/ }))?.text).toBe('9 分 05 秒')
  expect((await ui.find({ type: 'Text', text: /附录代码比对/ }))?.text).toBe('附录代码比对')
  expect((await ui.find({ type: 'Text', text: /^Codex$/ }))?.text).toBe('Codex')
  expect(await ui.findAll({ type: 'Svg' })).toHaveLength(4)
  expect(await ui.find({ type: 'Text', text: /^运行：/ })).toBe(undefined)
  await ui.unmount()
})

test('step icons follow the task list: dashed, spinning, dotted once stopped, checked', () => {
  expect(stepIcon(CARD, 1)).toBe('done')
  expect(stepIcon(CARD, 3)).toBe('running')
  expect(stepIcon({ ...CARD, started: [], done: [] }, 1)).toBe('pending')
  expect(stepIcon({ ...CARD, finished: { status: 'failed', durationSec: 9, summary: '', model: null } }, 3)).toBe('paused')
})

test('any other tool row is left as the engine draws it', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'cards-1', value: { toolu_1: CARD } }, version: 1 } }))
  const ui = await $.ui.mount({
    plugin: 'dispatch-progress', surface: 'desktop', component: 'ToolUse',
    props: { tool_use_id: 'toolu_2', tool: 'Bash', input: { command: 'ls' }, isRunning: false, isErrored: false, isInterrupted: false },
  })
  expect(await ui.find({ type: 'Text', text: /数字核对/ })).toBe(undefined)
  await ui.unmount()
})

test('a folded run of shell commands shows the card of the dispatch call in it', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'cards-1', value: { toolu_1: CARD } }, version: 1 } }))
  const call = (id: string, command: string) => ({ tool_use_id: id, tool: 'Bash', input: { command }, isRunning: false, isErrored: false, isInterrupted: false })
  const ui = await $.ui.mount({
    plugin: 'dispatch-progress', surface: 'desktop', component: 'ToolGroup',
    props: { calls: [call('toolu_0', 'mkdir x'), call('toolu_1', 'node dispatch.mjs --brief /b.md')], isActive: false, isExpanded: false },
  })
  expect((await ui.find({ type: 'Text', text: /数字核对/ }))?.text).toBe('数字核对')
  expect(await ui.findAll({ type: 'Svg' })).toHaveLength(4)
  await ui.unmount()
  const plain = await $.ui.mount({
    plugin: 'dispatch-progress', surface: 'desktop', component: 'ToolGroup',
    props: { calls: [call('toolu_0', 'mkdir x')], isActive: false, isExpanded: false },
  })
  expect(await plain.find({ type: 'Text', text: /数字核对/ })).toBe(undefined)
  await plain.unmount()
})

test('the fallback note names only other executors, and none once all ran out', () => {
  expect(fallbackNote(CARD)).toBe('Gemini 额度用完，换成 Codex')
  expect(fallbackNote({ ...CARD, tried: ['codex'] })).toBe('')
  expect(fallbackNote({ ...CARD, tried: ['gemini'], finished: { status: 'all_exhausted', durationSec: 12, summary: '', model: null } })).toBe('')
})

test('on desktop a placed card is its own transcript row, not an addition to the tool row', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'cards-1', value: { toolu_1: { ...CARD, placed: true } } }, version: 1 } }))
  const row = await $.ui.mount({
    plugin: 'dispatch-progress', surface: 'desktop', component: 'ToolUse',
    props: { tool_use_id: 'toolu_1', tool: 'Bash', input: { command: 'node dispatch.mjs' }, isRunning: true, isErrored: false, isInterrupted: false },
  })
  expect(await row.find({ type: 'Text', text: /数字核对/ })).toBe(undefined)
  await row.unmount()
  const placed = await $.ui.mount({ plugin: 'dispatch-progress', surface: 'desktop', component: 'Placed', props: { id: 'toolu_1', plugin: 'dispatch-progress' } })
  expect((await placed.find({ type: 'Text', text: /数字核对/ }))?.text).toBe('数字核对')
  expect((await placed.find({ type: 'Text', text: /^Codex$/ }))?.text).toBe('Codex')
  await placed.unmount()
  const term = await $.ui.mount({
    plugin: 'dispatch-progress', surface: 'terminal', component: 'ToolUse',
    props: { tool_use_id: 'toolu_1', tool: 'Bash', input: { command: 'node dispatch.mjs' }, isRunning: true, isErrored: false, isInterrupted: false },
  })
  expect((await term.find({ type: 'Text', text: /数字核对/ }))?.text).toContain('✓')
  await term.unmount()
})

test('dispatches sharing one brief keep their own runs: a later card holding an earlier one\'s folder lets go', () => {
  const a = { ...CARD, id: 'a', startedMs: 1, runDir: '/runs/codex' }
  const b = { ...CARD, id: 'b', startedMs: 2, runDir: '/runs/codex' }
  const c = { ...CARD, id: 'c', startedMs: 3, runDir: '/runs/deepseek' }
  const { claimed, stale } = claimRuns([c, b, a])
  expect([...claimed].sort()).toEqual(['/runs/codex', '/runs/deepseek'])
  expect([...stale]).toEqual(['b'])
})
