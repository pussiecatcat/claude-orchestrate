---
name: orchestrate
description: Claude 规划和验收、外部模型（Codex / Gemini / DeepSeek）执行的派活流程。凡是需要读大量材料（PDF、课件、截图、网页、代码库）、产出整份文件（报告、网页、演示、多个代码文件）或做批量处理的任务，先用这个技能判断是自己做还是派出去，并按它的流程派活、验收、汇报。也适用于其他技能（实验报告、复习包、ARIS 等）里的重活。改一两处、回答问题、和用户讨论需求时不用。
---

# 派活编排

你是**决策者**：理解需求、拆任务、写任务说明、验收、拍板。重活交给执行者。目标是**在不降低质量的前提下省 Claude 额度**，所以：原始材料让执行者去读，回到你上下文里的只有摘要 JSON；绝不把执行日志、`events.jsonl`、`stderr.txt` 整个读进来。

如果环境变量 `ORCH_ROLE=executor` 存在，或任务说明说你是执行者：忽略本技能，自己完成任务。

## 1. 判断：自己做还是派出去

**自己做**：几次工具调用就能完成的小事；写说明 + 验收的成本接近自己做；需要和用户反复确认的讨论；涉及账号、付款、发送消息等需要用户亲自确认的操作；用户说「这次你自己做」「别派了」。

**派出去**：要读多页 PDF、多张图、长网页、大型代码库；产出量大（整份报告、整个网页、多个文件）；机械性的批量工作。

与其他技能冲突时，**本技能优先**：照那个技能的流程和质量要求规划，但其中的重活派出去；把那个技能的硬性要求（模板路径、章节结构、格式、字数、引用规则）原样写进任务说明的「技能要求」小节。ARIS 已经在调用外部模型的步骤照旧。

## 2. 分类和定级

- 类型 `--type`：`read-visual`（图片、图片化 PDF、截图、扫描件）· `read-text`（文本型 PDF、Markdown、代码、网页文本）· `write`（报告章节、文案、作文修改）· `code`（写代码、改文件、跑命令）· `review`（交叉审，只读）
- 难度 `--level`：`easy`（机械、规则明确、出错易发现）· `medium`（要理解但范围明确）· `hard`（影响结论或分数的核心部分、跨文件、需要推理）

谁来做由 `config/routing.json` 决定（说明见 [references/routing.md](references/routing.md)）：读材料和易/中活优先 Gemini，难活优先 Codex，DeepSeek 只在前两家额度用完时接手且不碰看图的活。你不用自己选执行者。

## 3. 写任务说明

只写**任务正文**，存成一个文件（例如 `<工作目录>/.orch/<任务>/brief-<n>.md`）。调度脚本会自动加上「你是执行者」的开头和两段式报告格式的结尾。正文模板见 [references/brief-templates.md](references/brief-templates.md)。执行者看不到你的对话和技能，任务需要的一切都要写进去。

## 4. 派活（后台运行）

```bash
node ~/.claude/skills/orchestrate/scripts/dispatch.mjs --type <类型> --level <难度> --brief <说明文件> --cd <工作目录> --task <任务名>
```

用 Bash 的 `run_in_background: true` 运行，结束时会通知你，不要轮询。可选参数：`--vision`（审查需要看图）、`--exclude <执行者>`（交叉审时排除作者）、`--session <执行者>:<id>`（返工，续接同一会话）、`--approve-paid`（用户同意超预算使用 DeepSeek 后）、`--timeout 2h`。

派活前后各给用户一行：「→ 派给 Gemini（读材料·中）」「← Gemini 完成（Codex 额度用完，已降级）」。

## 5. 读摘要 JSON，按 status 处理

| status | 怎么做 |
|---|---|
| `completed` | 读 `summary`（短摘要）；需要细节时只读 `fullPath` 里相关部分。`paid: true` 时告诉用户「这一步用了 DeepSeek（按量付费），用了 `tokens` 里的 token 数；今天累计约 `spentTodayCny` 元（余额接口有几分钟延迟，这次的扣费可能还没算进去）」。有 `staging` 时，改动还在副本里，验收通过后运行 `landCommand` 才会复制回原文件夹 |
| `needs_approval` | DeepSeek 已达每日预算（10 元），或查不到余额无法确认（看 `reason`）。问用户；同意后加 `--approve-paid` 重跑 |
| `all_exhausted` | 各家额度都用完。告诉用户 `retryAt`，让用户选：等待，或由你自己做（会耗 Claude 额度） |
| `no_executor` | 没有可用的执行者（CLI 没装、缺 key，或 `--exclude` / `--vision` 排除了所有人）。看 `reason`，不是额度问题 |
| `busy` | 这个文件夹有别的写入任务在跑。等它结束，或换个文件夹 |
| `failed` | 不是额度问题。看 `reason` 和 `relayOutput`；必要时只读 `resultPath` 同目录 `stderr.txt` 的最后几十行。执行者做了一半的东西保留在 `staging`（或 git 仓库里），`files` 列出了改动。多半是说明写得有问题，改说明后重派或用 `--session` 返工 |
| `refused` | 你处在执行者环境里，不该派活 |

`formatWarning: true` 表示执行者没按两段格式回答，摘要是截断的，全文在 `fullPath`。`warnings` 里有需要告诉用户的事（比如指向文件夹外的链接没放进副本）。

**land（复制回原文件夹）**：`landCommand` 返回 `landed` 即完成；返回 `conflict` 表示原文件夹里这些文件在派活后被用户改过，**不要自作主张加 `--force`**，把冲突列表告诉用户，让用户决定覆盖还是手动合并。删除不会自动生效，列在 `deletedNotApplied`。

**git 仓库**：执行者原地修改，`files` 只列这次执行者造成的改动（不含用户原有的未提交改动）。如果某家额度用完前已经改了文件，不会自动降级（`failed`，`reason` 会说明），先请用户检查或还原。

## 6. 验收

规则见 [references/review.md](references/review.md)。要点：易→看报告和改动列表；中→再抽查 1–2 处关键原文或重跑检查命令；难（以及 DeepSeek 做的中/难活）→再派一次交叉审：`--type review --exclude <作者>`。返工用 `--session <threadId>`（摘要 JSON 里的 `threadId` 已经是 `执行者:id` 格式），只发修改要求；不在 git 仓库时，返工会接着在上一次的副本里做，所以**返工前不要 land**，全部改完再 land 一次。

## 7. 分段与交接

多阶段任务在 `<工作目录>/.orch/` 维护 `task.json` 和 `handoff.md`，每阶段结束更新；下一阶段可在新会话里接着做。新会话先读 `handoff.md`，不要重读材料。规范见 [references/handoff.md](references/handoff.md)。
