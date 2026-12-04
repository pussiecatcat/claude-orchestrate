# 分段推进与交接

多阶段任务（例如「读材料 → 写报告 → 做图 → 排版」）在 `<工作目录>/.orch/<任务>/` 下维护 `task.json` 和 `handoff.md` 两个文件，每个阶段结束时更新。

## task.json

```json
{
  "task": "lab4-report",
  "phases": [
    { "name": "读材料", "status": "done" },
    { "name": "写报告", "status": "in_progress" },
    { "name": "排版", "status": "pending" }
  ],
  "current": "写报告",
  "runs": [
    { "runId": "20261202-101500-ab12", "executor": "gemini", "type": "read-visual", "level": "medium", "status": "completed" }
  ]
}
```

## handoff.md（不超过约 1 页）

```
# <任务名> 交接
## 目标
## 已定的决定
## 已完成（附文件路径）
## 下一步
## 关键文件
```

## 规则

- 阶段结束时，如果下一阶段不依赖当前对话里的细节，建议用户开新会话接着做。
- 新会话开始时，如果工作目录里有 `.orch/<任务>/handoff.md`，先读它，不要重读原始材料。
- 交接里只写结论和路径，不贴大段原文。
- 非 git 目录派写入任务且传了 `--task` 时，调度脚本会自动把 `<工作目录>/.orch/<任务>/` 下的材料摘要和交接文件带进副本（排除 `runs/`、`lock/`），但 diff 和 land 仍忽略 `.orch`。
