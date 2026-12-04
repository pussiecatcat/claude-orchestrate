import { spawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { vendorDir } from './config.mjs';
import { readDeepseekKey } from './budget.mjs';
import { SUMMARY_MARK } from './report.mjs';

export const relayScript = (kind) => join(vendorDir(), 'skills', `${kind}-delegate`, 'scripts', 'relay.mjs');

const SESSION_FLAG = { codex: '--session', agy: '--conversation', claude: '--session' };
const SESSION_FIELD = { codex: 'threadId', agy: 'conversationId', claude: 'sessionId' };

export function buildRelayInvocation(spec, { briefPath, cd, outDir, readOnly, session, timeout, stallTimeout, gitRepo = true, network = false }, baseEnv = process.env) {
  const args = [relayScript(spec.relay), '--brief', briefPath, '--cd', cd, '--out-dir', outDir];
  if (timeout) args.push('--timeout', timeout);
  if (spec.model) args.push('--model', spec.model);
  if (spec.effort) args.push('--effort', spec.effort);
  if (readOnly) args.push('--read-only');
  // A resumed Codex run otherwise falls back to Codex's configured sandbox, which may be read-only.
  else if (spec.relay === 'codex') args.push('--sandbox', 'workspace-write');
  if (spec.relay === 'codex' && !gitRepo) args.push('--skip-git-repo-check');
  // Web tasks: Codex needs network inside its workspace-write sandbox and live web search.
  if (spec.relay === 'codex' && network && !readOnly) args.push('--network-access', '--web-search', 'live');
  if (spec.relay === 'agy' && stallTimeout) args.push('--stall-timeout', stallTimeout);
  // agy's own print timeout defaults to 30m and would cut long runs short of --timeout.
  if (spec.relay === 'agy' && timeout) args.push('--print-timeout', timeout);
  if (session) args.push(SESSION_FLAG[spec.relay], session);

  const env = { ...baseEnv, ORCH_ROLE: 'executor' };
  if (spec.relay === 'agy' && spec.binDir) env.PATH = `${spec.binDir}:${baseEnv.PATH ?? ''}`;
  // The desktop app's entrypoint makes the child claude CLI look for desktop auth ("Not logged in").
  if (spec.relay === 'claude') {
    delete env.CLAUDE_CODE_ENTRYPOINT;
    const key = readDeepseekKey(baseEnv.ORCH_DEEPSEEK_ENV);
    if (key) {
      env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic';
      env.ANTHROPIC_AUTH_TOKEN = key;
    }
  }
  return { cmd: process.execPath, args, env, outDir };
}

// The relay's own stdout/stderr go to <outDir>/relay-output.txt so a pre-run rejection
// (bad flag, oversized brief) is still explainable when no result.json is written.
export function runRelay(inv, { signal } = {}) {
  mkdirSync(inv.outDir, { recursive: true });
  const logPath = join(inv.outDir, 'relay-output.txt');
  const fd = openSync(logPath, 'w');
  return new Promise((resolve) => {
    const child = spawn(inv.cmd, inv.args, { env: inv.env, stdio: ['ignore', fd, fd], detached: process.platform !== 'win32' });
    const kill = (sig) => {
      try { if (process.platform === 'win32') child.kill(sig); else process.kill(-child.pid, sig); } catch { /* already exited */ }
    };
    let killTimer;
    const abort = () => { kill('SIGTERM'); killTimer = setTimeout(() => kill('SIGKILL'), 500); };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    let settled = false;
    const done = (exitCode) => {
      if (settled) return; // 'error' and 'exit' can both fire
      settled = true;
      clearTimeout(killTimer);
      // The relay may exit on SIGTERM while tools it started ignore it: finish the group off.
      if (signal?.aborted) kill('SIGKILL');
      signal?.removeEventListener('abort', abort);
      closeSync(fd);
      const file = join(inv.outDir, 'result.json');
      let result = null;
      try {
        result = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
      } catch { /* malformed result */ }
      resolve({ exitCode, result, relayOutput: result ? '' : readTail(logPath).split('\n').filter(Boolean).slice(-8).join('\n') });
    };
    child.on('error', () => done(127));
    child.on('exit', (code) => done(code ?? 1));
  });
}

const MAX_TAIL = 2 * 1024 * 1024;
export function readTail(file) {
  if (!file) return '';
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    const len = Math.min(size, MAX_TAIL);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    let text = buf.toString('utf8');
    if (size > len) {
      const prev = Buffer.alloc(1);
      readSync(fd, prev, 0, 1, size - len - 1);
      if (prev[0] !== 10) text = text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : '';
    }
    return text;
  } catch { return ''; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// agy has no events stream; its glog-style log marks errors/warnings with a leading "E"/"W"
// (the real eligibility failure seen on this machine was a W line: "PERMISSION_DENIED ... Verify your account").
const agyErrorLines = (logPath) => readTail(logPath).split('\n').filter((l) => /^[EW]\d{4}/.test(l)).join('\n');

// The agy relay's marker for an actual model request in agy.log.
const AGY_GENERATION_MARKER = 'streamGenerateContent';
export function countModelCalls(logPath) {
  if (!logPath) return null;
  let fd;
  try {
    fd = openSync(logPath, 'r');
    if (!fstatSync(fd).isFile()) return null;
    const buf = Buffer.alloc(64 * 1024);
    let carry = '', count = 0, n;
    while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) {
      const text = carry + buf.toString('utf8', 0, n);
      let at = 0, hit;
      while ((hit = text.indexOf(AGY_GENERATION_MARKER, at)) !== -1) { count++; at = hit + AGY_GENERATION_MARKER.length; }
      carry = text.slice(Math.max(at, text.length - AGY_GENERATION_MARKER.length + 1));
    }
    return count;
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// claude -p may end a long answer over several assistant messages, and the relay keeps only the
// last one as finalMessage. Rebuild the answer from the message that opens the report onwards.
export function claudeAnswerFromEvents(eventsText) {
  const texts = [];
  for (const line of eventsText.split('\n')) {
    if (!line.includes('"assistant"')) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev.type !== 'assistant') continue;
    for (const block of ev.message?.content ?? []) if (block.type === 'text' && block.text?.trim()) texts.push(block.text);
  }
  let start = -1;
  for (let i = texts.length - 1; i >= 0 && start === -1; i--) if (texts[i].includes(SUMMARY_MARK)) start = i;
  return start === -1 ? null : texts.slice(start).join('');
}

function finalMessageOf(result, relayKind) {
  const message = result.finalMessage ?? '';
  if (relayKind !== 'claude' || message.includes(SUMMARY_MARK) || !result.eventsPath) return message;
  try { return claudeAnswerFromEvents(readFileSync(result.eventsPath, 'utf8')) ?? message; } catch { return message; }
}

export function loadArtifacts(result, relayKind, relayOutput = '') {
  if (!result) return { status: 'failed', eventsText: '', stderrText: '', errorText: `relay produced no result.json\n${relayOutput}`, finalMessage: '', sessionId: null, modelCalls: null };
  return {
    modelCalls: relayKind === 'agy' ? countModelCalls(result.logPath) : null,
    status: result.status,
    eventsText: readTail(result.eventsPath),
    stderrText: readTail(result.stderrPath),
    errorText: [result.error ?? '', relayKind === 'agy' ? agyErrorLines(result.logPath) : ''].join('\n'),
    finalMessage: finalMessageOf(result, relayKind),
    sessionId: result[SESSION_FIELD[relayKind]] ?? null,
  };
}
