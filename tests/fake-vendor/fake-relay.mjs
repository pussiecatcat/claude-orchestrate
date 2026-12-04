// Test double for the delegate-skills relays: writes result.json into --out-dir according to
// FAKE_<KIND>_SCENARIO (ok | quota | stall | other | unavailable | hang | answered-hang | half-hang). Optional FAKE_<KIND>_WRITE=<relpath>
// makes an "ok" run create that file under --cd.
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

export function run(kind) {
  const argv = process.argv.slice(2);
  const options = Object.fromEntries(['brief', 'cd', 'out-dir', 'timeout', 'model'].map((k) => [k, { type: 'string' }]));
  options['read-only'] = { type: 'boolean' };
  if (kind === 'codex') {
    for (const k of ['session', 'sandbox', 'web-search', 'effort']) options[k] = { type: 'string' };
    for (const k of ['skip-git-repo-check', 'network-access']) options[k] = { type: 'boolean' };
  } else if (kind === 'agy') {
    for (const k of ['conversation', 'stall-timeout', 'print-timeout']) options[k] = { type: 'string' };
  } else options.session = { type: 'string' };
  try { parseArgs({ args: argv, options }); } catch (err) { process.stderr.write(`${err.message}\n`); process.exit(2); }
  const val = (f) => { const i = argv.indexOf(f); return i === -1 ? undefined : argv[i + 1]; };
  const outDir = val('--out-dir');
  const cd = val('--cd');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'argv.json'), JSON.stringify(argv));
  writeFileSync(join(outDir, 'env.json'), JSON.stringify({
    pid: process.pid, ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN,
    PATH: process.env.PATH, ORCH_ROLE: process.env.ORCH_ROLE ?? null,
    CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT ?? null,
  }));
  const K = kind.toUpperCase();
  let scenario = process.env[`FAKE_${K}_SCENARIO`] ?? 'ok';
  if (scenario === 'reject') { process.stderr.write('relay: unknown flag --bogus\n'); process.exit(2); }
  const w = process.env[`FAKE_${K}_WRITE`]; // written whatever the scenario, to model partial work
  if (w && argv.includes('--read-only')) scenario = 'other';
  if (w && !argv.includes('--read-only')) { mkdirSync(dirname(join(cd, w)), { recursive: true }); writeFileSync(join(cd, w), `written by ${kind}\n`); }
  // answered-hang: the last message is in final.txt but the relay has not written result.json yet;
  // half-hang: only the summary part made it. Both then hang until stopped.
  if (scenario === 'answered-hang') writeFileSync(join(outDir, 'final.txt'), `<<<SUMMARY>>>\nkept ${kind}\n<<<FULL>>>\nfull ${kind}\n`);
  if (scenario === 'half-hang') writeFileSync(join(outDir, 'final.txt'), `<<<SUMMARY>>>\nhalf ${kind}\n`);
  // stubborn-hang: a tool the relay started ignores SIGTERM and outlives the relay.
  if (scenario === 'stubborn-hang') {
    const tool = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' });
    writeFileSync(join(outDir, 'tool.pid'), String(tool.pid));
    process.on('SIGTERM', () => process.exit(143));
  }
  if (scenario === 'hang' || scenario.endsWith('-hang')) { setInterval(() => {}, 1000); return; }
  const eventsPath = join(outDir, 'events.jsonl');
  const stderrPath = join(outDir, 'stderr.txt');
  writeFileSync(eventsPath, '');
  writeFileSync(stderrPath, '');
  const idField = { codex: 'threadId', agy: 'conversationId', claude: 'sessionId' }[kind];
  const result = { status: 'completed', finalMessage: '', eventsPath, stderrPath, touchedFiles: null, [idField]: `id-${kind}` };
  if (w && argv.includes('--read-only')) result.error = 'read-only relay refuses FAKE_*_WRITE';
  if (scenario === 'ok') {
    result.finalMessage = process.env[`FAKE_${K}_FINAL`] ?? `<<<SUMMARY>>>\nfake ${kind} ok\n<<<FULL>>>\nfull ${kind}`;
    if (kind === 'claude') result.usage = { input_tokens: 100, cache_read_input_tokens: 200, output_tokens: 50 };
  } else if (scenario === 'quota') {
    result.status = 'failed';
    if (kind === 'codex') copyFileSync(fileURLToPath(new URL('../fixtures/codex-usage-limit.events.jsonl', import.meta.url)), eventsPath);
    if (kind === 'agy') writeFileSync(stderrPath, 'Eligibility check failed: Your current account is not eligible\n');
    if (kind === 'claude') writeFileSync(stderrPath, 'API Error: 402 Insufficient Balance\n');
  } else if (scenario === 'stall') {
    result.logPath = join(outDir, 'agy.log');
    writeFileSync(result.logPath, '');
    result.status = 'stalled';
    result.error = 'agy logged no generation call; killed by the relay stall watchdog';
  } else if (scenario === 'other') {
    result.status = 'failed';
    writeFileSync(stderrPath, 'TypeError: boom\n');
  } else if (scenario === 'unavailable') {
    result.status = `${kind}_unavailable`;
  }
  if (kind === 'claude' && process.env.FAKE_CLAUDE_BALANCE) writeFileSync(fileURLToPath(process.env.ORCH_BALANCE_URL), JSON.stringify({ balance_infos: [{ currency: 'CNY', total_balance: process.env.FAKE_CLAUDE_BALANCE }] }));
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  process.stdout.write(`result: ${join(outDir, 'result.json')}\n`);
  process.exit(result.status === 'completed' ? 0 : 1);
}
