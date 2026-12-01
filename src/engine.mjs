import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  loadMemories,
  saveMemories,
  logEvent,
  matchesScope,
  normalizeRelPath,
  estimateTokens,
} from './store.mjs';

/**
 * Safely compiles a matcher for antiPattern (supports regex or literal fallback).
 */
export function compileMatcher(pattern, isRegex = false) {
  if (!pattern || !String(pattern).trim()) return null;
  const raw = String(pattern);
  if (isRegex) {
    try {
      const regMatch = raw.match(/^\/(.+)\/([gimsuy]*)$/);
      const regex = regMatch ? new RegExp(regMatch[1], regMatch[2]) : new RegExp(raw, 'i');
      return {
        validRegex: true,
        test: (line) => {
          regex.lastIndex = 0;
          return regex.test(line);
        },
      };
    } catch (err) {
      return {
        validRegex: false,
        error: err.message,
        test: (line) => line.includes(raw),
      };
    }
  }
  return {
    validRegex: true,
    test: (line) => line.includes(raw),
  };
}

/**
 * Parses standard unified git diff text into per-file structured hunks.
 */
export function parseUnifiedDiff(diffText) {
  if (!diffText || !diffText.trim()) return [];
  const files = [];
  let currentFile = null;
  let newLineNum = 0;
  let oldLineNum = 0;

  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      currentFile = {
        file: normalizeRelPath(m ? m[2] : line.slice(11)),
        addedLines: [],
        removedLines: [],
      };
      files.push(currentFile);
      continue;
    }

    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim();
      if (target !== '/dev/null') {
        const cleaned = normalizeRelPath(target.replace(/^b\//, ''));
        if (!currentFile) {
          currentFile = { file: cleaned, addedLines: [], removedLines: [] };
          files.push(currentFile);
        } else {
          currentFile.file = cleaned;
        }
      }
      continue;
    }

    if (line.startsWith('--- ')) continue;

    if (line.startsWith('@@ ')) {
      const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunk) {
        oldLineNum = parseInt(hunk[1], 10);
        newLineNum = parseInt(hunk[2], 10);
      }
      continue;
    }

    if (!currentFile) continue;

    if (line.startsWith('+')) {
      currentFile.addedLines.push({
        lineNumber: newLineNum,
        content: line.slice(1),
      });
      newLineNum += 1;
    } else if (line.startsWith('-')) {
      currentFile.removedLines.push({
        lineNumber: oldLineNum,
        content: line.slice(1),
      });
      oldLineNum += 1;
    } else if (line.startsWith(' ')) {
      oldLineNum += 1;
      newLineNum += 1;
    }
  }

  return files;
}

/**
 * Collects live workspace diff (unstaged + staged + untracked text files).
 */
