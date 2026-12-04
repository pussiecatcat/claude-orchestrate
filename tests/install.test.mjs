process.env.ORCH_ROUTING_LOCAL = new URL('./.routing-local-does-not-exist', import.meta.url).pathname;
delete process.env.ORCH_ROUTING;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BEGIN, END, installRule } from '../scripts/install-global-rule.mjs';

const count = (s, sub) => s.split(sub).length - 1;
const tmp = () => join(mkdtempSync(join(tmpdir(), 'orch-inst-')), 'CLAUDE.md');

test('creates the file when missing', () => {
  const f = tmp();
  installRule(f);
  const s = readFileSync(f, 'utf8');
  assert.equal(count(s, BEGIN), 1);
  assert.ok(s.includes('ORCH_ROLE=executor'));
});

test('keeps existing text and is idempotent', () => {
  const f = tmp();
  writeFileSync(f, '# 我的规则\nA\n');
  installRule(f);
  installRule(f);
  const s = readFileSync(f, 'utf8');
  assert.ok(s.startsWith('# 我的规则\nA\n'));
  assert.equal(count(s, BEGIN), 1);
  assert.equal(count(s, END), 1);
});

test('replaces an old block in place', () => {
  const f = tmp();
  writeFileSync(f, `前\n${BEGIN}\n旧内容\n${END}\n后\n`);
  installRule(f);
  const s = readFileSync(f, 'utf8');
  assert.ok(!s.includes('旧内容'));
  assert.ok(s.startsWith('前\n') && s.trimEnd().endsWith('后'));
});

test('global rule creates nested parents and rejects incomplete or duplicate markers without changing data', () => {
  const nested = join(mkdtempSync(join(tmpdir(), 'orch-inst-')), 'parent/nested/CLAUDE.md');
  installRule(nested);
  assert.ok(readFileSync(nested, 'utf8').includes(BEGIN));
  for (const bad of [`prefix\n${BEGIN}`, `${END}\nsuffix`, `${END}\n${BEGIN}`, `${BEGIN}\n${END}\n${BEGIN}\n${END}`]) {
    const file = tmp(); writeFileSync(file, bad);
    assert.throws(() => installRule(file), /不成对/);
    assert.equal(readFileSync(file, 'utf8'), bad);
  }
});

test('global rule replaces the directory entry atomically', async () => {
  const { symlinkSync, lstatSync } = await import('node:fs');
  const referent = tmp(), link = tmp();
  writeFileSync(referent, '# existing\n');
  symlinkSync(referent, link);
  installRule(link);
  assert.equal(readFileSync(referent, 'utf8'), '# existing\n');
  assert.equal(lstatSync(link).isSymbolicLink(), false);
});

test('installer rejects Node below 18 before touching the old vendor', async () => {
  const { execFileSync } = await import('node:child_process');
  const { chmodSync, existsSync, mkdirSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'orch-install-'));
  const bin = join(dir, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'node'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bin, 'node'), 0o755);
  assert.throws(() => execFileSync('/bin/sh', [fileURLToPath(new URL('../install.sh', import.meta.url))], { env: { ...process.env, PATH: bin + ':/usr/bin:/bin', ORCH_HOME: join(dir, 'home') }, stdio: 'pipe' }), (err) => err.status === 1 && /Node 18/.test(err.stderr.toString()));
  assert.equal(existsSync(join(dir, 'home')), false);
});

test('failed vendor copy preserves existing installation; complete copy replaces it', async () => {
  const { execFileSync } = await import('node:child_process');
  const { chmodSync, existsSync, mkdirSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'orch-vendor-')), bin = join(dir, 'bin'), home = join(dir, 'home');
  mkdirSync(bin); mkdirSync(join(home, 'vendor/delegate-skills'), { recursive: true });
  writeFileSync(join(home, 'vendor/delegate-skills/old'), 'keep');
  const put = (name, body) => { writeFileSync(join(bin, name), '#!/bin/sh\nset -eu\n' + body); chmodSync(join(bin, name), 0o755); };
  put('node', `exec '${process.execPath}' "$@"\n`);
  put('git', 'if [ "$1" = clone ]; then\n mkdir -p "$4/skills"\n for k in codex agy claude; do mkdir -p "$4/skills/$k-delegate"; echo new > "$4/skills/$k-delegate/new"; done\n echo MIT > "$4/LICENSE"\nfi\n');
  put('cp', 'if [ "${FAIL_COPY:-}" = 1 ] && [ "$1" = -R ]; then exit 1; fi\nexec /bin/cp "$@"\n');
  const args = [fileURLToPath(new URL('../install.sh', import.meta.url))];
  const env = { ...process.env, PATH: bin + ':/usr/bin:/bin', ORCH_HOME: home };
  assert.throws(() => execFileSync('/bin/sh', args, { env: { ...env, FAIL_COPY: '1' }, stdio: 'pipe' }));
  assert.equal(readFileSync(join(home, 'vendor/delegate-skills/old'), 'utf8'), 'keep');
  execFileSync('/bin/sh', args, { env, stdio: 'pipe' });
  assert.equal(existsSync(join(home, 'vendor/delegate-skills/old')), false);
  for (const kind of ['codex', 'agy', 'claude']) assert.equal(readFileSync(join(home, `vendor/delegate-skills/skills/${kind}-delegate/new`), 'utf8').trim(), 'new');
});

