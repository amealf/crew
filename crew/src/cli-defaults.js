import os from 'node:os';
import path from 'node:path';
import { readFile, readdir, stat } from 'node:fs/promises';

const recentClaudeCache = new Map();
const CACHE_TTL_MS = 60_000;

export function invalidateCliDefaultModelsCache() {
  recentClaudeCache.clear();
}

async function readJsonSafe(filePath) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function readTextSafe(filePath) {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

export function parseTomlTopLevelModel(text) {
  if (typeof text !== 'string' || !text) return null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) break;
    const match = /^model\s*=\s*(?:"([^"]+)"|'([^']+)')(?:\s*#.*)?$/.exec(line);
    if (match) {
      const value = (match[1] ?? match[2] ?? '').trim();
      if (value) return value;
    }
  }
  return null;
}

function extractClaudeSettingsModel(json, allowSonnetEnv = false) {
  if (!json || typeof json !== 'object') return null;
  if (typeof json.model === 'string' && json.model.trim()) {
    return json.model.trim();
  }
  const envObj = json.env && typeof json.env === 'object' ? json.env : null;
  if (envObj) {
    if (typeof envObj.ANTHROPIC_MODEL === 'string' && envObj.ANTHROPIC_MODEL.trim()) {
      return envObj.ANTHROPIC_MODEL.trim();
    }
    if (
      allowSonnetEnv &&
      typeof envObj.ANTHROPIC_DEFAULT_SONNET_MODEL === 'string' &&
      envObj.ANTHROPIC_DEFAULT_SONNET_MODEL.trim()
    ) {
      return envObj.ANTHROPIC_DEFAULT_SONNET_MODEL.trim();
    }
  }
  return null;
}

function extractClaudeModelFromRawLog(rawText) {
  if (typeof rawText !== 'string' || !rawText) return null;
  const stderrIdx = rawText.indexOf('\n[stderr]\n');
  const stdoutPart = stderrIdx >= 0 ? rawText.slice(0, stderrIdx) : rawText;
  const braceStart = stdoutPart.indexOf('{');
  const braceEnd = stdoutPart.lastIndexOf('}');
  if (braceStart < 0 || braceEnd <= braceStart) return null;
  try {
    const parsed = JSON.parse(stdoutPart.slice(braceStart, braceEnd + 1));
    if (typeof parsed.model === 'string' && parsed.model.trim()) {
      return parsed.model.trim();
    }
    if (parsed.modelUsage && typeof parsed.modelUsage === 'object') {
      const firstKey = Object.keys(parsed.modelUsage).find(k => typeof k === 'string' && k.trim());
      if (firstKey) return firstKey.trim();
    }
  } catch {
    return null;
  }
  return null;
}

async function inspectStepDirForUnpinnedClaude(stepDir) {
  const metaPath = path.join(stepDir, 'meta.json');
  const meta = await readJsonSafe(metaPath);
  if (!meta || meta.tool !== 'claude' || meta.model) return null;

  let mtimeMs = 0;
  try {
    mtimeMs = (await stat(metaPath)).mtimeMs;
  } catch {
    return null;
  }

  if (typeof meta.resolvedModel === 'string' && meta.resolvedModel.trim()) {
    return { model: meta.resolvedModel.trim(), mtimeMs };
  }

  const rawText = await readTextSafe(path.join(stepDir, 'raw.log'));
  const extracted = extractClaudeModelFromRawLog(rawText);
  return extracted ? { model: extracted, mtimeMs } : null;
}

