# 分工表（与 config/routing.json 一致）

## 依据：Lab4 三家实测（2026-12-01/02）

| | Codex | Gemini | DeepSeek |
|---|---|---|---|
| 读图片化 PDF | ✅ 最细 | ✅ 准确 | ❌ |
| 看截图 | ✅ | ✅ | ❌ |
| 写报告段落 | ✅ 分析最严谨 | ✅ | ✅ |
| 耗时 | 10 分钟 | 4 分钟 | 14 分钟 |
| 额度 | 很重（ChatGPT 订阅，偏紧） | 约 Codex 一半（Google 账号） | 按量付费，每日预算 10 元 |

原则：Codex 质量最好但最吃额度，留给难活；Gemini 承担读材料、出方案和易、中两档；DeepSeek 只在两家额度都用完时接手，且不接需要看图的活。

## 执行顺序（额度用完时按顺序自动降级）

| 类型 | easy / medium | hard |
|---|---|---|
| `read-visual` | gemini → codex | gemini → codex |
| `read-text` | gemini → codex → deepseek | gemini → codex → deepseek |
| `write` | gemini → codex → deepseek | codex → gemini → deepseek |
| `code` | gemini → codex → deepseek | codex → gemini → deepseek |
| `review` | codex → gemini → deepseek（排除作者） | 同左 |
| `plan` | gemini → codex → deepseek | 同左 |
| `copy` | gemini → codex → deepseek | 同左 |
| `browse` | codex → gemini | 同左 |

- `read-visual`、`browse` 和带 `--vision` 的审查永远不会派给 DeepSeek（`vision: false`）。
- `browse` 派给 Codex 时会打开联网（`--network-access`、`--web-search live`）。
- 用户对审美提出更高要求时，视觉设计和前端样式由 Claude 亲自做，不走这张表。
- 交叉审用 `--exclude <作者>`：作者是 Codex → Gemini 审；作者是 Gemini 或 DeepSeek → Codex 审。

## 档位

Gemini 三个模型共用一个额度池，按难度分级（2026-12-02 同一道 Lab4 读图题实测，三者都全对）：

| 模型 | 用时 | 额度消耗 | 用在哪 |
|---|---|---|---|
| Hydrogen High | 91 秒 | 小 | 易 |
| Neon High / XHigh | 181 秒（High） | 中 | 中；难的读材料 |
| Carbon High | 531 秒 | 很大（一次约用掉 5 小时额度的 13%） | 难的出方案、审查、写作、文案 |

| 难度 | Codex | Gemini | DeepSeek |
|---|---|---|---|
| easy | effort low | gemini-4-hydrogen-high | deepseek-flash |
| medium | effort medium | gemini-4-neon-high | deepseek-v4-pro |
| hard | effort high | gemini-4-carbon-high（读材料类用 gemini-4-neon-xhigh） | deepseek-v4-pro |

- 读材料类（`read-visual`、`read-text`）的难活用 Neon XHigh，不用 Carbon：读材料时 Carbon 不更准，却慢 3 倍、贵得多（`routing.json` 的 `model_overrides`）。
- 写作和代码的难活首选 Codex，Carbon 主要在出方案、审查和 Codex 额度用完时出场。
- 账号里没有这些模型时（`agy models` 查看），改回该账号有的型号。

## 只读

`read-visual`、`read-text`、`review`、`plan`、`copy` 一律只读。其余在 git 仓库里原地修改；不在 git 仓库里就在 `.orch/runs/<runId>/work-<执行者>/` 副本里改，验收后用 `--land` 复制回去。