export function getWorkspaceDiffEntries(rootDir = process.cwd(), options = {}) {
  let diffText = '';
  let hasGit = false;

  try {
    execSync('git rev-parse --is-inside-work-tree', { cwd: rootDir, stdio: 'pipe' });
    hasGit = true;
  } catch {
    hasGit = false;
  }

  if (!hasGit) {
    return { hasGit: false, entries: [], rawDiff: '' };
  }

  try {
    if (options.stagedOnly) {
      diffText = execSync('git diff --cached --unified=0', {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
      });
    } else {
      try {
        diffText = execSync('git diff HEAD --unified=0', {
          cwd: rootDir,
          encoding: 'utf8',
          maxBuffer: 10 * 1024 * 1024,
        });
      } catch {
        // Repo initialized without initial commit yet: combine cached + unstaged
        const cached = execSync('git diff --cached --unified=0', { cwd: rootDir, encoding: 'utf8' });
        const unstaged = execSync('git diff --unified=0', { cwd: rootDir, encoding: 'utf8' });
        diffText = `${cached}\n${unstaged}`;
      }
    }
  } catch {
    diffText = '';
  }

  const entries = parseUnifiedDiff(diffText);
  const seenFiles = new Set(entries.map((e) => e.file));

  // Include untracked files when not stagedOnly so brand-new AI-created files are scanned too
  if (!options.stagedOnly) {
    try {
      const statusOut = execSync('git status --porcelain', { cwd: rootDir, encoding: 'utf8' });
      for (const row of statusOut.split(/\r?\n/)) {
        if (!row.startsWith('?? ')) continue;
        const rel = normalizeRelPath(row.slice(3).replace(/^"|"$/g, ''));
        if (
          !rel ||
          rel.startsWith('.recallguard/') ||
          rel.startsWith('node_modules/') ||
          seenFiles.has(rel)
        ) {
          continue;
        }
        const full = path.join(rootDir, rel);
        if (fs.existsSync(full) && fs.statSync(full).isFile() && fs.statSync(full).size < 512_000) {
          const content = fs.readFileSync(full, 'utf8');
          if (!content.includes('\0')) {
            entries.push({
              file: rel,
              untracked: true,
              addedLines: content.split(/\r?\n/).map((line, idx) => ({
                lineNumber: idx + 1,
                content: line,
              })),
              removedLines: [],
            });
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return { hasGit: true, entries, rawDiff: diffText };
}

/**
 * Evaluates structured diff entries against active guards.
 */
export function evaluateDiffEntries(entries, guards, options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const activeGuards = guards.filter((g) => g.status !== 'archived');
  const violations = [];
  const contextualReminders = [];
  const triggeredGuardIds = new Set();

  for (const entry of entries) {
    const matchingGuards = activeGuards.filter((g) => matchesScope(entry.file, g.scope));

    for (const guard of matchingGuards) {
      let violatedThisFile = false;

      // 1. Check Anti-Pattern Re-introduction in added lines
      if (guard.antiPattern) {
        const matcher = compileMatcher(guard.antiPattern, guard.antiPatternIsRegex);
        if (matcher) {
          for (const added of entry.addedLines) {
            if (matcher.test(added.content)) {
              violations.push({
                kind: 'anti-pattern-reintroduced',
                severity: guard.severity || 'critical',
                guardId: guard.id,
                title: guard.title,
                file: entry.file,
                lineNumber: added.lineNumber,
                snippet: added.content.trim(),
                why: guard.why,
                safeApproach: guard.safeApproach,
                pattern: guard.antiPattern,
              });
              triggeredGuardIds.add(guard.id);
              violatedThisFile = true;
              break; // One clear hit per guard per file avoids spam
            }
          }
        }
      }

      // 2. Check Sacred Anchor Deletion in removed lines
      if (guard.sacredAnchor) {
        const anchor = guard.sacredAnchor;
        const removedHit = entry.removedLines.find((r) => r.content.includes(anchor));
        if (removedHit) {
          // Verify it wasn't simply re-indented/moved in addedLines or still present on disk
          const reAddedInDiff = entry.addedLines.some((a) => a.content.includes(anchor));
          let stillInDiskFile = false;
          if (!options.ignoreDisk && rootDir) {
            const diskPath = path.join(rootDir, entry.file);
            if (fs.existsSync(diskPath) && fs.statSync(diskPath).isFile()) {
              const currentText = fs.readFileSync(diskPath, 'utf8');
              stillInDiskFile = currentText.includes(anchor);
            }
          }

          if (!reAddedInDiff && !stillInDiskFile) {
            violations.push({
              kind: 'sacred-anchor-deleted',
              severity: guard.severity || 'critical',
              guardId: guard.id,
              title: guard.title,
              file: entry.file,
              lineNumber: removedHit.lineNumber,
              snippet: removedHit.content.trim(),
              why: guard.why,
              safeApproach: guard.safeApproach || `Keep sacred anchor: ${anchor}`,
              pattern: anchor,
            });
            triggeredGuardIds.add(guard.id);
            violatedThisFile = true;
          }
        }
      }

      // 3. Surface non-regex architectural "why" reminders on touched files
      if (!violatedThisFile) {
        contextualReminders.push({
          guardId: guard.id,
          type: guard.type,
          severity: guard.severity,
          title: guard.title,
          file: entry.file,
          why: guard.why,
          safeApproach: guard.safeApproach,
        });
      }
    }
  }

  const criticalCount = violations.filter((v) => v.severity === 'critical').length;
  const warningCount = violations.filter((v) => v.severity !== 'critical').length;

  return {
    passed: criticalCount === 0,
    criticalCount,
    warningCount,
    scannedFiles: entries.map((e) => e.file),
    violations,
    contextualReminders,
    triggeredGuardIds: [...triggeredGuardIds],
  };
}

/**
 * Runs a live check on the git workspace (and records telemetry if recordEvents=true).
 */
export function checkWorkspace(rootDir = process.cwd(), options = {}) {
  const memories = loadMemories(rootDir);
  const { hasGit, entries } = getWorkspaceDiffEntries(rootDir, options);
  const report = evaluateDiffEntries(entries, memories, { rootDir });

  if (options.recordEvents !== false && (entries.length > 0 || report.violations.length > 0)) {
    logEvent(
      {
        type: report.passed ? 'check_passed' : 'regression_blocked',
        scannedFilesCount: entries.length,
        violationsCount: report.violations.length,
        criticalCount: report.criticalCount,
        violations: report.violations.map((v) => ({
          guardId: v.guardId,
          title: v.title,
          file: v.file,
          kind: v.kind,
        })),
      },
      rootDir
    );
  }

  return { hasGit, ...report };
}

/**
 * Simulates an edit (either raw unified diff OR filePath + before/after code) without touching git.
 */
export function simulateDiffCheck(payload, rootDir = process.cwd()) {
  const memories = loadMemories(rootDir);
  let entries = [];

  if (payload.rawDiff && payload.rawDiff.trim()) {
    entries = parseUnifiedDiff(payload.rawDiff);
  } else {
    const file = normalizeRelPath(payload.filePath || 'src/example.mjs');
    const beforeLines = payload.beforeContent ? String(payload.beforeContent).split(/\r?\n/) : [];
    const afterLines = payload.afterContent ? String(payload.afterContent).split(/\r?\n/) : [];

    const beforeSet = new Set(beforeLines);
    const afterSet = new Set(afterLines);

    const addedLines = [];
    afterLines.forEach((line, idx) => {
      if (!beforeSet.has(line)) {
        addedLines.push({ lineNumber: idx + 1, content: line });
      }
    });

    const removedLines = [];
    beforeLines.forEach((line, idx) => {
      if (!afterSet.has(line)) {
        removedLines.push({ lineNumber: idx + 1, content: line });
      }
    });

    entries = [{ file, addedLines, removedLines }];
  }

  const result = evaluateDiffEntries(entries, memories, { rootDir, ignoreDisk: true });
  if (payload.recordHit && result.triggeredGuardIds.length > 0) {
    logEvent(
      {
        type: 'simulation_blocked',
        scannedFilesCount: entries.length,
        violationsCount: result.violations.length,
        violations: result.violations.map((v) => ({
          guardId: v.guardId,
          title: v.title,
          file: v.file,
          kind: v.kind,
        })),
      },
      rootDir
    );
  }
  return result;
}

/**
 * Generates an ultra-compact, progressive context briefing for specific target files.
 */
export function generateBriefing(targetFiles = [], rootDir = process.cwd(), options = {}) {
  const memories = loadMemories(rootDir).filter((m) => m.status !== 'archived');
  const normalizedTargets = targetFiles.map(normalizeRelPath).filter(Boolean);

  const matched =
    normalizedTargets.length === 0
      ? memories
      : memories.filter((guard) =>
          normalizedTargets.some((target) => matchesScope(target, guard.scope))
        );

  // Sort critical first, then by hits descending
  matched.sort((a, b) => {
    const rank = { critical: 0, warning: 1, info: 2 };
    const diff = (rank[a.severity] ?? 2) - (rank[b.severity] ?? 2);
    return diff !== 0 ? diff : (b.hits || 0) - (a.hits || 0);
  });

  const fullVaultText = JSON.stringify(memories, null, 2);
  const fullTokens = estimateTokens(fullVaultText);

  const lines = [];
  const targetLabel = normalizedTargets.length ? normalizedTargets.join(', ') : 'workspace';
  lines.push(`## RecallGuard Active Briefing (${matched.length} guard${matched.length === 1 ? '' : 's'} for \`${targetLabel}\`)`);

  if (matched.length === 0) {
    lines.push('No prior regressions or sacred anchors registered for these files. Proceed cleanly.');
  } else {
    for (const g of matched) {
      const badge = g.severity === 'critical' ? '[CRITICAL]' : g.severity === 'warning' ? '[WARN]' : '[INFO]';
      lines.push(`- ${badge} **${g.title}** (\`${g.id}\`, scope: \`${g.scope.join(', ')}\`)`);
      if (g.why) lines.push(`  - Why: ${g.why}`);
      if (g.safeApproach) lines.push(`  - Do instead: ${g.safeApproach}`);
      if (g.antiPattern) lines.push(`  - Forbidden pattern: \`${g.antiPattern}\``);
      if (g.sacredAnchor) lines.push(`  - Sacred anchor (do NOT delete): \`${g.sacredAnchor}\``);
    }
  }

  const markdown = lines.join('\n');
  const briefTokens = estimateTokens(markdown);
  const savedTokens = Math.max(0, fullTokens - briefTokens);
  const savingsPct = fullTokens > 0 ? Math.round((savedTokens / fullTokens) * 100) : 0;

  if (options.recordEvent !== false && normalizedTargets.length > 0) {
    logEvent(
      {
        type: 'context_briefed',
        targets: normalizedTargets,
        matchedCount: matched.length,
        briefTokens,
        savedTokens,
      },
      rootDir
    );
  }

  return {
    targets: normalizedTargets,
    matchedCount: matched.length,
    totalActiveCount: memories.length,
    briefTokens,
    fullTokens,
    savedTokens,
    savingsPct,
    guards: matched,
    markdown,
  };
}

function listWorkspaceFiles(dir, baseDir = dir, acc = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    if (['.git', 'node_modules', '.recallguard', 'dist', 'build', '.next'].includes(ent.name)) {
      continue;
    }
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      listWorkspaceFiles(full, baseDir, acc);
    } else if (ent.isFile()) {
      acc.push(normalizeRelPath(path.relative(baseDir, full)));
    }
  }
  return acc;
}

/**
 * Audits memory vault health: detects stale file paths, missing sacred anchors, invalid regexes, and context efficiency.
 */
export function runDoctor(rootDir = process.cwd()) {
  const memories = loadMemories(rootDir);
  const active = memories.filter((m) => m.status !== 'archived');
  const workspaceFiles = fs.existsSync(rootDir) ? listWorkspaceFiles(rootDir) : [];
  const issues = [];

  for (const g of active) {
    // 1. Validate regex if antiPatternIsRegex
    if (g.antiPattern && g.antiPatternIsRegex) {
      const m = compileMatcher(g.antiPattern, true);
      if (m && !m.validRegex) {
        issues.push({
          severity: 'error',
          kind: 'invalid_regex',
          guardId: g.id,
          title: g.title,
          message: `Invalid regex in antiPattern: ${m.error}`,
        });
      }
    }

    // 2. Check concrete file paths in scope (non-wildcard paths)
    for (const s of g.scope || []) {
      if (!s.includes('*') && !s.includes('?')) {
        const full = path.join(rootDir, s);
        if (!fs.existsSync(full)) {
          issues.push({
            severity: 'warning',
            kind: 'stale_scope',
            guardId: g.id,
            title: g.title,
            message: `Scoped path "${s}" no longer exists on disk (file renamed or deleted).`,
          });
        }
      }
    }

    // 3. Check sacredAnchor existence across scoped workspace files
    if (g.sacredAnchor && workspaceFiles.length > 0) {
      const scopedFiles = workspaceFiles.filter((f) => matchesScope(f, g.scope));
      if (scopedFiles.length > 0) {
        let foundAnchor = false;
        for (const rel of scopedFiles) {
          const full = path.join(rootDir, rel);
          try {
            if (fs.statSync(full).size < 512_000) {
              const txt = fs.readFileSync(full, 'utf8');
              if (txt.includes(g.sacredAnchor)) {
                foundAnchor = true;
                break;
              }
            }
          } catch {
            // ignore
          }
        }
        if (!foundAnchor) {
          issues.push({
            severity: 'warning',
            kind: 'missing_anchor_on_disk',
            guardId: g.id,
            title: g.title,
            message: `Sacred anchor "${g.sacredAnchor}" was not found in any matching workspace file.`,
          });
        }
      }
    }
  }

  const globalGuards = active.filter((g) => g.scope.includes('**') || g.scope.includes('*'));
  if (globalGuards.length > 5) {
    issues.push({
      severity: 'info',
      kind: 'broad_scope_bloat',
      guardId: null,
      title: 'Global Scope Concentration',
      message: `${globalGuards.length} guards use global "**" scope. Narrowing scopes improves token efficiency.`,
    });
  }

  const penalty = issues.reduce(
    (sum, i) => sum + (i.severity === 'error' ? 20 : i.severity === 'warning' ? 10 : 3),
    0
  );
  const healthScore = Math.max(0, 100 - penalty);
  const totalHits = memories.reduce((s, m) => s + (m.hits || 0), 0);
  const totalBriefs = memories.reduce((s, m) => s + (m.briefCount || 0), 0);

  return {
    healthScore,
    totalMemories: memories.length,
    activeMemories: active.length,
    workspaceFilesCount: workspaceFiles.length,
    totalHits,
    totalBriefs,
    issues,
  };
}
