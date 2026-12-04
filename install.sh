#!/bin/sh
# Install runtime pieces for the orchestrate skill:
#   - vendored delegate-skills relays (codex / agy / claude) at a pinned commit
#   - state and run-record folders
#   - optionally (--global-rule) the default-delegation block in ~/.claude/CLAUDE.md
#   - optionally (--progress-card) the dispatch-progress mod: a live progress card in the chat for each dispatch
# Usage: ./install.sh [--global-rule] [--progress-card]
set -eu

GLOBAL_RULE=0
PROGRESS_CARD=0
for arg in "$@"; do
  case "$arg" in
    --global-rule) GLOBAL_RULE=1 ;;
    --progress-card) PROGRESS_CARD=1 ;;
    *) echo "未知参数：$arg（可用 --global-rule、--progress-card）" >&2; exit 2 ;;
  esac
done

SKILL_DIR=$(cd "$(dirname "$0")" && pwd)
ORCH_HOME=${ORCH_HOME:-"$HOME/.claude/orchestrator"}
REPO=https://github.com/amElnagdy/delegate-skills.git
COMMIT=48b53d3

command -v node >/dev/null 2>&1 || { echo "需要 Node 18 或更高版本 (node not found)" >&2; exit 1; }
node -e 'if (Number(process.versions.node.split(".")[0]) < 18) process.exit(1)' || { echo "需要 Node 18 或更高版本" >&2; exit 1; }
command -v git >/dev/null 2>&1 || { echo "需要 git (git not found)" >&2; exit 1; }

mkdir -p "$ORCH_HOME/state" "$ORCH_HOME/runs"

tmp=$(mktemp -d)
staged=''
cleanup() {
  if [ -n "$staged" ]; then
    if [ ! -e "$dest" ] && [ -d "$staged/previous" ]; then mv "$staged/previous" "$dest"; fi
    rm -rf "$staged"
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT
git clone -q "$REPO" "$tmp/ds"
git -C "$tmp/ds" checkout -q "$COMMIT"

dest="$ORCH_HOME/vendor/delegate-skills"
mkdir -p "$ORCH_HOME/vendor"
staged=$(mktemp -d "$ORCH_HOME/vendor/.delegate-skills.XXXXXX")
mkdir -p "$staged/new/skills"
for k in codex agy claude; do
  cp -R "$tmp/ds/skills/$k-delegate" "$staged/new/skills/"
done
cp "$tmp/ds/LICENSE" "$staged/new/"
if [ -e "$dest" ]; then mv "$dest" "$staged/previous"; fi
mv "$staged/new" "$dest"
echo "relays installed: $dest (delegate-skills @ $COMMIT)"

if [ "$GLOBAL_RULE" = 1 ]; then
  node "$SKILL_DIR/scripts/install-global-rule.mjs"
fi

# The card is a Claude Code plugin listed in this folder's own marketplace (.claude-plugin/marketplace.json).
# Installed from the folder, it is read from the folder: a git pull updates it after /reload-plugins.
if [ "$PROGRESS_CARD" = 1 ]; then
  if command -v claude >/dev/null 2>&1; then
    claude plugin marketplace add "$SKILL_DIR" >/dev/null 2>&1 || true
    claude plugin install dispatch-progress@claude-orchestrate --scope user
    echo "progress card installed: dispatch-progress@claude-orchestrate (new sessions show it)"
  else
    echo "没找到 claude 命令，进度卡片没有装。装好 Claude Code 后重新运行 install.sh --progress-card，或在终端会话里输入：/plugin install dispatch-progress --marketplace pussiecatcat/claude-orchestrate" >&2
  fi
fi

cat <<EOF

Next:
  - Install and log in to the executors you want: codex (ChatGPT), agy (Antigravity / Gemini app), claude (DeepSeek key in ~/.deepseek/.env).
  - DeepSeek budget tracking reads DEEPSEEK_API_KEY from ~/.deepseek/.env (chmod 600).
  - Set personal models, paths and budget in $ORCH_HOME/routing.local.json.
  - Run the tests: (cd "$SKILL_DIR" && npm test)
EOF
