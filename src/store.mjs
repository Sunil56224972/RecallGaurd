import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const VAULT_DIR_NAME = '.recallguard';
export const MEMORIES_FILE = 'memories.jsonl';
export const EVENTS_FILE = 'events.jsonl';

export function normalizeRelPath(p) {
  if (!p) return '';
  return String(p)
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .trim();
}

export function getVaultPaths(rootDir = process.cwd()) {
  const vaultDir = path.join(rootDir, VAULT_DIR_NAME);
  return {
    rootDir,
    vaultDir,
    memoriesPath: path.join(vaultDir, MEMORIES_FILE),
    eventsPath: path.join(vaultDir, EVENTS_FILE),
  };
}

export function ensureVault(rootDir = process.cwd()) {
  const paths = getVaultPaths(rootDir);
  if (!fs.existsSync(paths.vaultDir)) {
    fs.mkdirSync(paths.vaultDir, { recursive: true });
  }
  if (!fs.existsSync(paths.memoriesPath)) {
    fs.writeFileSync(paths.memoriesPath, '', 'utf8');
  }
  if (!fs.existsSync(paths.eventsPath)) {
    fs.writeFileSync(paths.eventsPath, '', 'utf8');
  }
  return paths;
}

export function generateId(prefix = 'rg') {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

export function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(String(text).length / 4);
}

export function loadMemories(rootDir = process.cwd()) {
  const { memoriesPath, eventsPath } = getVaultPaths(rootDir);
  if (!fs.existsSync(memoriesPath)) return [];
  const raw = fs.readFileSync(memoriesPath, 'utf8');
  const items = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      items.push(JSON.parse(trimmed));
    } catch {
      // Skip malformed line safely
    }
  }

  // Merge local runtime hit/brief counters from gitignored events.jsonl so memories.jsonl stays git-clean
  if (fs.existsSync(eventsPath) && items.length > 0) {
    const hitDelta = new Map();
    const lastTrig = new Map();
    const evRaw = fs.readFileSync(eventsPath, 'utf8');
    for (const line of evRaw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line);
        if (Array.isArray(ev.violations)) {
          for (const v of ev.violations) {
            if (v.guardId) {
              hitDelta.set(v.guardId, (hitDelta.get(v.guardId) || 0) + 1);
              lastTrig.set(v.guardId, ev.timestamp);
            }
          }
        }
      } catch {
        // ignore
      }
    }
    for (const item of items) {
      const baseHits = Number(item.baseHits ?? item.hits ?? 0);
      item.baseHits = baseHits;
      item.hits = baseHits + (hitDelta.get(item.id) || 0);
      if (lastTrig.has(item.id)) item.lastTriggeredAt = lastTrig.get(item.id);
    }
  }

  return items;
}

export function saveMemories(memories, rootDir = process.cwd()) {
  const { memoriesPath } = ensureVault(rootDir);
  const serialized =
    memories
      .map((m) => {
        const clean = { ...m, hits: Number(m.baseHits ?? m.hits ?? 0) };
        delete clean.baseHits;
        return JSON.stringify(clean);
      })
      .join('\n') + (memories.length ? '\n' : '');
  const tmpPath = `${memoriesPath}.tmp`;
  fs.writeFileSync(tmpPath, serialized, 'utf8');
  fs.renameSync(tmpPath, memoriesPath);
  return memories;
}

export function addMemory(input, rootDir = process.cwd()) {
  const memories = loadMemories(rootDir);
  const now = new Date().toISOString();
  const rawScope = Array.isArray(input.scope)
    ? input.scope
    : String(input.scope || '**')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

  const normalizedScope = rawScope.length ? rawScope.map(normalizeRelPath) : ['**'];

  const record = {
    id: input.id || generateId('rg'),
    type: input.type || 'bug-regression',
    severity: input.severity || 'critical',
    title: String(input.title || 'Untitled Guard').trim(),
    why: String(input.why || '').trim(),
    safeApproach: String(input.safeApproach || '').trim(),
    scope: normalizedScope,
    antiPattern: input.antiPattern ? String(input.antiPattern) : '',
    antiPatternIsRegex: Boolean(input.antiPatternIsRegex),
    sacredAnchor: input.sacredAnchor ? String(input.sacredAnchor) : '',
    tags: Array.isArray(input.tags)
      ? input.tags.map((t) => String(t).trim()).filter(Boolean)
      : String(input.tags || '')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
    sourceCommit: input.sourceCommit || null,
    status: input.status || 'active',
    hits: Number(input.hits || 0),
    briefCount: Number(input.briefCount || 0),
    lastTriggeredAt: input.lastTriggeredAt || null,
    createdAt: input.createdAt || now,
    updatedAt: now,
  };

  memories.unshift(record);
  saveMemories(memories, rootDir);
  logEvent(
    {
      type: 'guard_created',
      guardId: record.id,
      title: record.title,
      severity: record.severity,
      scope: record.scope,
    },
    rootDir
  );
  return record;
}

