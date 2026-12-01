# recallguard

Local regression firewall and file-scoped memory store for coding agents.

Static `AGENTS.md` and `CLAUDE.md` files degrade as repositories grow: rules go stale when files move, context budgets bloat across unrelated tasks, and nothing verifies `git diff` when a fresh chat re-introduces a bug that was fixed three sessions ago.

`recallguard` solves this with three tight mechanisms:

1. **Scoped pre-edit briefings (`brief`)** — injects only the invariants matching the files being edited, keeping baseline `AGENTS.md` under 600 bytes.
2. **Unified diff verification (`check`)** — parses `git diff` (and untracked files) to block re-introduced broken patterns (`antiPattern` in `+` lines) and stripped invariants (`sacredAnchor` removed from `-` lines without replacement).
3. **Drift diagnostics & git mining (`doctor`, `mine`)** — audits stale file paths and missing anchors on disk, and extracts candidate rules from historical `fix` / `revert` commits.

Zero external npm dependencies. Runs on Node.js >= 18 and Git.

---

## Quick Start

```bash
git clone https://github.com/Sunil56224972/RecallGaurd.git
cd RecallGaurd

# Initialize .recallguard/ (optional --demo loads starter rules)
node bin/recallguard.mjs init --demo

# Fetch scoped rules before editing specific files
node bin/recallguard.mjs brief src/engine.mjs src/store.mjs

# Verify current git working tree diff (exits 1 on critical violations)
node bin/recallguard.mjs check

# Audit vault health, path existence, and required anchors
node bin/recallguard.mjs doctor

# Launch local workbench UI on http://127.0.0.1:4747
node bin/recallguard.mjs ui
```

## Recording a Rule

```powershell
node bin/recallguard.mjs add `
  --title "Do not parallelize stateful webhook batches" `
  --why "Out-of-order execution lets subscription.deleted finish before subscription.created" `
  --safe "Iterate sequentially with for..of and await each event" `
  --scope "src/webhooks/**" `
  --anti-pattern "Promise\.all\(\s*events\.map" `
  --regex `
  --severity critical
```

## Git Pre-Commit & Global Antigravity Skill

```powershell
# Install .git/hooks/pre-commit to run `recallguard check --staged` automatically
node bin/recallguard.mjs install-hook

# Install skill globally to ~/.gemini/config/skills/recallguard for all workspaces
node bin/recallguard.mjs install-global
```

## Workbench Keyboard Shortcuts (`127.0.0.1:4747`)

| Key | Action |
| :--- | :--- |
| `1` – `5` | Switch views (Rules, Diff Workbench, Context Brief, Git Log Miner, Diagnostics) |
| `/` | Focus rule search filter |
| `n` | Open new rule editor |
| `c` | Run live `git diff` check |
| `Esc` | Blur input or close rule inspector |

## Storage Layout

- `.recallguard/memories.jsonl` — newline-delimited JSON rules (merge-friendly in Git)
- `.recallguard/events.jsonl` — local audit log of checks, blocks, and briefings
- `.agents/skills/recallguard/` — portable Antigravity skill (`SKILL.md`, helper script, pattern guide)
- `AGENTS.md` — minimal 3-line agent protocol pointer
