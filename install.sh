#!/bin/sh
# Install runtime pieces for the orchestrate skill:
#   - vendored delegate-skills relays (codex / agy / claude) at a pinned commit
#   - state and run-record folders
#   - optionally (--global-rule) the default-delegation block in ~/.claude/CLAUDE.md
# Usage: ./install.sh [--global-rule]
set -eu

SKILL_DIR=$(cd "$(dirname "$0")" && pwd)
ORCH_HOME=${ORCH_HOME:-"$HOME/.claude/orchestrator"}
REPO=https://github.com/amElnagdy/delegate-skills.git
COMMIT=48b53d3

command -v node >/dev/null 2>&1 || { echo "需要 Node 18 或更高版本 (node not found)" >&2; exit 1; }
command -v git >/dev/null 2>&1 || { echo "需要 git (git not found)" >&2; exit 1; }

mkdir -p "$ORCH_HOME/state" "$ORCH_HOME/runs"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git clone -q "$REPO" "$tmp/ds"
git -C "$tmp/ds" checkout -q "$COMMIT"

dest="$ORCH_HOME/vendor/delegate-skills"
rm -rf "$dest"
mkdir -p "$dest/skills"
for k in codex agy claude; do
  cp -R "$tmp/ds/skills/$k-delegate" "$dest/skills/"
done
cp "$tmp/ds/LICENSE" "$dest/"
echo "relays installed: $dest (delegate-skills @ $COMMIT)"

if [ "${1:-}" = "--global-rule" ]; then
  node "$SKILL_DIR/scripts/install-global-rule.mjs"
fi

cat <<EOF

Next:
  - Install and log in to the executors you want: codex (ChatGPT), agy (Antigravity / Gemini app), claude (pointed at DeepSeek).
  - DeepSeek budget tracking reads DEEPSEEK_API_KEY from ~/.deepseek/.env (chmod 600).
  - Check paths and budget in $SKILL_DIR/config/routing.json.
  - Run the tests: (cd "$SKILL_DIR" && npm test)
EOF