export function updateMemory(id, patch, rootDir = process.cwd()) {
  const memories = loadMemories(rootDir);
  const idx = memories.findIndex((m) => m.id === id);
  if (idx === -1) return null;

  const existing = memories[idx];
  let scope = existing.scope;
  if (patch.scope !== undefined) {
    const rawScope = Array.isArray(patch.scope)
      ? patch.scope
      : String(patch.scope || '**')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
    scope = rawScope.length ? rawScope.map(normalizeRelPath) : ['**'];
  }

  let tags = existing.tags;
  if (patch.tags !== undefined) {
    tags = Array.isArray(patch.tags)
      ? patch.tags.map((t) => String(t).trim()).filter(Boolean)
      : String(patch.tags || '')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
  }

  const updated = {
    ...existing,
    ...patch,
    id: existing.id,
    scope,
    tags,
    updatedAt: new Date().toISOString(),
  };

  memories[idx] = updated;
  saveMemories(memories, rootDir);
  return updated;
}

export function deleteMemory(id, rootDir = process.cwd()) {
  const memories = loadMemories(rootDir);
  const filtered = memories.filter((m) => m.id !== id);
  if (filtered.length === memories.length) return false;
  saveMemories(filtered, rootDir);
  logEvent({ type: 'guard_deleted', guardId: id }, rootDir);
  return true;
}

export function logEvent(event, rootDir = process.cwd()) {
  const { eventsPath } = ensureVault(rootDir);
  const entry = {
    id: generateId('ev'),
    timestamp: new Date().toISOString(),
    ...event,
  };
  fs.appendFileSync(eventsPath, JSON.stringify(entry) + '\n', 'utf8');
  return entry;
}

export function loadEvents(limit = 50, rootDir = process.cwd()) {
  const { eventsPath } = getVaultPaths(rootDir);
  if (!fs.existsSync(eventsPath)) return [];
  const raw = fs.readFileSync(eventsPath, 'utf8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  const parsed = [];
  for (let i = lines.length - 1; i >= 0 && parsed.length < limit; i--) {
    try {
      parsed.push(JSON.parse(lines[i]));
    } catch {
      // ignore
    }
  }
  return parsed;
}

/**
 * Lightweight, cross-platform glob matcher supporting *, **, ?, directory prefixes, and extensions.
 */
export function globToRegExp(glob) {
  const norm = normalizeRelPath(glob);
  if (!norm || norm === '*' || norm === '**' || norm === '**/*') {
    return /^.*$/;
  }
  let regexStr = '^';
  let i = 0;
  while (i < norm.length) {
    const ch = norm[i];
    if (ch === '*') {
      if (norm[i + 1] === '*') {
        if (norm[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
          continue;
        } else {
          regexStr += '.*';
          i += 2;
          continue;
        }
      } else {
        regexStr += '[^/]*';
        i += 1;
        continue;
      }
    } else if (ch === '?') {
      regexStr += '[^/]';
    } else if ('+.^$|()[]{}'.includes(ch)) {
      regexStr += '\\' + ch;
    } else {
      regexStr += ch;
    }
    i += 1;
  }
  regexStr += '$';
  return new RegExp(regexStr, 'i');
}

export function matchesScope(filePath, scopes = ['**']) {
  const normFile = normalizeRelPath(filePath);
  if (!normFile) return true;
  const list = Array.isArray(scopes) ? scopes : [scopes];
  for (const rawPattern of list) {
    const pattern = normalizeRelPath(rawPattern);
    if (!pattern || pattern === '*' || pattern === '**') return true;
    // Also match if pattern is a directory prefix like "src/auth"
    if (normFile === pattern || normFile.startsWith(pattern.replace(/\/+$/, '') + '/')) {
      return true;
    }
    // If pattern has no slash (e.g. "*.mjs" or "server.mjs"), allow matching basename too
    if (!pattern.includes('/')) {
      const base = path.posix.basename(normFile);
      if (globToRegExp(pattern).test(base)) return true;
    }
    if (globToRegExp(pattern).test(normFile)) {
      return true;
    }
  }
  return false;
}
