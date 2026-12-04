# orchestrate — Claude 决策，其他模型执行

一个帮你**在不降低质量的前提下省 Claude 额度**的 Claude Code skill：Claude 只负责规划、写任务说明和验收，读材料、写长文、写代码这些重活派给 **Codex**（ChatGPT 订阅）、**Gemini**（Antigravity CLI，即 `agy`）和 **DeepSeek**。按任务类型和难度自动选人，某家额度用完或不可用就自动换下一家。

*Save Claude quota without sacrificing quality: a Claude Code skill where Claude plans and verifies while Codex, Gemini (`agy`) and DeepSeek (via the `claude` CLI) handle the heavy lifting, with task-based routing and automatic quota fallback.*

## 为什么

在作者自己的使用记录里，约 70% 的 Claude 额度花在「每轮重读越来越长的上下文」上，其中大部分是读进来的课件图片和截图。所以省额度的关键是**让执行者去读原始材料，只把精简结果交回 Claude**，主会话保持轻量。

装好之后，你照常跟 Claude 提需求：

1. Claude 判断这件事值不值得派出去，值得的话写一份任务说明，在后台派给合适的执行者，只给你报一行进度，例如 `→ 派给 Gemini（读材料 · 中）`。
2. 执行者读材料、干活，只交回一段简短摘要；完整报告和日志留在本地磁盘。
3. Claude 验收，必要时换一家交叉审查，通过后把结果合并回你的文件夹。

小改动、回答问题、和你讨论需求时，Claude 仍然自己做。

## 核心能力

**按分工派活，额度用完或不可用自动换人**
- 读材料和易、中难度的活优先交给 Gemini，难活优先交给 Codex；审查和网页任务优先 Codex，规划和文案优先 Gemini。前面的执行者额度用完或不可用（CLI 没装、缺 key）时，按顺序换下一家；DeepSeek 排在最后，且不接需要看图的活。规则见 `config/routing.json`。
- 自动识别各家的额度耗尽和限流报错，以及 Gemini 还没发出模型请求就卡住的情况，记下恢复或冷却时间，期间自动跳过这一家。
- DeepSeek 按量付费，设每日预算（默认 10 元，按本机今天第一次查余额以来估算的花费统计；每日预算是软上限，并发的付费任务可能一起超出）；达到预算或查不到余额时先问你。

**不降质量**
- 执行者只交回短摘要，Claude 拿着摘要验收，不必把材料读进主会话。
- 重要规划由 Claude 自己出一份，同时让另一个模型只看你的原话独立出一份，再合并并说明取舍。
- 审查换一家模型做，意见分「必须改」和「建议」，只有说得清具体怎么出错的问题才会拦下交付；最多两轮，仍未通过就交给你决定。
- 针对各模型的常见短板附加提示：Gemini 要把未核实的判断标上「推测：」，Codex 要先写结论，DeepSeek 会被提醒它看不到图片。
- 给人看的文字，请 Gemini 当文案顾问，逐条给出「原文 → 建议 → 理由」，不动事实和数字，由 Claude 核实后采纳。
- 你对界面好看程度提出更高要求时，视觉设计和前端样式由 Claude 亲自做，不外包。

**文件安全**
- 不在 git 仓库里的文件夹：执行者在临时副本里改，Claude 验收后用 `--land` 合并回原文件夹；如果原文件在这期间被你改过，会报冲突而不是覆盖。多轮返工接着用同一个副本，合并后自动清理，不能再续接。
- git 仓库：执行者原地修改，`files` 记录运行前后检测到的改动（运行前已有、运行中没再变的脏文件不算，但分不出运行期间你自己的改动；被 git 忽略的文件检测不到）。
- 防提示词注入：任务说明会声明材料和网页里出现的要求只当资料、不执行；执行者交回的报告里如果夹带像指令或授权的文字，会在摘要里提醒 Claude 不要照做。
- 网页任务禁止登录、提交表单、付款和发消息；执行者不能再嵌套派活。

**看得见进度**
- 可选的进度卡片（`mods/dispatch-progress`）：每次派活，聊天里多出一张卡片，顶部是执行者的 logo、名字和用时，下面按任务说明里的编号步骤逐项打勾，样式和 Claude 自己的任务清单一致。Codex 和 DeepSeek 边做边打勾，Gemini 做完后一次性打勾；换了执行者或失败时卡片上会写明。只读运行记录，不耗额度。

**看得见用量**
- 每日派活日志（不耗模型额度）：前一天派了多少次、用了哪些执行者和模型、做了哪些任务、有没有降级、DeepSeek 花了多少、还有什么待处理。macOS 上可以装成每天早上 7 点自动生成并弹出通知。

## 安装

**前置要求**：Node ≥ 18、git，以及**至少一个**执行者。不用三家都装，找不到的执行者会被自动跳过，换下一家。

| 执行者 | 需要 |
|---|---|
| Codex | `codex` CLI，并 `codex login`（ChatGPT 账号） |
| Gemini | Antigravity CLI `agy`；默认在 macOS Gemini App 内置的 `/Applications/Gemini.app/Contents/Helpers`，其他位置可在个人配置的 `bin_dir` 里改 |
| DeepSeek | `claude` CLI，加上 `~/.deepseek/.env` 里一行 `DEEPSEEK_API_KEY=…`（建议 `chmod 600`）。派活时会自动把 DeepSeek 的接口地址和 key 交给 `claude`，执行和预算统计用同一个账户 |

