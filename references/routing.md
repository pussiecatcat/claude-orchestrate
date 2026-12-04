# 分工表（执行顺序与 config/routing.json 一致）

## 依据：Lab4 三家实测（2026-12-01/02）

| | Codex | Gemini | DeepSeek |
|---|---|---|---|
| 读图片化 PDF | ✅ 最细 | ✅ 准确 | ❌ |
| 看截图 | ✅ | ✅ | ❌ |
| 写报告段落 | ✅ 分析最严谨 | ✅ | ✅ |
| 耗时 | 10 分钟 | 4 分钟 | 14 分钟 |
| 额度 | 很重（ChatGPT 订阅，偏紧） | 约 Codex 一半（Google 账号） | 按量付费，每日预算 10 元（按本机今天第一次查余额以来估算，属软上限） |

原则：Codex 质量最好但最吃额度，留给难活；Gemini 承担读材料、出方案和易、中两档；前面的执行者额度用完或不可用（CLI 没装、缺 key）时，按顺序换下一家，DeepSeek 排在最后且不接需要看图的活。

## 执行顺序（额度用完或不可用时按顺序自动降级）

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
- 链上没有执行者能跑，且至少一家在额度冷却中时返回 `all_exhausted`（其他家不可用的原因看 `trail`）；没有任何一家处于额度冷却时返回 `no_executor`。

## 仓库默认档位与个人配置

仓库默认档位面向通用安装：Codex 不指定 model，effort 按 easy / medium / hard 为 medium / high / xhigh；Gemini 不指定 model，使用 agy 默认值；DeepSeek 为 deepseek-flash / deepseek-v4-pro / deepseek-v4-pro。默认不设置 model_overrides。

加载默认配置后，读取可选的 `$ORCH_HOME/routing.local.json`，或 `ORCH_ROUTING_LOCAL` 指定的路径；对象递归合并，数组整体替换，合并后统一校验（缺失的个人文件会跳过，内容错误会以用法错误、退出码 2 退出）。`config/routing.local.example.json` 是下方作者档位的示例，不会自动启用。按类型的 `model_overrides` 与对应 level 浅合并，仅覆盖指定字段。

配置校验要求：`summary_max_chars` 必须是正整数，`default_retry_minutes`、`staging_max_mb`、`deepseek_daily_budget_cny` 必须是正数，`quota_patterns.*.reset` 若非空必须有一个捕获组（用于框住恢复时间）。

## 作者档位示例

Gemini 三个模型共用一个额度池，按难度分级（2026-12-02 同一道 Lab4 读图题实测，三者都全对）：

| 模型 | 用时 | 额度消耗 | 用在哪 |
|---|---|---|---|
| Hydrogen High | 91 秒 | 小 | 目前不用（备用） |
| Neon High / XHigh | 181 秒（High） | 中 | 易用 High，中用 XHigh；难的读材料也用 XHigh |
| Carbon High | 531 秒 | 很大（一次约用掉 5 小时额度的 13%） | 只用在难：出方案、审查、写作、文案 |

作者档位示例（2026-12-03 的个人配置）：

| 难度 | Codex | Gemini | DeepSeek |
|---|---|---|---|
| easy | gpt-6.1-sol · high | gemini-4-neon-high | deepseek-flash |
| medium | gpt-6.1-sol · xhigh | gemini-4-neon-xhigh | deepseek-flash |
| hard | gpt-6.1-sol · ultra | gemini-4-carbon-high（读材料类用 gemini-4-neon-xhigh） | deepseek-flash |

Codex 可选档位：low < medium < high < xhigh < max < ultra；可选模型还有 gpt-6-astra、gpt-6.2-astra、gpt-6.2-sol 等（`~/.codex/models_cache.json`）。

- 读材料类（`read-visual`、`read-text`）的难活用 Neon XHigh，不用 Carbon：读材料时 Carbon 不更准，却慢 3 倍、贵得多（示例覆盖文件的 `model_overrides`）。
- 写作和代码的难活首选 Codex，Carbon 主要在出方案、审查和 Codex 额度用完或不可用时出场。
- 账号里没有这些模型时（`agy models` 查看），改回该账号有的型号。

## 只读

`read-visual`、`read-text`、`review`、`plan`、`copy` 一律只读。其余在 git 仓库里原地修改；不在 git 仓库里就在 `.orch/runs/<runId>/work-<执行者>/` 副本里改，验收后用 `--land` 复制回去。
