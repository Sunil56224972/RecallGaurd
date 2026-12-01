---
name: recallguard
description: >-
  Prevents cross-session AI regressions, stripped invariants, and architectural drift using
  file-scoped memory briefings and unified git diff verification. Use this skill before editing
  files in repositories using RecallGuard, before completing code changes to verify diffs, after
  fixing non-obvious bugs or race conditions to record regression tripwires, or when mining git
  history for past bugfixes.
---

# RecallGuard Workflow

RecallGuard stores structured file-scoped invariants in `.recallguard/memories.jsonl` instead of bloating static `AGENTS.md` files, and checks unified `git diff` hunks for re-introduced bug patterns (`antiPattern`) or deleted required lines (`sacredAnchor`).

All commands below invoke the portable wrapper [rg-helper.mjs](./scripts/rg-helper.mjs), which resolves the RecallGuard CLI automatically from either workspace or global installation.

## 1. Pre-Edit Briefing (Before Modifying Existing Files)

Before refactoring or editing unfamiliar files, fetch only the rules matching those file paths:

```powershell
node .agents/skills/recallguard/scripts/rg-helper.mjs brief <path/to/file1> [path/to/file2]
```

Review any `[CRITICAL]` or `[WARN]` entries:
- Never introduce lines matching `Forbidden pattern`.
- Never delete lines containing `Sacred anchor`.

## 2. Post-Edit Diff Check (Mandatory Validation Before Finishing)

After editing files and before reporting completion or committing, run the diff firewall:

```powershell
node .agents/skills/recallguard/scripts/rg-helper.mjs check
```

- Exit code `0`: diff passed cleanly.
- Exit code `1`: one or more critical rules tripped. Read the diagnostic `Why` and `Fix` fields, repair the offending hunk, and re-run `check` until it exits `0`.

## 3. Recording New Lessons (After Fixing Subtle Bugs)

Whenever you resolve a non-obvious bug, race condition, platform quirk, or revert an unsafe optimization, record a scoped rule so future sessions cannot re-introduce it:

```powershell
node .agents/skills/recallguard/scripts/rg-helper.mjs add `
  --title "Short imperative rule summary" `
  --why "Root cause not obvious from reading the code alone" `
  --safe "Concrete safe pattern to use instead" `
  --scope "src/module/**" `
  --anti-pattern "exact_broken_call(" `
  --severity critical
```

For guidance on choosing narrow globs, regexes vs literals, and required anchors without false positives, read [guard-patterns.md](./references/guard-patterns.md).

## 4. Bootstrapping & Maintenance Commands

- Initialize vault in a repo: `node .agents/skills/recallguard/scripts/rg-helper.mjs init`
- Mine past `fix`/`revert` commits from Git: `node .agents/skills/recallguard/scripts/rg-helper.mjs mine --apply`
- Audit stale paths or missing anchors: `node .agents/skills/recallguard/scripts/rg-helper.mjs doctor`
- Launch local workbench UI (`127.0.0.1:4747`): `node .agents/skills/recallguard/scripts/rg-helper.mjs ui`
