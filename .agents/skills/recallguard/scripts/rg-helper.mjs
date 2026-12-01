#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveCliPath() {
  // 1. Workspace-local bin/recallguard.mjs relative to current working directory
  const cwdCandidate = path.resolve(process.cwd(), 'bin', 'recallguard.mjs');
  if (fs.existsSync(cwdCandidate)) return cwdCandidate;

  // 2. Relative to .agents/skills/recallguard/scripts -> ../../../../bin/recallguard.mjs
  const repoCandidate = path.resolve(__dirname, '..', '..', '..', '..', 'bin', 'recallguard.mjs');
  if (fs.existsSync(repoCandidate)) return repoCandidate;

  // 3. Global skill pointer written by `recallguard install-global`
  const pointerFile = path.join(__dirname, 'cli-location.json');
  if (fs.existsSync(pointerFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(pointerFile, 'utf8'));
      if (data.cliPath && fs.existsSync(data.cliPath)) {
        return data.cliPath;
      }
    } catch {
      // fall through
    }
  }

  console.error('recallguard error: unable to locate bin/recallguard.mjs.');
  process.exit(2);
}

const cliPath = resolveCliPath();
const result = spawnSync(process.execPath, [cliPath, ...process.argv.slice(2)], {
  cwd: process.cwd(),
  stdio: 'inherit',
});

process.exit(result.status ?? 1);
