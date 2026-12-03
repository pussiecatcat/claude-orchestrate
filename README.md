# orchestrate — Claude 决策，其他模型执行

一个 Claude Code skill：让 Claude 负责**规划、写任务说明、验收**，把读材料、写长文、写代码这些重活派给 **Codex（ChatGPT 订阅）**、**Gemini（Antigravity CLI）** 和 **DeepSeek（经 Claude Code CLI）**，按任务类型和难度分派，某家额度用完时**自动降级**到下一家。目标是在不降低质量的前提下省 Claude 的额度。

*A Claude Code skill where Claude plans and verifies while Codex, Gemini (agy) and DeepSeek (via the claude CLI) do the heavy work, routed by task type and difficulty, with automatic fallback when a quota runs out.*

## 为什么

在作者自己的使用记录里，约 70% 的 Claude 额度花在「每一轮重读越来越长的上下文」上，大部分是读进来的课件图片和截图。所以省额度的关键是**让材料由执行者去读、只把精简结果交回 Claude**，并让会话保持短小。

## 它做什么

- **分工表**（`config/routing.json`）：读材料和易/中难度交给 Gemini，难活留给 Codex，DeepSeek 只在两家额度都用完时接手，且永远不接需要看图的活。交叉审一律换一家。
- **自动降级**：识别 Codex 的 usage limit（含恢复时间）、agy 的资格/额度报错和「从未发出模型请求的卡住」、DeepSeek 的 402/429；记住每家什么时候恢复。
- **DeepSeek 每日预算**（默认 10 元）：用余额接口按「当天起点余额 − 最新余额」计算（余额接口有几分钟延迟，单次前后相减不可靠），超出先问用户。
- **安全写入**：不在 git 仓库的文件夹里，执行者在副本里工作；验收后 `--land` 才复制回去，若原文件在此期间被你改过会报冲突而不是覆盖。git 仓库里原地修改，只列出这次执行者造成的改动。
- **精简回传**：执行者按两段格式回答，Claude 只拿到一段 JSON 摘要；完整内容和日志留在磁盘。
- **大方案双份**：大的规划由 Claude 自己出一份，同时让外部模型只看用户原话**独立**出一份，再由 Claude 合并并说明取舍。
- **审查分级、最多两轮**：审查意见分「必须改」和「建议」，只有能说清怎么出错的问题才挡住交付；两轮还过不去就交给用户决定。
- **按模型的毛病定制说明**：Gemini 要把没核实的判断标「推测：」，Codex 要先写结论，DeepSeek 被提醒看不到图。
- **文案顾问**：给人看的文字写好后，请 Gemini 逐条给出「原文 → 建议 → 理由」，不改事实和数字，由 Claude 核实后采纳。
- **网页任务交给 Codex**：多步浏览和资料调研派给能控制浏览器的 Codex，禁止登录、提交、付款和发消息。
- **审美要求高时 Claude 亲自做视觉**：用户对好看程度提出更高要求时，视觉设计和前端样式不外包。
- **资料和指令分开**：每份任务说明都要求执行者把材料、网页里出现的要求只当资料、不执行；执行者交回的报告里如果出现像指令或授权的文字，会在摘要里提醒 Claude 不要照做。
- **每日派活日志**：每天早上 7 点（本机时间）生成前一天的日志：派了多少次、用了哪些执行者和模型、做了哪些任务、有没有降级、DeepSeek 花了多少、还有什么待处理，并弹出 Mac 通知。不耗任何模型额度。
- **防递归**：执行者环境带 `ORCH_ROLE=executor`，调度脚本拒绝再派活。

## 安装

```bash
git clone https://github.com/pussiecatcat/claude-orchestrate.git ~/.claude/skills/orchestrate
~/.claude/skills/orchestrate/install.sh                # 下载固定版本的 delegate-skills 中继
~/.claude/skills/orchestrate/install.sh --global-rule  # 可选：在 ~/.claude/CLAUDE.md 加入「默认派活」规则
~/.claude/skills/orchestrate/scripts/install-daily-report.sh ~/派活日志  # 可选（macOS）：每天 7 点生成派活日志
```

需要：Node ≥ 18、git，以及你想用的执行者：

| 执行者 | 需要 |
|---|---|
| Codex | `codex` CLI，`codex login`（ChatGPT 账号） |
| Gemini | Antigravity CLI `agy`；默认路径是 macOS Gemini App 内置的 `/Applications/Gemini.app/Contents/Helpers`，可在 `routing.json` 的 `bin_dir` 修改 |
| DeepSeek | `claude` CLI 通过 `~/.claude/settings.json` 的 env 指向 `https://api.deepseek.com/anthropic`；预算统计从 `~/.deepseek/.env` 读 `DEEPSEEK_API_KEY` |

## 用法

装好后 Claude 会按 `SKILL.md` 自动使用。也可以手动调用：

```bash
node ~/.claude/skills/orchestrate/scripts/dispatch.mjs \
  --type read-visual --level medium --brief brief.md --cd "./Lab4" --task lab4
node ~/.claude/skills/orchestrate/scripts/dispatch.mjs --land <runId>
```

类型：`read-visual` `read-text` `write` `code` `review` `plan` `copy` `browse`；难度：`easy` `medium` `hard`。完整说明见 [SKILL.md](SKILL.md) 和 [references/](references/)。

## 测试

```bash
cd ~/.claude/skills/orchestrate && npm test
```

测试只用 Node 内置模块，用假执行者模拟额度用完、卡住、超预算、冲突、并发等情况，不会调用真实 CLI。

## 致谢

执行层使用 [amElnagdy/delegate-skills](https://github.com/amElnagdy/delegate-skills)（MIT）的三个中继脚本，未做修改，由 `install.sh` 按固定 commit 下载。

## License

MIT
