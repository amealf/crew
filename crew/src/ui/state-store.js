import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';

const MAX_RECENT_PROJECTS = 12;

export function defaultStateDir() {
  const override = process.env.CREW_UI_STATE_DIR?.trim();
  if (override) return path.resolve(override);
  const base = process.env.LOCALAPPDATA || os.homedir();
  return path.join(base, 'crew');
}

function samePath(a, b) {
  if (!a || !b) return false;
  return process.platform === 'win32'
    ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
    : path.resolve(a) === path.resolve(b);
}

async function readJsonSafe(file) {
  try {
    const raw = await readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function atomicWriteJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
}

export function createStateStore(stateDir = defaultStateDir()) {
  const resolvedDir = path.resolve(stateDir);
  const recentFile = path.join(resolvedDir, 'recent-projects.json');
  const instanceFile = path.join(resolvedDir, 'ui-instance.json');
  const preferencesFile = path.join(resolvedDir, 'preferences.json');
  const authKeyFile = path.join(resolvedDir, 'auth.key');

  async function loadOrCreateToken() {
    try {
      const existing = (await readFile(authKeyFile, 'utf8')).trim();
      if (/^[0-9a-f]{32,128}$/i.test(existing)) return existing;
    } catch { /* generate new */ }
    const fresh = randomBytes(24).toString('hex');
    await mkdir(resolvedDir, { recursive: true });
    const tmp = `${authKeyFile}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, `${fresh}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, authKeyFile);
    return fresh;
  }

  async function loadPreferences() {
    const data = await readJsonSafe(preferencesFile);
    return {
      webSearch: typeof data?.webSearch === 'boolean' ? data.webSearch : true,
      autoStartPrompted: typeof data?.autoStartPrompted === 'boolean' ? data.autoStartPrompted : false,
      agentAutoApproveDesign:
        typeof data?.agentAutoApproveDesign === 'boolean' ? data.agentAutoApproveDesign : true,
      agentAllowMerge:
        typeof data?.agentAllowMerge === 'boolean' ? data.agentAllowMerge : false,
      agentDefaultConductorMode:
        typeof data?.agentDefaultConductorMode === 'boolean' ? data.agentDefaultConductorMode : true,
    };
  }

  async function savePreferences(patch = {}) {
    const current = await loadPreferences();
    const next = {
      webSearch: typeof patch.webSearch === 'boolean' ? patch.webSearch : current.webSearch,
      autoStartPrompted:
        typeof patch.autoStartPrompted === 'boolean'
          ? patch.autoStartPrompted
          : current.autoStartPrompted,
      agentAutoApproveDesign:
        typeof patch.agentAutoApproveDesign === 'boolean'
          ? patch.agentAutoApproveDesign
          : current.agentAutoApproveDesign,
      agentAllowMerge:
        typeof patch.agentAllowMerge === 'boolean'
          ? patch.agentAllowMerge
          : current.agentAllowMerge,
      agentDefaultConductorMode:
        typeof patch.agentDefaultConductorMode === 'boolean'
          ? patch.agentDefaultConductorMode
          : current.agentDefaultConductorMode,
    };
    await atomicWriteJson(preferencesFile, {
      ...next,
      updatedAt: new Date().toISOString(),
    });
    return next;
  }

  async function loadRecent() {
    const data = await readJsonSafe(recentFile);
    const current = typeof data?.current === 'string' && data.current.trim() ? data.current : null;
    const rawList = Array.isArray(data?.recent) ? data.recent : [];
    const recent = rawList
      .filter(item => item && typeof item.cwd === 'string' && item.cwd.trim())
      .map(item => ({
        cwd: item.cwd,
        name: typeof item.name === 'string' && item.name.trim() ? item.name : path.basename(item.cwd),
        lastOpenedAt: typeof item.lastOpenedAt === 'string' ? item.lastOpenedAt : new Date(0).toISOString(),
      }))
      .slice(0, MAX_RECENT_PROJECTS);
    return { current, recent };
  }

  async function recordProject(cwd) {
    const resolvedCwd = path.resolve(cwd);
    const state = await loadRecent();
    const entry = {
      cwd: resolvedCwd,
      name: path.basename(resolvedCwd),
      lastOpenedAt: new Date().toISOString(),
    };
    const nextRecent = [
      entry,
      ...state.recent.filter(item => !samePath(item.cwd, resolvedCwd)),
    ].slice(0, MAX_RECENT_PROJECTS);
    const next = { current: resolvedCwd, recent: nextRecent };
    await atomicWriteJson(recentFile, next);
    return next;
  }

  async function readInstance() {
    const data = await readJsonSafe(instanceFile);
    if (!data || !Number.isInteger(data.pid) || !Number.isInteger(data.port) || typeof data.url !== 'string') {
      return null;
    }
    return data;
  }

  async function writeInstance(info) {
    await atomicWriteJson(instanceFile, info);
  }

  async function clearInstance(pid) {
    const current = await readInstance();
    if (!current || (pid !== undefined && current.pid !== pid)) return;
    try { await unlink(instanceFile); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  return {
    stateDir: resolvedDir,
    recentFile,
    instanceFile,
    preferencesFile,
    authKeyFile,
    loadOrCreateToken,
    loadRecent,
    recordProject,
    loadPreferences,
    savePreferences,
    readInstance,
    writeInstance,
    clearInstance,
  };
}
