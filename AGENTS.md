# Repository Guard Protocol

This workspace uses **RecallGuard** (`.recallguard/memories.jsonl`) to prevent cross-session regressions without bloating static instructions.

1. **Before editing existing files**, load scoped context:
   `node bin/recallguard.mjs brief <file1> [file2...]`
2. **Before finishing any code change**, verify the working tree diff:
   `node bin/recallguard.mjs check` (must exit `0`).
3. **After fixing a non-obvious bug, race condition, or platform edge case**, record a scoped rule via the `recallguard` skill so future sessions cannot re-introduce it.