test('daily-report installer writes absolute paths and includes node directory in PATH', async () => {
  const { execFileSync } = await import('node:child_process');
  const { chmodSync, mkdirSync, realpathSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'orch-plist-')), bin = join(dir, 'bin'); mkdirSync(bin);
  for (const name of ['launchctl', 'plutil']) { writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n'); chmodSync(join(bin, name), 0o755); }
  writeFileSync(join(bin, 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`); chmodSync(join(bin, 'node'), 0o755);
  execFileSync('/bin/sh', [fileURLToPath(new URL('../scripts/install-daily-report.sh', import.meta.url)), 'relative-reports'], { cwd: dir, env: { ...process.env, HOME: dir, ORCH_HOME: 'relative-home', PATH: bin + ':/usr/bin:/bin' }, stdio: 'pipe' });
  const plist = readFileSync(join(dir, 'Library/LaunchAgents/com.orchestrate.daily-report.plist'), 'utf8');
  assert.ok(plist.includes(`<string>${realpathSync(dir)}/relative-home</string>`));
  assert.ok(plist.includes(`<string>${realpathSync(dir)}/relative-reports</string>`));
  assert.ok(plist.includes(`<string>${bin}:/usr/bin:/bin:/usr/sbin:/sbin</string>`));
});

test('installer refuses an unknown option before touching anything', async () => {
  const { execFileSync } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'orch-args-'));
  assert.throws(() => execFileSync('/bin/sh', [fileURLToPath(new URL('../install.sh', import.meta.url)), '--global-rules'], { env: { ...process.env, ORCH_HOME: join(dir, 'home') }, stdio: 'pipe' }),
    (err) => err.status === 2 && /未知参数：--global-rules/.test(err.stderr.toString()));
  assert.equal(existsSync(join(dir, 'home')), false);
});

test('--progress-card adds this folder as a marketplace and installs the card at user scope; without claude it says how', async () => {
  const { execFileSync } = await import('node:child_process');
  const { chmodSync, mkdirSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'orch-card-')), bin = join(dir, 'bin'), log = join(dir, 'claude.log');
  mkdirSync(bin);
  const put = (name, body) => { writeFileSync(join(bin, name), '#!/bin/sh\nset -eu\n' + body); chmodSync(join(bin, name), 0o755); };
  put('node', `exec '${process.execPath}' "$@"\n`);
  put('git', 'if [ "$1" = clone ]; then\n mkdir -p "$4/skills"\n for k in codex agy claude; do mkdir -p "$4/skills/$k-delegate"; done\n echo MIT > "$4/LICENSE"\nfi\n');
  const script = fileURLToPath(new URL('../install.sh', import.meta.url));
  const skillDir = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
  const env = { ...process.env, PATH: bin + ':/usr/bin:/bin', ORCH_HOME: join(dir, 'home') };

  const without = execFileSync('/bin/sh', [script, '--progress-card'], { env, stdio: 'pipe', encoding: 'utf8' });
  assert.ok(!without.includes('progress card installed'));

  put('claude', `echo "$*" >> '${log}'\n`);
  const out = execFileSync('/bin/sh', [script, '--progress-card'], { env, encoding: 'utf8' });
  assert.ok(out.includes('progress card installed'));
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
    `plugin marketplace add ${skillDir}`,
    'plugin install dispatch-progress@claude-orchestrate --scope user',
  ]);
});

test('the marketplace file lists the card at the folder the repository ships it in', async () => {
  const { existsSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const market = JSON.parse(readFileSync(join(root, '.claude-plugin/marketplace.json'), 'utf8'));
  assert.equal(market.name, 'claude-orchestrate');
  const entry = market.plugins.find((p) => p.name === 'dispatch-progress');
  assert.ok(entry);
  const manifest = JSON.parse(readFileSync(join(root, entry.source, '.claude-plugin/plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'dispatch-progress');
  assert.ok(existsSync(join(root, entry.source, 'hooks/register.tsx')));
});

test('installing the rule keeps a private CLAUDE.md private', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'orch-rule-mode-')), 'CLAUDE.md');
  writeFileSync(f, '# mine\n');
  chmodSync(f, 0o600);
  installRule(f);
  assert.equal(statSync(f).mode & 0o777, 0o600);
});
