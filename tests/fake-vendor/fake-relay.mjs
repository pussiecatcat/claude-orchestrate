// Test double for the delegate-skills relays: writes result.json into --out-dir according to
// FAKE_<KIND>_SCENARIO (ok | quota | stall | other | unavailable). Optional FAKE_<KIND>_WRITE=<relpath>
// makes an "ok" run create that file under --cd.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function run(kind) {
  const argv = process.argv.slice(2);
  const val = (f) => { const i = argv.indexOf(f); return i === -1 ? undefined : argv[i + 1]; };
  const outDir = val('--out-dir');
  const cd = val('--cd');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'argv.json'), JSON.stringify(argv));
  writeFileSync(join(outDir, 'env.json'), JSON.stringify({
    PATH: process.env.PATH, ORCH_ROLE: process.env.ORCH_ROLE ?? null,
    CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT ?? null,
  }));
  const K = kind.toUpperCase();
  const scenario = process.env[`FAKE_${K}_SCENARIO`] ?? 'ok';
  if (scenario === 'reject') { process.stderr.write('relay: unknown flag --bogus\n'); process.exit(2); }
  const w = process.env[`FAKE_${K}_WRITE`]; // written whatever the scenario, to model partial work
  if (w) { mkdirSync(dirname(join(cd, w)), { recursive: true }); writeFileSync(join(cd, w), `written by ${kind}\n`); }
  const eventsPath = join(outDir, 'events.jsonl');
  const stderrPath = join(outDir, 'stderr.txt');
  writeFileSync(eventsPath, '');
  writeFileSync(stderrPath, '');
  const idField = { codex: 'threadId', agy: 'conversationId', claude: 'sessionId' }[kind];
  const result = { status: 'completed', finalMessage: '', eventsPath, stderrPath, touchedFiles: null, [idField]: `id-${kind}` };
  if (scenario === 'ok') {
    result.finalMessage = process.env[`FAKE_${K}_FINAL`] ?? `<<<SUMMARY>>>\nfake ${kind} ok\n<<<FULL>>>\nfull ${kind}`;
    if (kind === 'claude') result.usage = { input_tokens: 100, cache_read_input_tokens: 200, output_tokens: 50 };
  } else if (scenario === 'quota') {
    result.status = 'failed';
    if (kind === 'codex') copyFileSync(fileURLToPath(new URL('../fixtures/codex-usage-limit.events.jsonl', import.meta.url)), eventsPath);
    if (kind === 'agy') writeFileSync(stderrPath, 'Eligibility check failed: Your current account is not eligible\n');
    if (kind === 'claude') writeFileSync(stderrPath, 'API Error: 402 Insufficient Balance\n');
  } else if (scenario === 'stall') {
    result.status = 'stalled';
    result.error = 'agy logged no generation call; killed by the relay stall watchdog';
  } else if (scenario === 'other') {
    result.status = 'failed';
    writeFileSync(stderrPath, 'TypeError: boom\n');
  } else if (scenario === 'unavailable') {
    result.status = `${kind}_unavailable`;
  }
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  process.stdout.write(`result: ${join(outDir, 'result.json')}\n`);
  process.exit(result.status === 'completed' ? 0 : 1);
}
