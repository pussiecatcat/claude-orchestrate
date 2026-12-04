#!/usr/bin/env node
// Install (or refresh) the orchestrate block in ~/.claude/CLAUDE.md. Only the text between the
// markers is ever touched. Usage: node install-global-rule.mjs [path-to-CLAUDE.md]
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BEGIN = '<!-- orchestrate:begin -->';
export const END = '<!-- orchestrate:end -->';

export const BLOCK = `${BEGIN}
## 默认分工：Claude 规划验收，外部模型执行

- 如果环境变量 ORCH_ROLE=executor 存在，或任务说明告诉你「你是执行者」：忽略本段，自己完成任务，不要再委派。
- 否则：接到需要读大量材料、产出整份文件或批量处理的任务时，先用 orchestrate 技能判断自己做还是派出去，并按它的流程派活、验收、汇报。
- 小任务（几次工具调用能完成）、和用户讨论需求、需要用户亲自确认的操作：自己做。
- 用户说「这次你自己做」「别派了」：当前任务不派。
- 与其他技能（实验报告、复习包、ARIS 等）冲突时，以 orchestrate 为准：照那个技能的流程和要求规划，重活派出去，并把它的硬性要求写进任务说明。
- 用户对审美、好看程度提出更高要求时，视觉设计和前端样式由你亲自做，不派出去；其余部分照常派。
- 用了 DeepSeek（按量付费）一定告诉用户花了多少；超过每日预算先问用户。
${END}`;

export function installRule(file) {
  const old = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const i = old.indexOf(BEGIN);
  const j = old.indexOf(END);
  if ((i === -1) !== (j === -1) || (j !== -1 && j < i) || old.split(BEGIN).length > 2 || old.split(END).length > 2) throw new Error(`BEGIN/END 标记不成对：${file}`);
  let next;
  if (i !== -1 && j > i) next = old.slice(0, i) + BLOCK + old.slice(j + END.length);
  else if (old.trim()) next = `${old.replace(/\s*$/, '')}\n\n${BLOCK}\n`;
  else next = `${BLOCK}\n`;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${randomBytes(8).toString('hex')}`;
  // Keep the file's own permissions: CLAUDE.md may be private (0600).
  const mode = existsSync(file) ? statSync(file).mode & 0o777 : null;
  try {
    writeFileSync(tmp, next);
    if (mode !== null) chmodSync(tmp, mode);
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
  return file;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = process.argv[2] ?? join(homedir(), '.claude', 'CLAUDE.md');
  try { console.log(`installed orchestrate rule into ${installRule(target)}`); }
  catch (err) { process.stderr.write(`${err.message}\n`); process.exitCode = 1; }
}
