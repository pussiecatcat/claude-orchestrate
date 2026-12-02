# Vendored code

`~/.claude/orchestrator/vendor/delegate-skills/` holds an unmodified copy of three skills from
https://github.com/amElnagdy/delegate-skills (MIT License, copy of LICENSE alongside):

- `skills/codex-delegate/`
- `skills/agy-delegate/`
- `skills/claude-delegate/`

Pinned commit: `48b53d3` (2026-11-14).

Do not edit these files. `scripts/dispatch.mjs` only calls each `scripts/relay.mjs`.

Install / upgrade: `install.sh` clones the repo at the commit above and copies the three skill
directories. To upgrade, change `COMMIT` in `install.sh` (and the commit above), rerun it, then run
`npm test` here and the real smoke runs in `references/review.md`.
