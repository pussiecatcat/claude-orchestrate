import { atom, read, update } from 'claude-code'
import type { ElementConstructor, EngineInterface as Engine, Register, SvgProps } from 'claude-code'

import type { Card, Finished, Step } from '../types'

// Live progress of orchestrate's dispatch.mjs runs, drawn under the Bash call that started each one.
// Everything comes from the run folder dispatch.mjs writes: ~/.claude/orchestrator/runs/<date>/<runId>/.

const cards = atom({ plugin: 'dispatch-progress', key: 'cards' } as const, {}, { shape: 'cards-1' })

const NAMES: Record<string, string> = { codex: 'Codex', gemini: 'Gemini', deepseek: 'DeepSeek' }
const STATUS: Record<string, string> = {
  completed: '完成', failed: '失败', all_exhausted: '额度全部用完', no_executor: '没有可用执行者',
  needs_approval: '等你批准', busy: '文件夹占用', refused: '被拒绝', missing: '没认出这次派活', unknown: '结果不明',
}
// Ends the card can only guess at: drawn quietly, never as a failure.
const UNSURE = new Set(['missing', 'unknown'])
const POLL_MS = 3000
// A few spaces' room between the latest activity and its timer; em spaces, which no surface collapses.
const GAP = '\u2003\u2003'
const FIND_LIMIT_MS = 3 * 60 * 1000
// A dispatch older than this with no final record has stopped, even without a deadline of its own.
const GIVE_UP_MS = 12 * 3600 * 1000
const PROGRESS = /\[进度\]\s*(开始|完成)\s*(\d+)/g