async function findRecentUnpinnedClaudeModelInProject(projectDir) {
  if (!projectDir || typeof projectDir !== 'string') return null;
  let best = null;
  const consider = candidate => {
    if (!candidate) return;
    if (!best || candidate.mtimeMs > best.mtimeMs) best = candidate;
  };

  // Check .crew/meetings/*/rounds/*/*
  const meetingsRoot = path.join(projectDir, '.crew', 'meetings');
  try {
    const meetings = await readdir(meetingsRoot, { withFileTypes: true });
    for (const mEntry of meetings) {
      if (!mEntry.isDirectory()) continue;
      const roundsDir = path.join(meetingsRoot, mEntry.name, 'rounds');
      let rounds = [];
      try { rounds = await readdir(roundsDir, { withFileTypes: true }); } catch { continue; }
      for (const rEntry of rounds) {
        if (!rEntry.isDirectory()) continue;
        const roundPath = path.join(roundsDir, rEntry.name);
        let participants = [];
        try { participants = await readdir(roundPath, { withFileTypes: true }); } catch { continue; }
        for (const pEntry of participants) {
          if (!pEntry.isDirectory()) continue;
          consider(await inspectStepDirForUnpinnedClaude(path.join(roundPath, pEntry.name)));
        }
      }
    }
  } catch { /* ignore */ }

  // Check .crew/runs/*/steps/*
  const runsRoot = path.join(projectDir, '.crew', 'runs');
  try {
    const runs = await readdir(runsRoot, { withFileTypes: true });
    for (const runEntry of runs) {
      if (!runEntry.isDirectory()) continue;
      const stepsDir = path.join(runsRoot, runEntry.name, 'steps');
      let steps = [];
      try { steps = await readdir(stepsDir, { withFileTypes: true }); } catch { continue; }
      for (const sEntry of steps) {
        if (!sEntry.isDirectory()) continue;
        consider(await inspectStepDirForUnpinnedClaude(path.join(stepsDir, sEntry.name)));
      }
    }
  } catch { /* ignore */ }

  return best;
}

async function detectClaudeDefault({ cwd, recentProjects, homeDir, env }) {
  if (typeof env?.ANTHROPIC_MODEL === 'string' && env.ANTHROPIC_MODEL.trim()) {
    return { model: env.ANTHROPIC_MODEL.trim(), source: 'env' };
  }

  if (cwd) {
    for (const fileName of ['settings.local.json', 'settings.json']) {
      const projJson = await readJsonSafe(path.join(cwd, '.claude', fileName));
      const projModel = extractClaudeSettingsModel(projJson, true);
      if (projModel) return { model: projModel, source: 'project-config' };
    }
  }

  if (homeDir) {
    const userJson = await readJsonSafe(path.join(homeDir, '.claude', 'settings.json'));
    const userModel = extractClaudeSettingsModel(userJson, true);
    if (userModel) return { model: userModel, source: 'config' };
  }

  const candidateDirs = [
    ...new Set(
      [
        cwd,
        ...(Array.isArray(recentProjects)
          ? recentProjects.map(item => (typeof item === 'string' ? item : item?.cwd))
          : []),
      ].filter(Boolean),
    ),
  ];

  if (candidateDirs.length > 0) {
    const cacheKey = candidateDirs.join('\0');
    const now = Date.now();
    const cached = recentClaudeCache.get(cacheKey);
    if (cached && now - cached.at < CACHE_TTL_MS) {
      return cached.value;
    }

    // Prefer active project first if it has an unpinned run; otherwise newest across recent projects
    if (cwd) {
      const inActive = await findRecentUnpinnedClaudeModelInProject(cwd);
      if (inActive) {
        const val = { model: inActive.model, source: 'recent-run' };
        recentClaudeCache.set(cacheKey, { at: now, value: val });
        return val;
      }
    }

    let newest = null;
    for (const dir of candidateDirs) {
      if (dir === cwd) continue;
      const hit = await findRecentUnpinnedClaudeModelInProject(dir);
      if (hit && (!newest || hit.mtimeMs > newest.mtimeMs)) newest = hit;
    }
    const val = newest ? { model: newest.model, source: 'recent-run' } : { model: null, source: null };
    recentClaudeCache.set(cacheKey, { at: now, value: val });
    return val;
  }

  return { model: null, source: null };
}

