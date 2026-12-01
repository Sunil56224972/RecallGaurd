import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadMemories,
  addMemory,
  updateMemory,
  deleteMemory,
  loadEvents,
  ensureVault,
} from './store.mjs';
import {
  checkWorkspace,
  simulateDiffCheck,
  generateBriefing,
  runDoctor,
  getWorkspaceDiffEntries,
} from './engine.mjs';
import { mineGitHistory, installGitHook, seedStarterGuards } from './miner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

export function startDashboardServer(options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const port = Number(options.port || 4747);
  const host = '127.0.0.1';
  const cliEntryPath = path.resolve(__dirname, '..', 'bin', 'recallguard.mjs');
  const uiHtmlPath = path.join(__dirname, 'ui', 'index.html');

  ensureVault(rootDir);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${host}:${port}`);
      const pathname = url.pathname;

      // Serve main SPA dashboard
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const html = fs.readFileSync(uiHtmlPath, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        return res.end(html);
      }

      // Overview snapshot
      if (req.method === 'GET' && pathname === '/api/overview') {
        const memories = loadMemories(rootDir);
        const events = loadEvents(40, rootDir);
        const doctor = runDoctor(rootDir);
        const liveDiff = getWorkspaceDiffEntries(rootDir);
        const liveCheck = checkWorkspace(rootDir, { recordEvents: false });
        const sampleBrief = generateBriefing(['src/engine.mjs'], rootDir, { recordEvent: false });

        return sendJson(res, 200, {
          workspace: rootDir,
          projectName: path.basename(rootDir),
          memories,
          events,
          doctor,
          liveCheck,
          dirtyFilesCount: liveDiff.entries.length,
          tokenEfficiency: {
            fullVaultTokens: sampleBrief.fullTokens,
            sampleBriefTokens: sampleBrief.briefTokens,
            savingsPct: sampleBrief.savingsPct,
          },
        });
      }

      // Memories CRUD
      if (req.method === 'GET' && pathname === '/api/memories') {
        return sendJson(res, 200, { memories: loadMemories(rootDir) });
      }

      if (req.method === 'POST' && pathname === '/api/memories') {
        const body = await readJsonBody(req);
        if (!body.title || !String(body.title).trim()) {
          return sendJson(res, 400, { error: 'Guard title is required.' });
        }
        const created = addMemory(body, rootDir);
        return sendJson(res, 201, { memory: created });
      }

      if (pathname.startsWith('/api/memories/')) {
        const id = decodeURIComponent(pathname.slice('/api/memories/'.length));
        if (req.method === 'PUT') {
          const body = await readJsonBody(req);
          const updated = updateMemory(id, body, rootDir);
          if (!updated) return sendJson(res, 404, { error: 'Guard not found.' });
          return sendJson(res, 200, { memory: updated });
        }
        if (req.method === 'DELETE') {
          const ok = deleteMemory(id, rootDir);
          if (!ok) return sendJson(res, 404, { error: 'Guard not found.' });
          return sendJson(res, 200, { deleted: true, id });
        }
      }

      // Live Workspace Git Diff Check
      if (req.method === 'POST' && pathname === '/api/check') {
        const body = await readJsonBody(req);
        const result = checkWorkspace(rootDir, {
          stagedOnly: Boolean(body.stagedOnly),
          recordEvents: true,
        });
        return sendJson(res, 200, result);
      }

      // Interactive AI Mistake / Diff Simulator
      if (req.method === 'POST' && pathname === '/api/simulate') {
        const body = await readJsonBody(req);
        const result = simulateDiffCheck(body, rootDir);
        return sendJson(res, 200, result);
      }

      // Progressive Context Briefing Preview
      if (req.method === 'POST' && pathname === '/api/brief') {
        const body = await readJsonBody(req);
        const targets = Array.isArray(body.files)
          ? body.files
          : String(body.files || '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
        const result = generateBriefing(targets, rootDir, {
          recordEvent: Boolean(body.recordEvent),
        });
        return sendJson(res, 200, result);
      }

      // Doctor Health Check
      if (req.method === 'GET' && pathname === '/api/doctor') {
        return sendJson(res, 200, runDoctor(rootDir));
      }

      // Mine Git History
      if (req.method === 'POST' && pathname === '/api/mine') {
        const body = await readJsonBody(req);
        const result = mineGitHistory(rootDir, {
          limit: body.limit || 40,
          apply: Boolean(body.apply),
        });
        return sendJson(res, 200, result);
      }

      // Seed Starter Guards
      if (req.method === 'POST' && pathname === '/api/seed-demo') {
        const resSeed = seedStarterGuards(rootDir);
        return sendJson(res, 200, resSeed);
      }

      // Install Git Pre-Commit Hook
      if (req.method === 'POST' && pathname === '/api/install-hook') {
        const hookRes = installGitHook(rootDir, cliEntryPath);
        return sendJson(res, hookRes.ok ? 200 : 400, hookRes);
      }

      return sendJson(res, 404, { error: `Unknown endpoint: ${pathname}` });
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Internal Server Error' });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      resolve({
        server,
        url: `http://${host}:${port}`,
        host,
        port,
      });
    });
  });
}