// "Gemini 额度用完，换成 Codex": only executors other than the one working now, and nothing once every one ran out.
export function fallbackNote(card: Card): string {
  const gone = [...new Set(card.tried)].filter((x) => x !== card.executor)
  if (!card.executor || gone.length === 0 || card.finished?.status === 'all_exhausted') return ''
  return `${gone.map((x) => NAMES[x] ?? x).join('、')} 额度用完，换成 ${NAMES[card.executor] ?? card.executor}`
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const clean = (s: string) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '').trim()
const firstLine = (s: string) => clean(s.replace(PROGRESS, '')).split('\n').map((l) => l.replace(/^[-*#>\s]+/, '').trim()).find(Boolean) ?? ''
const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

export function duration(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  if (s < 60) return `${s} 秒`
  if (s < 3600) return `${Math.floor(s / 60)} 分 ${pad(s % 60)} 秒`
  return `${Math.floor(s / 3600)} 小时 ${pad(Math.floor((s % 3600) / 60))} 分`
}

// A shell command read the way the shell would, just far enough to find a dispatch.mjs call in it:
// words with their quoting, and the operators between commands.
type Seg = { t: string; q: 0 | 1 | 2 } // bare, single-quoted (or escaped), double-quoted
type Tok = { op: string } | { segs: Seg[] }
function lex(cmd: string): Tok[] {
  const out: Tok[] = []
  let segs: Seg[] | null = null
  const push = (t: string, q: 0 | 1 | 2) => { (segs ??= []).push({ t, q }) }
  const end = () => { if (segs) out.push({ segs }); segs = null }
  for (let i = 0; i < cmd.length;) {
    const c = cmd[i] ?? ''
    if (c === ' ' || c === '\t') { end(); i++; continue }
    if ('\n;&|()<>'.includes(c)) {
      end()
      const op = '&|>'.includes(c) && cmd[i + 1] === c ? c + c : c
      out.push({ op }); i += op.length; continue
    }
    if (c === "'") { const j = cmd.indexOf("'", i + 1); const k = j === -1 ? cmd.length : j; push(cmd.slice(i + 1, k), 1); i = k + 1; continue }
    if (c === '"') {
      let j = i + 1, t = ''
      while (j < cmd.length && cmd[j] !== '"') {
        if (cmd[j] === '\\' && '"\\$`'.includes(cmd[j + 1] ?? 'x')) { t += cmd[j + 1]; j += 2 } else t += cmd[j++]
      }
      push(t, 2); i = j + 1; continue
    }
    if (c === '\\' && i + 1 < cmd.length) { push(cmd[i + 1] ?? '', 1); i += 2; continue }
    let j = i
    while (j < cmd.length && !' \t\n;&|()<>\'"\\'.includes(cmd[j] ?? ' ')) j++
    push(cmd.slice(i, j), 0); i = j
  }
  end()
  return out
}

// A word's value, with $NAME / ${NAME} from the command's own assignments and a leading ~; null when it
// uses anything the command does not spell out ($(...), a variable set elsewhere).
function expand(segs: Seg[], vars: Record<string, string>, home: string): string | null {
  let out = '', unknown = false
  segs.forEach((s, i) => {
    if (s.q === 1) { out += s.t; return }
    let t = s.t
    if (i === 0 && s.q === 0) t = t.replace(/^~(?=\/|$)/, home)
    if (/\$\(|`/.test(t)) unknown = true
    out += t.replace(/\$\{(\w+)\}|\$(\w+)/g, (_m, a?: string, b?: string) => {
      const v = vars[(a ?? b) ?? '']
      if (v === undefined) unknown = true
      return v ?? ''
    })
  })
  return unknown ? null : out
}

// Join and tidy a path the way the file system reads it, without Node's path module.
export function joinPath(base: string, rel: string): string {
  const parts: string[] = []
  for (const p of `${rel.startsWith('/') ? '' : base}/${rel}`.split('/')) {
    if (!p || p === '.') continue
    if (p === '..') parts.pop(); else parts.push(p)
  }
  return `/${parts.join('/')}`
}

export type DispatchCall = { brief: string | null; briefGiven: string; task: string | null; cd: string | null; relative: boolean }

// The dispatch.mjs call in a Bash command, or null for anything else (--land, --help, no --brief).
// Variables the command sets (O=...; ... "$O/brief.md") and a `cd` before the call are followed, so
// the brief's path is the one dispatch.mjs itself will read; a relative path left over is marked.
export function dispatchCall(command: string, home: string): DispatchCall | null {
  const toks = lex(command)
  const vars: Record<string, string> = { HOME: home }
  let atStart = true, dir: string | null = null
  for (let i = 0; i < toks.length; i++) {
    const tk = toks[i]
    if (!tk || 'op' in tk) { atStart = true; continue }
    const raw = tk.segs.map((s) => s.t).join('')
    const first = tk.segs[0]
    if (atStart && first) {
      const m = first.q === 0 ? first.t.match(/^([A-Za-z_]\w*)=/) : null
      if (m?.[1]) {
        const v = expand([{ ...first, t: first.t.slice(m[0].length) }, ...tk.segs.slice(1)], vars, home)
        if (v === null) delete vars[m[1]]; else vars[m[1]] = v
        continue
      }
      if (raw === 'export') continue
      if (raw === 'cd') {
        const next = toks[i + 1]
        const d = next && !('op' in next) ? expand(next.segs, vars, home) : home
        dir = d === null ? null : d.startsWith('/') ? joinPath('/', d) : dir ? joinPath(dir, d) : null
        if (next && !('op' in next)) i++
        atStart = false
        continue
      }
    }
    atStart = false
    if (!/(^|\/)dispatch\.mjs$/.test(raw)) continue
    const args: (string | null)[] = []
    for (let j = i + 1; j < toks.length; j++) {
      const a = toks[j]
      if (!a || 'op' in a) break
      args.push(expand(a.segs, vars, home))
    }
    const opt = (name: string): string | null | undefined => {
      for (let k = 0; k < args.length; k++) {
        const a = args[k]
        if (a === `--${name}`) return k + 1 < args.length ? args[k + 1] ?? null : null
        if (a?.startsWith(`--${name}=`)) return a.slice(name.length + 3)
      }
      return undefined
    }
    if (args.some((a) => a === '--land' || a === '--help' || a?.startsWith('--land='))) return null
    const brief = opt('brief')
    if (brief === undefined) return null
    const given = brief ?? '?'
    const relative = brief !== null && !brief.startsWith('/')
    const at = (p: string | null | undefined) => (p == null ? null : p.startsWith('/') ? joinPath('/', p) : dir ? joinPath(dir, p) : p)
    return { brief: at(brief), briefGiven: given, task: opt('task') ?? null, cd: at(opt('cd')), relative: relative && !dir }
  }
  return null
}

function stepText(raw: string): string {
  const bold = raw.match(/^\*\*(.+?)\*\*/)?.[1]
  const t = clean(bold ?? raw)
  return short((t.split(/[：:（(。；]/)[0] ?? '').trim() || t, 40)
}

// Title and numbered checklist of a brief: the first ## section named 步骤 / 要改 / 重点 / 清单 / 要做.
export function parseBrief(text: string): { title: string; steps: Step[] } {
  const lines = text.split('\n')
  const head = lines.findIndex((l) => /^#+\s*(目标|审查对象|用户的原话|读者和目的)\s*$/.test(l.trim()))
  const body = head >= 0 ? lines.slice(head + 1) : lines
  const title = short(firstLine(body.find((l) => l.trim() !== '' && !l.trim().startsWith('#')) ?? ''), 60)
  const steps: Step[] = []
  for (let i = 0; i < lines.length && steps.length === 0; i++) {
    const heading = (lines[i] ?? '').match(/^##\s*(.+)$/)?.[1]
    if (!heading || !['步骤', '要改', '重点', '清单', '要做'].some((k) => heading.includes(k))) continue
    for (let j = i + 1; j < lines.length && !/^##\s/.test(lines[j] ?? ''); j++) {
      const m = (lines[j] ?? '').match(/^ {0,3}(\d+)[.、)]\s+(.+)$/)
      if (m?.[1] && m[2]) steps.push({ n: Number(m[1]), text: stepText(m[2]) })
    }
  }
  return { title, steps: steps.slice(0, 30) }
}

export function progressIn(texts: string[]): { started: number[]; done: number[] } {
  const started = new Set<number>(), done = new Set<number>()
  for (const t of texts) for (const m of t.matchAll(PROGRESS)) (m[1] === '完成' ? done : started).add(Number(m[2]))
  return { started: [...started], done: [...done] }
}

// Icons drawn like the desktop app's own task list: dashed ring, spinning ring, filled check, dotted ring.
const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">${body}</svg>`
export const ICONS = {
  pending: svg('<circle cx="8" cy="8" r="6.6" fill="none" stroke="#8c8c8c" stroke-width="1.3" stroke-dasharray="2.6 2.6" stroke-linecap="round"/>'),
  running: svg('<circle cx="8" cy="8" r="6.4" fill="none" stroke="#5c5c5c" stroke-width="1.6"/>'
    + '<circle cx="8" cy="8" r="6.4" fill="none" stroke="#dcdcdc" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="11 29.2">'
    + '<animateTransform attributeName="transform" type="rotate" from="0 8 8" to="360 8 8" dur="0.9s" repeatCount="indefinite"/></circle>'),
  paused: svg('<circle cx="8" cy="8" r="6.6" fill="none" stroke="#ececec" stroke-width="1.3"/>'
    + '<circle cx="5.3" cy="8" r="0.95" fill="#ececec"/><circle cx="8" cy="8" r="0.95" fill="#ececec"/><circle cx="10.7" cy="8" r="0.95" fill="#ececec"/>'),
  done: svg('<circle cx="8" cy="8" r="7.3" fill="#8c8c8c"/><path d="M4.9 8.2 7 10.3l4.1-4.4" fill="none" stroke="#1a1a1a" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'),
  failed: svg('<circle cx="8" cy="8" r="7.3" fill="#d9644f"/><path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" fill="none" stroke="#1a1a1a" stroke-width="1.6" stroke-linecap="round"/>'),
} as const
export type IconName = keyof typeof ICONS

// Executor logos, monochrome line drawings the size of the old status dot:
// OpenAI from Tabler Icons (MIT) in a thin line, Gemini a solid sharp-tipped star, DeepSeek outlined from Simple Icons (CC0).
const LOGO_INK = '#d4d4d4'
const line = (viewBox: string, width: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="${viewBox}" fill="none" stroke="${LOGO_INK}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
export const LOGOS: Record<string, string> = {
  codex: line('0 0 24 24', 1.05, '<path d="M11.217 19.384a3.501 3.501 0 0 0 6.783 -1.217v-5.167l-6 -3.35"/><path d="M5.214 15.014a3.501 3.501 0 0 0 4.446 5.266l4.34 -2.534v-6.946"/><path d="M6 7.63c-1.391 -.236 -2.787 .395 -3.534 1.689a3.474 3.474 0 0 0 1.271 4.745l4.263 2.514l6 -3.348"/><path d="M12.783 4.616a3.501 3.501 0 0 0 -6.783 1.217v5.067l6 3.45"/><path d="M18.786 8.986a3.501 3.501 0 0 0 -4.446 -5.266l-4.34 2.534v6.946"/><path d="M18 16.302c1.391 .236 2.787 -.395 3.534 -1.689a3.474 3.474 0 0 0 -1.271 -4.745l-4.308 -2.514l-5.955 3.42"/>'),
  gemini: `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"><path fill="${LOGO_INK}" d="M12 1C12.6 7 17 11.4 23 12C17 12.6 12.6 17 12 23C11.4 17 7 12.6 1 12C7 11.4 11.4 7 12 1Z"/></svg>`,
  deepseek: line('-1 -1 26 26', 1.2, '<path d="M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16-.39.024-.32.472-.234.763.09.288.207.487.371.74.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.168-1.361-.801-2.5-1.86-3.301-3.306-.775-1.393-1.225-2.888-1.299-4.482-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774.868.86 1.525 1.887 2.202 2.89.72 1.066 1.494 2.082 2.48 2.915.348.291.626.513.892.677-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287.3.3 0 0 1 .113.074.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078.253.253 0 0 1-.114-.358 1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.392.451.462.576.685.915.176.264.336.536.446.848.066.194-.02.353-.25.45"/>'),
}
const ALT: Record<IconName, string> = { pending: '未开始', running: '进行中', paused: '已停下', done: '已完成', failed: '失败' }

// The icon of one step: done, being done (spinning while the run lives, dotted once it stopped), or not yet.
export function stepIcon(card: Card, n: number): IconName {
  if (card.done.includes(n)) return 'done'
  if (card.started.includes(n)) return card.finished ? 'paused' : 'running'
  return 'pending'
}

type Live = { calls: number; activity: string; texts: string[] }

// Codex `codex exec --json` events: commands it runs and what it says.
export function readCodex(jsonl: string): Live {
  const live: Live = { calls: 0, activity: '', texts: [] }
  for (const line of jsonl.split('\n')) {
    let ev: { type?: string; item?: { type?: string; command?: string; text?: string } }
    try { ev = JSON.parse(line) } catch { continue }
    const item = ev.item ?? {}
    if (item.type === 'command_execution' && ev.type === 'item.started') live.activity = `运行：${short(String(item.command ?? '').replace(/^\/bin\/\w+ -lc /, ''), 80)}`
    if (item.type === 'command_execution' && ev.type === 'item.completed') live.calls++
    if (item.type === 'agent_message' && ev.type === 'item.completed') {
      live.texts.push(String(item.text ?? ''))
      const said = firstLine(String(item.text ?? ''))
      if (said) live.activity = short(said, 90)
    }
  }
  return live
}

// DeepSeek through `claude -p --output-format stream-json`: assistant text and tool calls.
export function readClaude(jsonl: string): Live {
  const live: Live = { calls: 0, activity: '', texts: [] }
  for (const line of jsonl.split('\n')) {
    let ev: { type?: string; message?: { content?: { type?: string; text?: string; name?: string }[] } }
    try { ev = JSON.parse(line) } catch { continue }
    if (ev.type !== 'assistant') continue
    for (const block of ev.message?.content ?? []) {
      if (block.type === 'tool_use') { live.calls++; live.activity = `使用 ${block.name ?? '工具'}` }
      if (block.type === 'text' && block.text) {
        live.texts.push(block.text)
        const said = firstLine(block.text)
        if (said) live.activity = short(said, 90)
      }
    }
  }
  return live
}

// Gemini (agy) writes no transcript while it works; its log only shows each model call.
export function readAgy(log: string): Live {
  const calls = (log.match(/streamGenerateContent/g) ?? []).length
  return { calls, activity: `Gemini 运行中不显示过程，已调用模型 ${calls} 次`, texts: [] }
}

const runIdMs = (name: string) => {
  const m = name.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-/)
  const [y, mo, d, h, mi, s] = (m ?? []).slice(1).map(Number)
  return m ? new Date(y ?? 0, (mo ?? 1) - 1, d ?? 1, h ?? 0, mi ?? 0, s ?? 0).getTime() : 0
}

async function readTail($: Engine, path: string, size: number): Promise<string> {
  const max = 3 * 1048576
  const offset = Math.max(0, size - max)
  const text = String(await $.fs.read(path, { offset, length: size - offset }))
  return offset > 0 ? text.slice(text.indexOf('\n') + 1) : text
}

// Which run folder each card holds. Several dispatches can share one brief, so its text alone cannot tell
// their runs apart: the earliest-started card keeps a folder, and a later card holding the same one lets go
// of it and looks again among the folders nobody holds.
export function claimRuns(all: Card[]): { claimed: Set<string>; stale: Set<string> } {
  const claimed = new Set<string>(), stale = new Set<string>()
  for (const c of [...all].sort((a, b) => a.startedMs - b.startedMs)) {
    if (!c.runDir) continue
    if (claimed.has(c.runDir)) stale.add(c.id)
    else claimed.add(c.runDir)
  }
  return { claimed, stale }
}

// The oldest run folder that no other card holds, started with or after this card's call, whose brief is
// this call's brief (and whose --task is its --task); with no brief to read, the one whose --task is.
// dispatch.mjs starts after the call is made, so a folder from before it belongs to some other call.
export function runMatches(card: Pick<Card, 'task'>, brief: string | null, body: string | null, record: { task?: string | null } | null): boolean {
  const task = card.task ?? null
  if (brief !== null) return body !== null && body.trim() === brief.trim() && (!task || !record || record.task === task)
  return !!task && !!record && record.task === task
}
const RUN_SLACK_MS = 15000

async function findRunDir($: Engine, runsRoot: string, card: Card, brief: string | null, claimed: Set<string>): Promise<string | null> {
  if (brief === null && !card.task) return null
  const days = [...new Set([ymd(new Date(card.startedMs)), ymd(new Date(card.startedMs + 60000))])]
  for (const day of days) {
    const dir = `${runsRoot}/${day}`
    const entries = (await $.fs.list(dir).catch(() => [])).filter((e) => e.kind === 'dir').sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      const path = `${dir}/${e.name}`
      if (runIdMs(e.name) < card.startedMs - RUN_SLACK_MS || claimed.has(path)) continue
      const body = brief === null ? null : await $.fs.read(`${path}/brief-body.md`).then(String, () => null)
      if (brief !== null && body === null) continue
      const raw = await $.fs.read(`${path}/summary.json`).then(String, () => null)
      let record: { task?: string | null } | null = null
      try { record = raw === null ? null : JSON.parse(raw) } catch { record = null }
      if (runMatches(card, brief, body, record)) return path
    }
  }
  return null
}

const union = (a: number[], b: number[]) => [...new Set([...a, ...b])]

// One poll of one card: what changed, as a patch.
async function pollCard($: Engine, runsRoot: string, home: string, card: Card, now: number, claimed: Set<string>): Promise<Partial<Card>> {
  const patch: Partial<Card> = { nowMs: now }
  let runDir = card.runDir
  if (!runDir) {
    const brief = card.briefPath === null ? null : await $.fs.read(card.briefPath.replace(/^~(?=\/)|^\$HOME(?=\/)/, home)).then(String, () => null)
    runDir = await findRunDir($, runsRoot, card, brief, claimed)
    if (!runDir) {
      if (now - card.startedMs > FIND_LIMIT_MS) patch.finished = { status: 'missing', durationSec: null, summary: '卡片没认出这次派活，派活本身可能还在跑', model: null }
      return patch
    }
    patch.runDir = runDir
    // A brief the call's command did not let us read: the run folder keeps its text.
    if (card.steps.length === 0) {
      const body = await $.fs.read(`${runDir}/brief-body.md`).then(String, () => null)
      if (body !== null) Object.assign(patch, parseBrief(body))
    }
  }
  const summary = await $.fs.read(`${runDir}/summary.json`).catch(() => null)
  let deadline = card.startedMs + GIVE_UP_MS
  if (summary !== null) {
    try {
      const s = JSON.parse(String(summary))
      if (s.status === 'running') {
        const d = Date.parse(String(s.deadlineAt ?? ''))
        if (Number.isFinite(d)) deadline = d
        throw new Error('still running')
      }
      const finished: Finished = {
        status: String(s.status ?? 'failed'), durationSec: typeof s.durationSec === 'number' ? s.durationSec : null,
        summary: short(firstLine(String(s.summary || s.reason || '')), 140),
        model: s.model ?? (s.effort ? `默认模型 · ${s.effort}` : null),
      }
      patch.finished = finished
      patch.executor = s.executor ?? card.executor
      patch.tried = (s.trail ?? []).filter((t: { kind?: string }) => t.kind === 'quota' || t.kind === 'unavailable').map((t: { executor: string }) => t.executor)
      if (finished.status === 'completed') patch.done = card.steps.map((st) => st.n)
      return patch
    } catch { /* still running; or a bad summary, read again next time (it is written atomically) */ }
  }
  if (now > deadline) {
    patch.finished = { status: 'unknown', durationSec: null, summary: '派活脚本没有写下结果就停了（可能被强行终止）', model: null }
    return patch
  }
  const entries = await $.fs.list(runDir).catch(() => [])
  const execs = entries.filter((e) => e.kind === 'dir' && NAMES[e.name]).sort((a, b) => a.mtimeMs - b.mtimeMs)
  const current = execs.at(-1)
  if (!current) return patch
  patch.executor = current.name
  patch.tried = execs.slice(0, -1).map((e) => e.name)
  const file = current.name === 'gemini' ? 'agy.log' : 'events.jsonl'
  const path = `${runDir}/${current.name}/${file}`
  const stat = (await $.fs.list(`${runDir}/${current.name}`).catch(() => [])).find((e) => e.name === file)
  if (!stat) { patch.activity = '启动中'; return patch }
  const text = await readTail($, path, stat.size).catch(() => '')
  const live = current.name === 'codex' ? readCodex(text) : current.name === 'gemini' ? readAgy(text) : readClaude(text)
  const prog = progressIn(live.texts)
  // Only the log's tail is read, so ticks that scrolled out of it are kept; a new executor starts afresh.
  const same = card.executor === current.name
  return {
    ...patch, calls: same ? Math.max(card.calls, live.calls) : live.calls, activity: live.activity || '启动中', lastMs: stat.mtimeMs,
    started: same ? union(card.started, prog.started) : prog.started, done: same ? union(card.done, prog.done) : prog.done,
  }
}

export const register: Register = (on) => {
  let isPolling = false

  on('session.start', async ($, e, next) => {
    const home = (await $.env.get('HOME')) ?? ''
    const runsRoot = `${(await $.env.get('ORCH_HOME')) ?? `${home}/.claude/orchestrator`}/runs`
    $.clock.every(POLL_MS, () => {
      if (isPolling) return
      isPolling = true
      void (async () => {
        try {
          const all = await read($, cards)
          const { claimed, stale } = claimRuns(Object.values(all))
          // A card that shared another's folder starts over: no folder, no progress of that run's.
          const open = Object.values(all).filter((c) => !c.finished || stale.has(c.id))
            .map((c) => (stale.has(c.id) ? { ...c, runDir: null, executor: null, tried: [], started: [], done: [], calls: 0, activity: '启动中', lastMs: null, finished: null } : c))
            .sort((a, b) => a.startedMs - b.startedMs)
          if (open.length === 0) return
          const now = await $.clock.now()
          // One after another, oldest first, so two cards never take the same new folder.
          const patches: Partial<Card>[] = []
          for (const c of open) {
            const patch = await pollCard($, runsRoot, home, c, now, claimed).catch(() => ({ nowMs: now }) as Partial<Card>)
            if (patch.runDir) claimed.add(patch.runDir)
            patches.push(stale.has(c.id) ? { ...c, ...patch } : patch)
          }
          await update($, cards, (m) => {
            const out = { ...m }
            open.forEach((c, i) => { const cur = out[c.id]; if (cur) out[c.id] = { ...cur, ...patches[i] } as Card })
            return out
          })
        } finally { isPolling = false }
      })()
    })
    return next(e)
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const home = (await $.env.get('HOME')) ?? ''
    const call = dispatchCall(e.command, home)
    if (call) {
      const now = await $.clock.now()
      // A path still relative after the command's own `cd` is read from where the session's shell runs.
      const cwd = call.relative || (call.cd && !call.cd.startsWith('/')) ? await $.session.cwd().catch(() => null) : null
      const resolve = (p: string | null) => (p && !p.startsWith('/') ? (cwd ? joinPath(cwd, p) : null) : p)
      const briefPath = resolve(call.brief)
      const text = briefPath === null ? '' : await $.fs.read(briefPath).then(String, () => '')
      const { title, steps } = parseBrief(text)
      const card: Card = {
        id: e.tool_use_id, startedMs: now, nowMs: now, briefPath, task: call.task, cd: resolve(call.cd), title, steps, runDir: null, executor: null, tried: [],
        started: [], done: [], calls: 0, activity: '等待派活脚本启动', lastMs: null, finished: null,
      }
      await update($, cards, (m) => {
        const kept = Object.values(m).sort((a, b) => b.startedMs - a.startedMs).slice(0, 49)
        return { ...Object.fromEntries(kept.map((c) => [c.id, c])), [card.id]: card }
      })
      // A row of its own at the transcript's end, right under this call's row: there the desktop draws it
      // at the conversation's full width, like its own task card, where a tool row's additions sit indented.
      const placed = await $.ui.place({ id: card.id }).then(() => true, () => false)
      if (placed) await update($, cards, (m) => (m[card.id] ? { ...m, [card.id]: { ...m[card.id], placed: true } as Card } : m))
    }
    return next(e)
  })

  // The terminal's card: text glyphs in a rounded frame.
  const drawTextCard = (ui: ReturnType<Engine['ui']['resolve']>, card: Card) => {
    const { Box, Text } = ui
    const f = card.finished
    const isGemini = card.executor === 'gemini'
    const name = card.executor ? NAMES[card.executor] ?? card.executor : '等待执行者'
    const elapsed = f?.durationSec != null ? duration(f.durationSec) : duration((card.nowMs - card.startedMs) / 1000)
    const mark = !f ? '●' : f.status === 'completed' ? '✓' : UNSURE.has(f.status) ? '?' : '✗'
    const markColor = !f ? 'warning' : f.status === 'completed' ? 'success' : UNSURE.has(f.status) ? 'inactive' : 'error'
    const header = `${name}${f?.model ? ` · ${f.model}` : ''}`
    const fallback = fallbackNote(card)
    const doing = card.started.filter((n) => !card.done.includes(n))
    const footer = f
      ? `${STATUS[f.status] ?? f.status}${f.summary ? ` · ${f.summary}` : ''}`
      : `${card.activity}${card.lastMs ? `${GAP}${duration((card.nowMs - card.lastMs) / 1000)}` : ''}`
    return (
      <Box flexDirection="column" borderStyle="round" borderDimColor paddingX={1} marginLeft={2}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text><Text color={markColor}>{mark}</Text> <Text bold>{header}</Text></Text>
          <Text dimColor tabular>{elapsed}</Text>
        </Box>
        {card.title !== '' && <Text dimColor>{card.title}</Text>}
        {fallback !== '' && <Text color="warning">{fallback}</Text>}
        {card.steps.map((st) => (
          <Text dimColor={card.done.includes(st.n)}>
            <Text color={card.done.includes(st.n) ? 'success' : doing.includes(st.n) ? 'warning' : 'inactive'}>
              {card.done.includes(st.n) ? '✓' : doing.includes(st.n) ? '◐' : '○'}
            </Text>{' '}{st.n}. {st.text}
          </Text>
        ))}
        {!f && isGemini && card.steps.length > 0 && <Text dimColor italic>Gemini 做完后一次性打勾</Text>}
        {footer !== '' && <Text dimColor>{footer}</Text>}
      </Box>
    )
  }


  // The desktop and mobile card: the app's own task card (an icon and plain text per row, its padding and
  // row spacing), headed by the executor's logo, name and time. No small print under the rows,
  // except why a run failed and that Gemini ticks only at the end.
  const drawRichCard = (ui: ReturnType<Engine['ui']['resolve']>, card: Card) => {
    const { Box, Text } = ui
    // Desktop and mobile both draw Svg; the terminal never reaches this card.
    const Svg = (ui as unknown as { Svg: ElementConstructor<SvgProps> }).Svg
    const f = card.finished
    const name = card.executor ? NAMES[card.executor] ?? card.executor : '等待执行者'
    const elapsed = f?.durationSec != null ? duration(f.durationSec) : duration((card.nowMs - card.startedMs) / 1000)
    const fallback = fallbackNote(card)
    const unsure = !!f && UNSURE.has(f.status)
    const failed = !!f && f.status !== 'completed' && !unsure
    const footer = f
      ? `${STATUS[f.status] ?? f.status}${f.summary ? ` · ${f.summary}` : ''}`
      : `${card.activity}${card.lastMs ? `${GAP}${duration((card.nowMs - card.lastMs) / 1000)}` : ''}`
    const icon = (n: IconName) => (
      <Svg source={ICONS[n]} alt={ALT[n]} width={16} height={16} isInteractive={n === 'running' ? true : undefined} />
    )
    const badge = card.executor && LOGOS[card.executor]
      ? <Svg source={LOGOS[card.executor] ?? ''} alt={name} width={18} height={18} />
      : icon(failed ? 'failed' : unsure ? 'paused' : f ? 'done' : 'running')
    const rows: { key: string; icon: IconName; text: string }[] = card.steps.length > 0
      ? card.steps.map((st) => ({ key: `s${st.n}`, icon: stepIcon(card, st.n), text: st.text }))
      : [{ key: 'all', icon: !f ? 'running' : failed ? 'failed' : unsure ? 'paused' : 'done', text: card.title || '派活' }]
    return (
      <Box flexDirection="column" borderStyle="round" borderDimColor paddingX="md" paddingY="md" gap="sm">
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Box flexDirection="row" alignItems="center" gap="sm">{badge}<Text size="heading" weight="semibold">{name}</Text></Box>
          <Text dimColor tabular>{elapsed}</Text>
        </Box>
        {fallback !== '' && <Text color="text-warning">{fallback}</Text>}
        {rows.map((r) => (
          <Box key={r.key} flexDirection="row" alignItems="center" gap="sm">
            {icon(r.icon)}
            <Text color={r.icon === 'running' || r.icon === 'paused' ? 'text-primary' : 'text-secondary'}>{r.text}</Text>
          </Box>
        ))}
        {!f && card.executor === 'gemini' && card.steps.length > 0 && <Text size="footnote" color="text-muted">Gemini 做完后一次性打勾</Text>}
        {failed && <Text size="footnote" color="text-danger" maxLines={2}>{footer}</Text>}
        {unsure && <Text size="footnote" color="text-muted" maxLines={2}>{footer}</Text>}
      </Box>
    )
  }

  // One card, drawn under a tool row or under a folded group line, in the surface's own manner.
  const isRich = (surface: string) => surface === 'desktop' || surface === 'mobile'
  const drawCard = (ui: ReturnType<Engine['ui']['resolve']>, surface: string, card: Card) =>
    isRich(surface) ? drawRichCard(ui, card) : drawTextCard(ui, card)

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const row = await next(e)
    const all = await read($, cards)
    const card = e.props.tool === 'Bash' ? all[e.props.tool_use_id] : undefined
    if (!card || (card.placed && isRich(e.surface))) return row
    const ui = $.ui.resolve(e)
    return <ui.Box flexDirection="column" gap="sm">{row}{drawCard(ui, e.surface, card)}</ui.Box>
  })

  // The desktop app folds a run of shell commands into one line ("ran 2 shell commands"):
  // no ToolUse row is drawn then, so the cards of the dispatch calls in it go under that line.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const row = await next(e)
    if (e.props.isExpanded) return row
    const all = await read($, cards)
    const found = e.props.calls.map((c) => (c.tool === 'Bash' && c.tool_use_id ? all[c.tool_use_id] : undefined))
      .filter((c): c is Card => !!c && !(c.placed && isRich(e.surface)))
    if (found.length === 0) return row
    const ui = $.ui.resolve(e)
    return <ui.Box flexDirection="column" gap="sm">{row}{found.map((c) => drawCard(ui, e.surface, c))}</ui.Box>
  })

  // The placed row of a dispatch call: the card itself, on desktop and mobile. The terminal keeps
  // its card under the tool row, so it draws nothing here.
  on('ui.render', { component: 'Placed' }, async ($, e, next) => {
    if (e.props.plugin !== 'dispatch-progress' || !isRich(e.surface)) return next(e)
    const card = (await read($, cards))[e.props.id]
    if (!card) return next(e)
    return drawRichCard($.ui.resolve(e), card)
  })
}
