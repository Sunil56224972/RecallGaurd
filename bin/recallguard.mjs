#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureVault, addMemory, loadMemories } from '../src/store.mjs';
import { checkWorkspace, generateBriefing, runDoctor, simulateDiffCheck } from '../src/engine.mjs';
import {
  mineGitHistory,
  installGitHook,
  seedStarterGuards,
  installGlobalSkill,
} from '../src/miner.mjs';
import { startDashboardServer } from '../src/server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
};

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function printHelp() {
  console.log(`
${C.bold}${C.cyan}RecallGuard v1.0.0${C.reset} — Anti-Amnesia & Diff-Aware Regression Firewall for AI Agents

${C.bold}USAGE:${C.reset}
  node bin/recallguard.mjs <command> [options]

${C.bold}COMMANDS:${C.reset}
  ${C.cyan}init${C.reset} [--demo]                 Initialize .recallguard vault (optionally seed starter guards)
  ${C.cyan}brief${C.reset} <file1> [file2...]      Output ultra-compact progressive context briefing before AI edits
  ${C.cyan}check${C.reset} [--staged] [--json]     Scan git diff for re-introduced bug patterns & deleted sacred anchors
  ${C.cyan}add${C.reset} --title "..." [options]   Record a new regression guard, sacred anchor, or architectural "why"
  ${C.cyan}list${C.reset} [--json]                 List all active memory guards in the workspace
  ${C.cyan}mine${C.reset} [--limit 40] [--apply]   Mine git log for past bugfix/revert commits & extract guards
  ${C.cyan}doctor${C.reset} [--json]               Audit memory health, stale file scopes, and token savings
  ${C.cyan}install-hook${C.reset}                  Install automatic Git pre-commit firewall (.git/hooks/pre-commit)
  ${C.cyan}install-global${C.reset}                Install RecallGuard skill globally (~/.gemini/config/skills/)
  ${C.cyan}ui${C.reset} [--port 4747]              Launch interactive RecallGuard Visual Web Dashboard

${C.bold}ADD OPTIONS:${C.reset}
  --title <text>          Short summary of the lesson or invariant (required)
  --why <text>            Root cause / hidden context an LLM wouldn't guess from code
  --safe <text>           Recommended safe pattern or workaround
  --scope <globs>         Comma-separated globs, e.g. "src/auth/**,src/server.mjs" (default: "**")
  --anti-pattern <str>    Forbidden code snippet or regex that must NOT appear in added lines
  --regex                 Treat --anti-pattern as a regular expression
  --sacred-anchor <str>   Protected code string/symbol that must NOT be deleted from matching files
  --severity <level>      critical | warning | info (default: critical)
  --type <kind>           bug-regression | sacred-invariant | architecture-why | gotcha
`);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0] || 'help';
  const cwd = flags.cwd ? path.resolve(String(flags.cwd)) : process.cwd();

  if (cmd === 'help' || flags.help) {
    printHelp();
    return;
  }

  if (cmd === 'init') {
    const paths = ensureVault(cwd);
    let seeded = { added: 0, total: loadMemories(cwd).length };
    if (flags.demo) {
      seeded = seedStarterGuards(cwd);
    }
    if (flags.json) {
      console.log(JSON.stringify({ ok: true, vaultDir: paths.vaultDir, ...seeded }, null, 2));
    } else {
      console.log(`${C.green}✔ RecallGuard vault ready:${C.reset} ${paths.vaultDir}`);
      if (flags.demo) {
        console.log(`${C.cyan}✔ Seeded ${seeded.added} starter guards (${seeded.total} total active).${C.reset}`);
      }
    }
    return;
  }

  if (cmd === 'add') {
    if (!flags.title || flags.title === true) {
      console.error(`${C.red}✖ Missing required --title "..." argument.${C.reset}`);
      process.exit(1);
    }
    const created = addMemory(
      {
        title: flags.title,
        why: flags.why && flags.why !== true ? flags.why : '',
        safeApproach: flags.safe && flags.safe !== true ? flags.safe : '',
        scope: flags.scope && flags.scope !== true ? flags.scope : '**',
        antiPattern: flags['anti-pattern'] && flags['anti-pattern'] !== true ? flags['anti-pattern'] : '',
        antiPatternIsRegex: Boolean(flags.regex),
        sacredAnchor:
          flags['sacred-anchor'] && flags['sacred-anchor'] !== true ? flags['sacred-anchor'] : '',
        severity: flags.severity && flags.severity !== true ? flags.severity : 'critical',
        type: flags.type && flags.type !== true ? flags.type : 'bug-regression',
        tags: flags.tags && flags.tags !== true ? flags.tags : '',
      },
      cwd
    );
    if (flags.json) {
      console.log(JSON.stringify(created, null, 2));
    } else {
      console.log(`${C.green}✔ Guard recorded [${created.id}]:${C.reset} ${C.bold}${created.title}${C.reset}`);
      console.log(`  Scope: ${created.scope.join(', ')} | Severity: ${created.severity.toUpperCase()}`);
    }
    return;
  }

  if (cmd === 'list') {
    const memories = loadMemories(cwd);
    if (flags.json) {
      console.log(JSON.stringify(memories, null, 2));
      return;
    }
    console.log(`${C.bold}${C.cyan}RecallGuard Vault (${memories.length} guards)${C.reset}`);
    if (memories.length === 0) {
      console.log(`  ${C.dim}No guards yet. Run \`recallguard init --demo\` or \`recallguard add --title "..."\`${C.reset}`);
      return;
    }
    for (const m of memories) {
      const sevColor = m.severity === 'critical' ? C.red : m.severity === 'warning' ? C.yellow : C.cyan;
      console.log(
        `  ${sevColor}${m.severity.toUpperCase().padEnd(8)}${C.reset} ${C.bold}${m.title}${C.reset} ${C.dim}(${m.id}  scope:${m.scope.join(',')}  hits:${m.hits || 0})${C.reset}`
      );
      if (m.antiPattern) console.log(`           ${C.red}forbid:${C.reset}  ${m.antiPattern}`);
      if (m.sacredAnchor) console.log(`           ${C.green}require:${C.reset} ${m.sacredAnchor}`);
    }
    return;
  }

  if (cmd === 'brief') {
    const targets = positional.slice(1);
    const report = generateBriefing(targets, cwd);
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(report.markdown);
      console.log(
        `\n${C.dim}[Token telemetry: ${report.briefTokens} tokens injected vs ${report.fullTokens} full vault (${report.savingsPct}% context saved)]${C.reset}`
      );
    }
    return;
  }

  if (cmd === 'check') {
    const report = checkWorkspace(cwd, { stagedOnly: Boolean(flags.staged) });
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
      process.exit(report.passed ? 0 : 1);
    }

    if (!report.hasGit) {
      console.log(`${C.yellow}⚠ Workspace is not a Git repository yet. Run \`git init\` to enable live diff scanning.${C.reset}`);
      return;
    }

    if (report.scannedFiles.length === 0) {
      console.log(`${C.green}✔ RecallGuard Check:${C.reset} Working tree clean (0 modified files).`);
      return;
    }

    console.log(
      `${C.bold}RecallGuard Diff Firewall${C.reset} — Scanned ${report.scannedFiles.length} modified file(s): ${report.scannedFiles.join(', ')}`
    );

    if (report.violations.length === 0) {
      console.log(`${C.green}✔ PASSED:${C.reset} Zero regressions or sacred anchor deletions detected.`);
      if (report.contextualReminders.length > 0) {
        console.log(`${C.dim}  (${report.contextualReminders.length} contextual invariant(s) verified on touched files)${C.reset}`);
      }
      return;
    }

    console.log('');
    for (const v of report.violations) {
      const color = v.severity === 'critical' ? C.red : C.yellow;
      const label =
        v.kind === 'sacred-anchor-deleted' ? 'SACRED ANCHOR DELETED' : 'KNOWN REGRESSION RE-INTRODUCED';
      console.log(`${color}${C.bold}✖ [${v.severity.toUpperCase()} • ${label}] ${v.title}${C.reset} (${v.guardId})`);
      console.log(`  File:    ${v.file}:${v.lineNumber}`);
      console.log(`  Snippet: ${v.snippet}`);
      if (v.why) console.log(`  Why:     ${v.why}`);
      if (v.safeApproach) console.log(`  Fix:     ${C.green}${v.safeApproach}${C.reset}`);
      console.log('');
    }

    if (!report.passed) {
      console.error(
        `${C.red}${C.bold}BLOCKED:${C.reset} ${report.criticalCount} critical regression violation(s) must be resolved before finishing/committing.`
      );
      process.exit(1);
    }
    return;
  }

  if (cmd === 'simulate') {
    const filePath = flags.file || 'src/engine.mjs';
    const beforeContent = flags.before && flags.before !== true ? flags.before : '';
    const afterContent = flags.after && flags.after !== true ? flags.after : '';
    const result = simulateDiffCheck(
      { filePath, beforeContent, afterContent, recordHit: Boolean(flags.record) },
      cwd
    );
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.passed ? 0 : 1);
  }

  if (cmd === 'mine') {
    const limit = flags.limit && flags.limit !== true ? Number(flags.limit) : 40;
    const res = mineGitHistory(cwd, { limit, apply: Boolean(flags.apply) });
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    if (!res.hasGit) {
      console.log(`${C.yellow}⚠ No Git repository found in ${cwd}.${C.reset}`);
      return;
    }
    console.log(
      `${C.bold}${C.cyan}RecallGuard Git Miner${C.reset} — Found ${res.candidates.length} fix/revert/bug commit candidate(s):`
    );
    for (const c of res.candidates) {
      const tag = c.alreadyImported ? `${C.green}[IMPORTED]${C.reset}` : `${C.yellow}[CANDIDATE]${C.reset}`;
      console.log(`  ${tag} ${C.bold}${c.commit}${C.reset} (${c.date}) ${c.title}`);
      console.log(`    Scope: ${c.scope.join(', ')}${c.antiPattern ? ` | Anti-pattern: "${c.antiPattern}"` : ''}`);
    }
    if (!flags.apply && res.candidates.some((c) => !c.alreadyImported)) {
      console.log(`\nRun ${C.cyan}node bin/recallguard.mjs mine --apply${C.reset} to import candidates into your vault.`);
    } else if (flags.apply) {
      console.log(`\n${C.green}✔ Imported ${res.importedCount} new guard(s) from Git history.${C.reset}`);
    }
    return;
  }

  if (cmd === 'doctor') {
    const doc = runDoctor(cwd);
    if (flags.json) {
      console.log(JSON.stringify(doc, null, 2));
      return;
    }
    const scoreColor = doc.healthScore >= 90 ? C.green : doc.healthScore >= 70 ? C.yellow : C.red;
    console.log(
      `${C.bold}RecallGuard Doctor${C.reset} — Health Score: ${scoreColor}${C.bold}${doc.healthScore}/100${C.reset}`
    );
    console.log(
      `  Active Guards: ${doc.activeMemories} | Regressions Caught: ${doc.totalHits} | Context Briefs Served: ${doc.totalBriefs}`
    );
    if (doc.issues.length === 0) {
      console.log(`  ${C.green}✔ Zero stale scopes, broken regexes, or missing sacred anchors!${C.reset}`);
    } else {
      console.log(`\n  ${C.yellow}Drift & Health Findings (${doc.issues.length}):${C.reset}`);
      for (const issue of doc.issues) {
        console.log(`  - [${issue.severity.toUpperCase()}] ${issue.title}: ${issue.message}`);
      }
    }
    return;
  }

  if (cmd === 'install-hook') {
    const res = installGitHook(cwd, __filename);
    if (!res.ok) {
      console.error(`${C.red}✖ ${res.error}${C.reset}`);
      process.exit(1);
    }
    console.log(`${C.green}✔ Installed Git pre-commit firewall at:${C.reset} ${res.hookPath}`);
    return;
  }

  if (cmd === 'install-global') {
    const res = installGlobalSkill(PROJECT_ROOT);
    if (!res.ok) {
      console.error(`${C.red}✖ ${res.error}${C.reset}`);
      process.exit(1);
    }
    console.log(`${C.green}✔ Installed RecallGuard skill globally for Antigravity:${C.reset}`);
    console.log(`  ${res.destDir}`);
    return;
  }

  if (cmd === 'ui') {
    const port = flags.port && flags.port !== true ? Number(flags.port) : 4747;
    const info = await startDashboardServer({ rootDir: cwd, port });
    console.log(`recallguard workbench listening on ${C.bold}${info.url}${C.reset}`);
    console.log(`workspace: ${cwd}`);
    console.log(`${C.dim}ctrl+c to stop${C.reset}`);
    return;
  }

  console.error(`${C.red}Unknown command: "${cmd}"${C.reset}`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error(`${C.red}Fatal error:${C.reset}`, err.message);
  process.exit(1);
});
