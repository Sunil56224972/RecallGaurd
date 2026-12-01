# Authoring High-Signal RecallGuard Rules

A good regression rule catches real recurrences with zero false positives and minimal token overhead.

## 1. Scope Narrowly First

Avoid `--scope "**"` unless an invariant truly applies to every file in the repository.
- Good: `src/webhooks/**`, `src/store.mjs`, `packages/auth/*.ts`
- Broad: `**` (increases every pre-edit briefing payload)

## 2. Literal `antiPattern` vs `--regex`

Default to literal substring matching (`--anti-pattern "listen(port, '0.0.0.0')"`).
Use `--regex` only when whitespace or variable identifiers vary across edits:

```text
--anti-pattern "Promise\.all\(\s*\w+\.map" --regex
```

RecallGuard tests `antiPattern` strictly against **added (`+`) lines** in `git diff` (plus untracked new files), so historical comments or untouched legacy lines will not trip checks.

## 3. When to Use `--sacred-anchor`

Use `--sacred-anchor` when an agent might accidentally delete or "simplify away" a critical line during refactoring (for example, path normalization, auth middleware registration, rate limiting, or lock acquisition).

RecallGuard only flags a deletion if:
1. A removed (`-`) diff hunk contained the anchor string, AND
2. Neither the added (`+`) diff lines nor the current file on disk still contain the anchor string.

Re-indenting or moving the function within the same file passes cleanly.

## 4. Writing the `why` Field

Do not restate *what* the code does—the LLM can already read the code. State *what failed* when it was written differently:
- Weak: "Use sequential loop for webhooks."
- Strong: "Stripe `customer.subscription.deleted` can arrive in the same batch as `created`; `Promise.all` runs them out of order and leaves canceled accounts active."
