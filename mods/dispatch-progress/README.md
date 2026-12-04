# dispatch-progress — 派活进度卡片

orchestrate 的配套 Claude Code mod。Claude 用 `dispatch.mjs --brief …` 派活时，聊天里会多出一张实时进度卡片：

- 顶部：执行者的 logo、名字和已用时间。
- 下面每行一项：任务说明「## 步骤」（或「要改」「重点」「清单」「要做」）下的编号清单，最多显示 30 项；图标和排版与 Claude 自己的任务清单一致：虚线圆是未开始，转圈是正在做，实心勾是已完成，圆圈里三个点是运行停在了这一步。
- Codex 和 DeepSeek 边做边打勾（执行者按编号输出 `[进度] 开始 N / 完成 N`，派活脚本会自动要求它们这样做）；Gemini 运行时不汇报过程，做完后一次性打勾。**运行成功后会把所有步骤统一补成已完成，勾选不能代替验收。**
- 识别方式：卡片会跟着命令里自己设的变量（如 `O=...; ... --brief "$O/brief.md"`）和命令里先 `cd` 再写相对路径的写法找说明文件；读不到说明文件时会用 `--task` 认运行记录（并从运行记录补读步骤），所以派活时建议总写 `--task`。
- 异常显示：换了执行者、运行失败时卡片上会写明；认不出这次派活时写「没认出这次派活，派活本身可能还在跑」，不按失败显示；派活脚本没写下结果就停了（如被强行终止）时写「结果不明」。

桌面版和手机版里，卡片在对话里单独占一行，和 Claude 的任务卡片同宽；终端里画成文字版，挂在派活命令下面。卡片的数据全部来自派活脚本写的运行记录 `~/.claude/orchestrator/runs/`（可用 `ORCH_HOME` 改），不调用任何模型，不耗额度。

## 安装

随 orchestrate 一起装：

```bash
~/.claude/skills/orchestrate/install.sh --progress-card
```

或者在终端的 Claude Code 里单独装：

```
/plugin install dispatch-progress --marketplace pussiecatcat/claude-orchestrate
```

装好后新开会话生效。改了这个文件夹里的代码，在会话里输入 `/reload-plugins` 即可。

## 测试

```bash
claude plugin test ~/.claude/skills/orchestrate/mods/dispatch-progress
```

## 致谢

- Codex 的 logo 来自 [Tabler Icons](https://tabler.io/icons)（MIT），DeepSeek 的 logo 描边自 [Simple Icons](https://simpleicons.org)（CC0）。各 logo 是其所有者的商标，这里只用来标明执行者是谁。
