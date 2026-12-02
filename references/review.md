# 验收与交叉审

| 难度 | 验收方式 |
|---|---|
| easy | 看摘要和 `files` 改动列表；能跑的机械检查就跑（脚本能运行、文件存在、格式正确） |
| medium | 再加 Claude 抽查：读材料类抽查 1–2 处关键原文（评分标准、数据表）；写代码类自己重跑检查命令；写文字类核对关键数值 |
| hard | 再加**强制交叉审**：`--type review --exclude <作者>`，你只读审查意见和被指出的那几段，决定是否返工 |
| DeepSeek 做的 medium / hard | 一律交叉审 |

## 返工

用摘要 JSON 里的 `threadId`：`--session <threadId>`，说明里只写修改要求，不重发整份说明。

## 抽查 PDF 页面

只渲染需要的页，再用 Read 看 PNG：

```bash
swift ~/.claude/skills/orchestrate/scripts/render-pdf-page.swift <pdf> <页码> /tmp/check-p<页码>.png
```

## 副本里的改动

`staging` 不为空时，验收通过才运行 `landCommand` 复制回原文件夹；只复制新增和修改的文件，删除不会自动生效（列在 `deletedNotApplied`）。验收不通过就不要 land，直接重派或返工。

## 升级 vendor 后的冒烟测试

对三家各跑一次最小任务（读一页 PDF、写一段文字、审一段文字），确认 `status: completed`，再在 `~/.claude/skills/orchestrate` 下跑 `npm test`。
