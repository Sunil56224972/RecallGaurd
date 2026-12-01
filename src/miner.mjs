import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { addMemory, loadMemories, logEvent, normalizeRelPath } from './store.mjs';
import { parseUnifiedDiff } from './engine.mjs';

const FIX_KEYWORDS = /\b(fix|fixed|fixes|bug|revert|hotfix|race|workaround|prevent|regression|crash|leak|deadlock|security)\b/i;

/**
 * Scans git commit history for bugfixes, reverts, and workarounds and extracts candidate guards.
 */
export function mineGitHistory(rootDir = process.cwd(), options = {}) {
  const limit = Number(options.limit || 40);
  let hasGit = false;
  try {
    execSync('git rev-parse --is-inside-work-tree', { cwd: rootDir, stdio: 'pipe' });
    hasGit = true;
  } catch {
    return { hasGit: false, candidates: [], importedCount: 0 };
  }

  let logRaw = '';
  try {
    logRaw = execSync(
      `git log -n ${limit} --no-merges --pretty=format:"__RG_COMMIT__%H|%h|%ad|%s" --date=short`,
      { cwd: rootDir, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }
    );
  } catch {
    return { hasGit: true, candidates: [], importedCount: 0 };
  }

  const existing = loadMemories(rootDir);
  const existingCommits = new Set(existing.map((m) => m.sourceCommit).filter(Boolean));
  const candidates = [];

  const blocks = logRaw.split('__RG_COMMIT__').map((s) => s.trim()).filter(Boolean);
  for (const row of blocks) {
    const firstLine = row.split(/\r?\n/)[0];
    const [fullHash, shortHash, date, ...subjectParts] = firstLine.split('|');
    const subject = subjectParts.join('|').trim();
    if (!subject || !FIX_KEYWORDS.test(subject)) continue;

    let body = '';
    let patch = '';
    try {
      body = execSync(`git log -1 --format="%b" ${fullHash}`, {
        cwd: rootDir,
        encoding: 'utf8',
      }).trim();
      patch = execSync(`git show --unified=0 --format="" ${fullHash}`, {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch {
      continue;
    }

    const parsedFiles = parseUnifiedDiff(patch).filter(
      (f) =>
        f.file &&
        !f.file.startsWith('.recallguard/') &&
        !f.file.endsWith('package-lock.json') &&
        !f.file.endsWith('yarn.lock')
    );
    if (parsedFiles.length === 0) continue;

    // Pick a meaningful removed code line as candidate anti-pattern (if concise & non-trivial)
    let suggestedAntiPattern = '';
    let suggestedSafeLine = '';
    for (const pf of parsedFiles) {
      for (const rem of pf.removedLines) {
        const trimmed = rem.content.trim();
        if (
          trimmed.length >= 14 &&
          trimmed.length <= 100 &&
          !trimmed.startsWith('//') &&
          !trimmed.startsWith('#') &&
          !trimmed.startsWith('import ') &&
          !/^[{}()[\];,]+$/.test(trimmed)
        ) {
          suggestedAntiPattern = trimmed;
          break;
        }
      }
      for (const add of pf.addedLines) {
        const trimmed = add.content.trim();
        if (trimmed.length >= 12 && trimmed.length <= 110 && !trimmed.startsWith('//')) {
          suggestedSafeLine = trimmed;
          break;
        }
      }
      if (suggestedAntiPattern) break;
    }

    const scopes = parsedFiles.slice(0, 4).map((f) => normalizeRelPath(f.file));
    const alreadyImported = existingCommits.has(shortHash) || existingCommits.has(fullHash);

    candidates.push({
      commit: shortHash,
      fullCommit: fullHash,
      date,
      alreadyImported,
      title: subject.replace(/^(fix|chore|refactor|perf|security)(\([^)]+\))?:\s*/i, ''),
      rawSubject: subject,
      why: body
        ? body.split(/\r?\n/).slice(0, 3).join(' ').trim()
        : `Mined from commit ${shortHash} (${date}): "${subject}"`,
      safeApproach: suggestedSafeLine
        ? `Follow pattern introduced in ${shortHash}: ${suggestedSafeLine}`
        : `Preserve fix from commit ${shortHash}`,
      scope: scopes,
      antiPattern: suggestedAntiPattern,
      severity: /\b(revert|hotfix|crash|security|race|deadlock|critical)\b/i.test(subject)
        ? 'critical'
        : 'warning',
      type: /\brevert\b/i.test(subject) ? 'bug-regression' : 'gotcha',
    });
  }

  let importedCount = 0;
  if (options.apply) {
    for (const c of candidates) {
      if (c.alreadyImported) continue;
      addMemory(
        {
          type: c.type,
          severity: c.severity,
          title: c.title,
          why: c.why,
          safeApproach: c.safeApproach,
          scope: c.scope,
          antiPattern: c.antiPattern,
          antiPatternIsRegex: false,
          sourceCommit: c.commit,
          tags: ['git-mined'],
        },
        rootDir
      );
      c.alreadyImported = true;
      importedCount += 1;
    }
    if (importedCount > 0) {
      logEvent({ type: 'git_mined', importedCount }, rootDir);
    }
  }

  return { hasGit, candidates, importedCount };
}

/**
 * Installs a lightweight Git pre-commit hook that runs `recallguard check --staged`.
 */
export function installGitHook(rootDir = process.cwd(), cliEntryAbsPath) {
  const gitDir = path.join(rootDir, '.git');
  if (!fs.existsSync(gitDir)) {
    return { ok: false, error: 'No .git repository found in workspace. Run `git init` first.' };
  }
  const hooksDir = path.join(gitDir, 'hooks');
  fs.mkdirSync(hooksDir, { recursive: true });
  const hookPath = path.join(hooksDir, 'pre-commit');
  const normalizedCli = cliEntryAbsPath.replace(/\\/g, '/');

  const script = `#!/bin/sh
# RecallGuard Pre-Commit Regression Firewall
node "${normalizedCli}" check --staged
exit $?
`;

  fs.writeFileSync(hookPath, script, { encoding: 'utf8', mode: 0o755 });
  logEvent({ type: 'git_hook_installed', hookPath: '.git/hooks/pre-commit' }, rootDir);
  return { ok: true, hookPath };
}

/**
 * Seeds battle-tested starter guards (both protecting RecallGuard itself + realistic AI regression traps).
 */
export function seedStarterGuards(rootDir = process.cwd()) {
  const existing = loadMemories(rootDir);
  const existingTitles = new Set(existing.map((m) => m.title));

  const starters = [
    {
      type: 'bug-regression',
      severity: 'critical',
      title: 'Never call raw new RegExp() on user anti-patterns without fallback',
      why: 'AI agents frequently optimize pattern matching by calling new RegExp(pattern) directly, which throws SyntaxError on unescaped brackets/parens and crashes git pre-commit checks.',
      safeApproach: 'Always route pattern matching through compileMatcher(pattern, isRegex) in src/engine.mjs with try/catch fallback to literal .includes().',
      scope: ['src/engine.mjs'],
      antiPattern: 'new RegExp(guard.antiPattern)',
      antiPatternIsRegex: false,
      sacredAnchor: 'export function compileMatcher(',
      tags: ['stability', 'regex', 'dogfood'],
      hits: 2,
      briefCount: 4,
    },
    {
      type: 'sacred-invariant',
      severity: 'critical',
      title: 'Keep Windows backslash-to-POSIX path normalization intact',
      why: 'On Windows, path.relative() emits backslashes (src\\engine.mjs) while git diff and globs emit forward slashes (src/engine.mjs). Removing normalizeRelPath silently breaks all scope matching on Windows.',
      safeApproach: 'Always normalize file paths and scopes via normalizeRelPath() before comparing.',
      scope: ['src/store.mjs'],
      antiPattern: '',
      sacredAnchor: "replace(/\\\\/g, '/')",
      tags: ['windows', 'cross-platform', 'dogfood'],
      hits: 1,
      briefCount: 3,
    },
    {
      type: 'bug-regression',
      severity: 'critical',
      title: 'Never bind local RecallGuard dashboard server to 0.0.0.0 by default',
      why: 'Binding a local developer memory server to 0.0.0.0 exposes repository architectural notes and diff APIs to untrusted LAN peers on public Wi-Fi.',
      safeApproach: 'Bind HTTP server strictly to 127.0.0.1 unless explicitly overridden.',
      scope: ['src/server.mjs'],
      antiPattern: "listen(port, '0.0.0.0')",
      antiPatternIsRegex: false,
      sacredAnchor: '127.0.0.1',
      tags: ['security', 'localhost', 'dogfood'],
      hits: 1,
      briefCount: 2,
    },
    {
      type: 'architecture-why',
      severity: 'warning',
      title: 'Use atomic temp-file rename when saving memories.jsonl',
      why: 'Direct fs.writeFileSync(memoriesPath) during concurrent CLI + Web UI writes can truncate memories.jsonl mid-write and lose guards.',
      safeApproach: 'Write to `${memoriesPath}.tmp` first and atomically fs.renameSync() to memoriesPath.',
      scope: ['src/store.mjs'],
      antiPattern: 'fs.writeFileSync(memoriesPath, serialized',
      antiPatternIsRegex: false,
      sacredAnchor: 'fs.renameSync(tmpPath, memoriesPath)',
      tags: ['storage', 'atomicity'],
      hits: 0,
      briefCount: 2,
    },
    {
      type: 'bug-regression',
      severity: 'critical',
      title: 'Do not parallelize sequential payment/state webhook handlers with Promise.all',
      why: 'In Chat #3, an AI refactored sequential webhook processing into Promise.all(), causing subscription.deleted to race ahead of customer.subscription.created and corrupt billing state.',
      safeApproach: 'Process stateful webhook events sequentially with `for (const event of events) { await processWebhook(event); }`.',
      scope: ['src/webhooks/**', 'api/webhooks/**', 'webhooks/**'],
      antiPattern: 'Promise\\.all\\(\\s*events\\.map',
      antiPatternIsRegex: true,
      sacredAnchor: '',
      tags: ['concurrency', 'webhooks', 'classic-ai-trap'],
      hits: 3,
      briefCount: 5,
    },
  ];

  let added = 0;
  for (const item of starters.reverse()) {
    if (!existingTitles.has(item.title)) {
      addMemory(item, rootDir);
      added += 1;
    }
  }
  return { added, total: loadMemories(rootDir).length };
}

/**
 * Copies the portable RecallGuard Antigravity skill to ~/.gemini/config/skills/recallguard
 * so every workspace on the machine automatically gains the skill.
 */
export function installGlobalSkill(projectRoot) {
  const srcSkillDir = path.join(projectRoot, '.agents', 'skills', 'recallguard');
  if (!fs.existsSync(srcSkillDir)) {
    return { ok: false, error: `Source skill directory not found at ${srcSkillDir}` };
  }
  const destDir = path.join(os.homedir(), '.gemini', 'config', 'skills', 'recallguard');
  fs.mkdirSync(destDir, { recursive: true });
  fs.cpSync(srcSkillDir, destDir, { recursive: true, force: true });

  // Write a pointer file so the global skill knows where the RecallGuard CLI lives
  const pointerPath = path.join(destDir, 'scripts', 'cli-location.json');
  fs.mkdirSync(path.dirname(pointerPath), { recursive: true });
  fs.writeFileSync(
    pointerPath,
    JSON.stringify(
      {
        cliPath: path.join(projectRoot, 'bin', 'recallguard.mjs'),
        installedAt: new Date().toISOString(),
      },
      null,
      2
    ),
    'utf8'
  );

  return { ok: true, destDir };
}