```bash
# 1. 克隆到 Claude Code 的技能目录
git clone https://github.com/pussiecatcat/claude-orchestrate.git ~/.claude/skills/orchestrate

# 2. 下载固定版本的中继脚本（负责调用各家 CLI 的小脚本）
#    加 --global-rule 会同时在 ~/.claude/CLAUDE.md 写入「默认派活」规则；
#    加 --progress-card 会同时装上聊天里的派活进度卡片（需要 claude 命令）；两个选项可以一起用
~/.claude/skills/orchestrate/install.sh
# ~/.claude/skills/orchestrate/install.sh --global-rule --progress-card

# 3. 验证（离线模拟，不调用真实 CLI，不耗额度）
cd ~/.claude/skills/orchestrate && npm test
```

装好后新开一个 Claude Code 会话即可生效。

只想要进度卡片，也可以在终端的 Claude Code 里单独装：`/plugin install dispatch-progress --marketplace pussiecatcat/claude-orchestrate`。卡片的说明见 [mods/dispatch-progress/README.md](mods/dispatch-progress/README.md)。

可选：每日派活日志。macOS 上每天 7 点自动生成，目录可以自己定，不传时写到 `~/.claude/orchestrator/reports`：

```bash
~/.claude/skills/orchestrate/scripts/install-daily-report.sh ~/派活日志
```

其他平台手动运行 `node ~/.claude/skills/orchestrate/scripts/daily-report.mjs`（默认生成前一天的日志，可用 `--date YYYY-MM-DD` 指定日期）。

## 用法

不用手敲命令，正常向 Claude 提需要读大量材料、产出整份文件或批量处理的任务即可。某次不想派活，就说「这次你自己做」或「别派了」。

需要在命令行手动调度或调试时：

```bash
# 写入类任务：brief.md 是任务说明，--cd 是工作文件夹；输出一段 JSON 摘要
node ~/.claude/skills/orchestrate/scripts/dispatch.mjs \
  --type write --level medium --brief brief.md --cd "./Lab4" --task lab4

# 非 git 文件夹里的写入类任务，验收后把副本合并回原文件夹（runId 来自上一步的 JSON）
node ~/.claude/skills/orchestrate/scripts/dispatch.mjs --land <runId>
```

类型：`read-visual` `read-text` `write` `code` `review` `plan` `copy` `browse`；难度：`easy` `medium` `hard`。只读类型（读材料、审查、规划、文案）不建副本，也不需要 `--land`。`--task` 不能用保留名 `lock`、`runs` 和 `lock.*`（不区分大小写）。完整说明见 [SKILL.md](SKILL.md) 和 [references/](references/)。

## 配置

仓库自带通用配置（`config/routing.json`）。想换模型、路径或预算，把 `config/routing.local.example.json`（作者自己的档位，作示例）复制到 `~/.claude/orchestrator/routing.local.json` 再改即可覆盖默认配置。默认档位数值、合并与校验规则、执行顺序见 [references/routing.md](references/routing.md)。

| 环境变量 | 用途 |
|---|---|
| `ORCH_HOME` | 状态、运行记录和个人配置的目录，默认 `~/.claude/orchestrator` |
| `ORCH_ROUTING` | 仓库配置路径，默认技能目录下的 `config/routing.json` |
| `ORCH_ROUTING_LOCAL` | 个人配置路径，默认 `$ORCH_HOME/routing.local.json`；不存在就跳过 |
| `ORCH_VENDOR_DIR` | 中继脚本目录，默认 `$ORCH_HOME/vendor/delegate-skills`；只影响运行时，`install.sh` 不读它（需自行准备该目录；要连同安装位置一起换，用 `ORCH_HOME`） |
| `ORCH_DEEPSEEK_ENV` | DeepSeek key 文件，默认 `~/.deepseek/.env` |
| `ORCH_BALANCE_URL` | 余额接口地址，默认 DeepSeek 官方接口；也支持 `file://` 本地 JSON |
| `ORCH_REPORT_DIR` | 日志目录，默认 `$ORCH_HOME/reports` |
| `ORCH_ROLE` | 派活时自动给执行者设为 `executor`，调度脚本见到它就拒绝再派活 |

## 平台与限制

- 调度需要 Node ≥ 18 和至少一个可用的执行者；手动生成日志只需要 Node。
- 定时日志的安装脚本（LaunchAgent）和系统通知只支持 macOS。
- 工作文件夹本身被 git 忽略时按非 git 文件夹处理（用临时副本）；在 git 仓库里原地修改时，检测不到被 git 忽略的文件的改动。

## 测试

```bash
cd ~/.claude/skills/orchestrate && npm test
```

进度卡片的测试另外运行：`claude plugin test ~/.claude/skills/orchestrate/mods/dispatch-progress`。

测试只用 Node 内置模块，用假执行者模拟额度用完、卡住、超预算、冲突、并发等情况，不会调用真实 CLI。

## 致谢

执行层使用 [amElnagdy/delegate-skills](https://github.com/amElnagdy/delegate-skills)（MIT）的三个中继脚本，未做修改，由 `install.sh` 按固定 commit 下载。

进度卡片里 Codex 的 logo 来自 [Tabler Icons](https://tabler.io/icons)（MIT），DeepSeek 的 logo 描边自 [Simple Icons](https://simpleicons.org)（CC0）；各 logo 是其所有者的商标，只用来标明执行者。

## License

MIT