async function detectCodexDefault({ cwd, homeDir, env }) {
  if (typeof env?.CODEX_MODEL === 'string' && env.CODEX_MODEL.trim()) {
    return { model: env.CODEX_MODEL.trim(), source: 'env' };
  }

  if (cwd) {
    const projToml = await readTextSafe(path.join(cwd, '.codex', 'config.toml'));
    const projModel = parseTomlTopLevelModel(projToml);
    if (projModel) return { model: projModel, source: 'project-config' };
  }

  if (homeDir) {
    const userToml = await readTextSafe(path.join(homeDir, '.codex', 'config.toml'));
    const userModel = parseTomlTopLevelModel(userToml);
    if (userModel) return { model: userModel, source: 'config' };

    const cacheJson = await readJsonSafe(path.join(homeDir, '.codex', 'models_cache.json'));
    if (Array.isArray(cacheJson?.models)) {
      const visible = cacheJson.models
        .filter(item => item && typeof item.slug === 'string' && item.slug.trim() && item.visibility !== 'hide')
        .sort((a, b) => (Number.isFinite(a.priority) ? a.priority : 999) - (Number.isFinite(b.priority) ? b.priority : 999));
      if (visible[0]) {
        return { model: visible[0].slug.trim(), source: 'cache' };
      }
    }
  }

  return { model: null, source: null };
}

async function detectAgyDefault({ homeDir, env }) {
  if (typeof env?.AGY_MODEL === 'string' && env.AGY_MODEL.trim()) {
    return { model: env.AGY_MODEL.trim(), source: 'env' };
  }

  if (homeDir) {
    const agyJson = await readJsonSafe(path.join(homeDir, '.gemini', 'antigravity-cli', 'settings.json'));
    if (typeof agyJson?.model === 'string' && agyJson.model.trim()) {
      return { model: agyJson.model.trim(), source: 'config' };
    }

    const geminiJson = await readJsonSafe(path.join(homeDir, '.gemini', 'settings.json'));
    if (typeof geminiJson?.model === 'string' && geminiJson.model.trim()) {
      return { model: geminiJson.model.trim(), source: 'config' };
    }
    if (typeof geminiJson?.model?.name === 'string' && geminiJson.model.name.trim()) {
      return { model: geminiJson.model.name.trim(), source: 'config' };
    }
  }

  return { model: null, source: null };
}

async function detectGrokDefault({ cwd, homeDir, env }) {
  if (typeof env?.GROK_MODEL === 'string' && env.GROK_MODEL.trim()) {
    return { model: env.GROK_MODEL.trim(), source: 'env' };
  }

  const readGrokConfigModel = async (filePath, source) => {
    const text = await readTextSafe(filePath);
    if (!text) return null;
    const top = parseTomlTopLevelModel(text);
    if (top) return { model: top, source };
    // Also support [cli] default_model = "..." or model = "..."
    let inCli = false;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('[')) {
        inCli = line === '[cli]';
        continue;
      }
      if (!inCli) continue;
      const match = /^(?:default_model|model)\s*=\s*(?:"([^"]+)"|'([^']+)')(?:\s*#.*)?$/.exec(line);
      if (match) {
        const value = (match[1] ?? match[2] ?? '').trim();
        if (value) return { model: value, source };
      }
    }
    return null;
  };

  if (cwd) {
    const proj = await readGrokConfigModel(path.join(cwd, '.grok', 'config.toml'), 'project-config');
    if (proj) return proj;
  }

  if (homeDir) {
    const user = await readGrokConfigModel(path.join(homeDir, '.grok', 'config.toml'), 'config');
    if (user) return user;
  }

  return { model: null, source: null };
}

export async function detectCliDefaultModels({
  cwd = null,
  recentProjects = [],
  homeDir = os.homedir(),
  env = process.env,
} = {}) {
  const [claude, codex, agy, grok] = await Promise.all([
    detectClaudeDefault({ cwd, recentProjects, homeDir, env }),
    detectCodexDefault({ cwd, homeDir, env }),
    detectAgyDefault({ homeDir, env }),
    detectGrokDefault({ cwd, homeDir, env }),
  ]);
  return { claude, codex, agy, grok };
}
