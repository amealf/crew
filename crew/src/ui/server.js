import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { access, readdir, realpath, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getAdapter } from '../adapters/index.js';
import { detectAuthMode } from '../adapters/agy.js';
import { detectProxyEnvWarnings, execute, killTree } from '../adapters/process.js';
import { detectToolConnections } from '../cli-connections.js';
import { detectCliDefaultModels, invalidateCliDefaultModelsCache } from '../cli-defaults.js';
import {
  assertProjectRoot,
  commitCrewFiles,
  createInitialCommit,
  currentBranch,
  inspectWorktree,
  stashUserChanges,
  switchBranch,
} from '../gitops.js';
import { listRuns } from '../runlog.js';
import { roundProgress } from '../meeting-log.js';
import { createSseHub } from './sse.js';
import { createJobManager } from './jobs.js';
import { createStateStore } from './state-store.js';
import { HttpError, httpError, parseCookies, readJsonBody, sendError, sendJson } from './http-utils.js';
import { createMeetingRoutes } from './routes-meetings.js';
import { createRunRoutes } from './routes-runs.js';
import { createStaticHandler, DEFAULT_WEB_DIST_DIR } from './static.js';
import { getAutoStartStatus, setAutoStartEnabled } from './service.js';

const require = createRequire(import.meta.url);
const CREW_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SESSION_COOKIE = 'crew_ui_session';

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function sameResolvedPath(a, b) {
  if (!a || !b) return false;
  return process.platform === 'win32'
    ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
    : path.resolve(a) === path.resolve(b);
}

async function pathExists(file) {
  try { await access(file); return true; }
  catch { return false; }
}

function isAllowedLoopbackHost(hostHeader) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const trimmed = hostHeader.trim().toLowerCase();
  return /^127\.0\.0\.1(?::\d+)?$/.test(trimmed) || /^localhost(?::\d+)?$/.test(trimmed);
}

function isAllowedOrigin(originHeader, serverPort, hasBearerAuth) {
  if (!originHeader) return true;
  let parsed;
  try { parsed = new URL(originHeader); } catch { return false; }
  if (parsed.protocol !== 'http:') return false;
  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if (!isLoopback) return false;
  if (hasBearerAuth) return true;
  return Number(parsed.port || 80) === serverPort;
}

function extractBearerToken(req) {
  const auth = req.headers.authorization;
  if (!auth || typeof auth !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match ? match[1].trim() : null;
}

function parseUiArgs(args) {
  let port = 4173;
  let openBrowser = true;
  let launcher = false;
  let installShortcut = false;
  let distDir = DEFAULT_WEB_DIST_DIR;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--no-open') {
      openBrowser = false;
    } else if (arg === '--launcher') {
      launcher = true;
    } else if (arg === '--install-shortcut') {
      installShortcut = true;
    } else if (arg === '--port') {
      const val = Number(args[++i]);
      if (!Number.isInteger(val) || val < 0 || val > 65535) {
        throw new Error('Use an integer from 0 to 65535 for --port.');
      }
      port = val;
    } else if (arg === '--dist') {
      const val = args[++i];
      if (!val || !val.trim()) throw new Error('Specify the directory containing the web build after --dist.');
      distDir = path.resolve(val.trim());
    } else {
      throw new Error(`Invalid argument ${arg}. Use crew ui [--port 4173] [--no-open] [--install-shortcut].`);
    }
  }
  return { port, openBrowser, launcher, installShortcut, distDir };
}

function openUrlInBrowser(url) {
  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return;
  }
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [url], { detached: true, stdio: 'ignore' });
  child.unref();
}

async function browseFolderWindows(initialPath, signal) {
  if (process.platform !== 'win32') {
    throw httpError(501, 'Graphical folder picker is not supported on this OS; please enter a path directly.', 'UNSUPPORTED_PLATFORM');
  }
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    'try {',
    '  Add-Type @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class CrewWin32 {',
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
    '}',
    '"@ -ErrorAction SilentlyContinue',
    '} catch {}',
    '[System.Windows.Forms.Application]::EnableVisualStyles()',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
    "$dialog.Description = 'Select Project Folder'",
    '$dialog.UseDescriptionForTitle = $true',
    '$dialog.ShowNewFolderButton = $true',
    "$initDir = [Environment]::GetEnvironmentVariable('CREW_BROWSE_INITIAL')",
    'if ($initDir -and (Test-Path -LiteralPath $initDir -PathType Container)) { $dialog.SelectedPath = $initDir }',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    "$owner.Text = 'Select Project Folder'",
    '$owner.ShowInTaskbar = $true',
    "$owner.FormBorderStyle = 'None'",
    '$owner.Opacity = 0',
    "$owner.StartPosition = 'CenterScreen'",
    '$owner.Size = New-Object System.Drawing.Size(1, 1)',
    '$script:selectedPath = $null',
    '$owner.Add_Shown({',
    '  try { $owner.Activate(); [CrewWin32]::SetForegroundWindow($owner.Handle) | Out-Null } catch {}',
    '  $res = $dialog.ShowDialog($owner)',
    '  if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) {',
    '    $script:selectedPath = $dialog.SelectedPath',
    '  }',
    '  $owner.Close()',
    '})',
    '[System.Windows.Forms.Application]::Run($owner)',
    '$dialog.Dispose()',
    '$owner.Dispose()',
    'if ($script:selectedPath) {',
    '  [Console]::Write($script:selectedPath)',
    '}',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const result = await new Promise(resolve => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-STA', '-EncodedCommand', encoded], {
      cwd: CREW_ROOT,
      env: { ...process.env, CREW_BROWSE_INITIAL: initialPath || '' },
      windowsHide: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let terminating = false;
    let termination = Promise.resolve();
    const terminate = () => {
      if (terminating) return;
      terminating = true;
      termination = killTree(child).catch(() => null);
    };
    const onAbort = () => {
      aborted = true;
      terminate();
    };
    if (signal?.aborted) {
      onAbort();
    } else {
      signal?.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, 180_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    let spawnErr = null;
    child.once('error', err => { spawnErr = err; });
    child.once('close', async code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      await termination;
      resolve({ stdout, stderr, exitCode: code, timedOut, aborted, spawnErr });
    });
  });
  if (result.aborted) return null;
  if (result.spawnErr) throw httpError(500, result.spawnErr.message, 'BROWSE_FAILED');
  if (result.timedOut) throw httpError(408, 'Folder picker timed out.', 'BROWSE_TIMEOUT');
  if (result.exitCode !== 0) {
    throw httpError(500, `Failed to open system folder picker: ${result.stderr.trim() || 'Unknown error'}`, 'BROWSE_FAILED');
  }
  return result.stdout.trim() || null;
}

function getUnsafeBootstrapInfo(dirPath) {
  const resolved = path.resolve(dirPath);
  if (path.parse(resolved).root === resolved) {
    return {
      code: 'DISK_ROOT',
      reason: 'Choose a project folder below the drive root.',
    };
  }
  const home = os.homedir();
  const protectedDirs = [
    home,
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
    path.join(home, 'Downloads'),
    process.env.WINDIR,
    process.env.SystemRoot,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramData,
    CREW_ROOT,
  ].filter(Boolean);
  for (const candidate of protectedDirs) {
    if (sameResolvedPath(resolved, candidate)) {
      return {
        code: 'PROTECTED_DIR',
        reason: 'Choose a dedicated project folder outside the system and Crew installation directories.',
      };
    }
  }
  return null;
}

async function resolveProjectDir(dirPath, { allowNonGit = false } = {}) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) {
    throw httpError(400, 'Enter a valid folder path.', 'INVALID_PATH');
  }
  const candidate = path.resolve(dirPath.trim());
  let stats;
  try { stats = await stat(candidate); }
  catch { throw httpError(400, `Folder not found: ${candidate}`, 'PATH_NOT_FOUND'); }
  if (!stats.isDirectory()) {
    throw httpError(400, `The path is not a folder: ${candidate}`, 'NOT_A_DIRECTORY');
  }
  const topRes = await execute('git', ['rev-parse', '--show-toplevel'], { cwd: candidate, timeoutMs: 15_000 });
  if (topRes.exitCode === 0 && topRes.stdout.trim()) {
    return await realpath(topRes.stdout.trim());
  }
  if (!allowNonGit) {
    throw httpError(400, 'Open this folder for read-only meetings. To run a relay, initialize Git first.', 'NOT_GIT_REPO');
  }
  const resolved = await realpath(candidate);
  const unsafeInfo = getUnsafeBootstrapInfo(resolved);
  if (unsafeInfo) {
    throw httpError(400, unsafeInfo.reason, 'UNSAFE_DIR', { unsafeCode: unsafeInfo.code });
  }
  return resolved;
}

async function resolveGitRoot(dirPath) {
  return resolveProjectDir(dirPath, { allowNonGit: false });
}

async function collectQuickPaths(activeCwd) {
  const home = os.homedir();
  const candidates = [
    activeCwd ? { label: path.basename(activeCwd) || activeCwd, path: activeCwd } : null,
    { label: 'Home', path: home },
    { label: 'Desktop', path: path.join(home, 'Desktop') },
    { label: 'Documents', path: path.join(home, 'Documents') },
  ].filter(Boolean);

  const unique = [];
  for (const item of candidates) {
    if (!unique.some(existing => sameResolvedPath(existing.path, item.path))) {
      unique.push(item);
    }
  }
  const checked = await Promise.all(
    unique.map(async item => {
      try {
        const s = await stat(item.path);
        return s.isDirectory() ? item : null;
      } catch {
        return null;
      }
    }),
  );
  return checked.filter(Boolean);
}

async function listDirectories(rawPath, activeCwd) {
  const quickPaths = await collectQuickPaths(activeCwd);
  let requested = typeof rawPath === 'string' ? rawPath.trim() : '';

  if (!requested) {
    if (process.platform === 'win32') {
      const letters = Array.from({ length: 24 }, (_, idx) => String.fromCharCode(67 + idx));
      const driveHits = await Promise.all(
        letters.map(async letter => {
          const drivePath = `${letter}:\\`;
          try {
            await access(drivePath);
            return {
              name: drivePath,
              path: drivePath,
              isDrive: true,
              isGitRepo: false,
              hasCrewDir: false,
            };
          } catch {
            return null;
          }
        }),
      );
      return {
        path: '',
        parent: null,
        isGitRepo: false,
        hasCrewDir: false,
        quickPaths,
        entries: driveHits.filter(Boolean),
      };
    }
    requested = os.homedir();
  }

  const target = path.resolve(requested);
  let stats;
  try {
    stats = await stat(target);
  } catch {
    throw httpError(400, `Directory not found: ${target}`, 'PATH_NOT_FOUND');
  }
  if (!stats.isDirectory()) {
    throw httpError(400, `Not a directory: ${target}`, 'NOT_A_DIRECTORY');
  }

  const parsedParent = path.dirname(target);
  const parent = parsedParent === target ? (process.platform === 'win32' ? '' : null) : parsedParent;

  let dirents;
  try {
    dirents = await readdir(target, { withFileTypes: true });
  } catch (err) {
    throw httpError(403, `Cannot read directory: ${err?.message || target}`, 'DIR_UNREADABLE');
  }

  const dirNames = dirents
    .filter(d => {
      if (!d.isDirectory()) return false;
      if (d.name.startsWith('$')) return false;
      if (d.name.toLowerCase() === 'system volume information') return false;
      if (d.name === 'node_modules') return false;
      return true;
    })
    .map(d => d.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .slice(0, 200);

  const [[targetIsGit, targetHasCrew], entries] = await Promise.all([
    Promise.all([
      pathExists(path.join(target, '.git')),
      pathExists(path.join(target, '.crew')),
    ]),
    Promise.all(
      dirNames.map(async name => {
        const entryPath = path.join(target, name);
        const [isGitRepo, hasCrewDir] = await Promise.all([
          pathExists(path.join(entryPath, '.git')),
          pathExists(path.join(entryPath, '.crew')),
        ]);
        return { name, path: entryPath, isDrive: false, isGitRepo, hasCrewDir };
      }),
    ),
  ]);

  return {
    path: target,
    parent,
    isGitRepo: targetIsGit,
    hasCrewDir: targetHasCrew,
    quickPaths,
    entries,
  };
}

async function inspectFolder(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) {
    throw httpError(400, 'Enter a folder path.', 'INVALID_PATH');
  }
  const candidate = path.resolve(dirPath.trim());
  let stats;
  try { stats = await stat(candidate); }
  catch {
    return {
      path: candidate,
      exists: false,
      isDir: false,
      isGitRepo: false,
      gitRoot: null,
      hasCommit: false,
      isDirty: false,
      hasCrewDir: false,
      hasTasks: false,
      hasDecisions: false,
      fileCount: 0,
      canBootstrapGit: false,
      unsafeCode: 'PATH_NOT_FOUND',
      unsafeReason: 'Folder not found.',
    };
  }
  if (!stats.isDirectory()) {
    return {
      path: candidate,
      exists: true,
      isDir: false,
      isGitRepo: false,
      gitRoot: null,
      hasCommit: false,
      isDirty: false,
      hasCrewDir: false,
      hasTasks: false,
      hasDecisions: false,
      fileCount: 0,
      canBootstrapGit: false,
      unsafeCode: 'NOT_A_DIRECTORY',
      unsafeReason: 'Select a folder.',
    };
  }
  const resolved = await realpath(candidate);
  let fileCount = 0;
  try {
    const entries = await readdir(resolved);
    fileCount = entries.filter(name => name !== '.git').length;
  } catch { /* ignore unreadable child count */ }

  const topRes = await execute('git', ['rev-parse', '--show-toplevel'], { cwd: resolved, timeoutMs: 15_000 });
  if (topRes.exitCode !== 0 || !topRes.stdout.trim()) {
    const unsafeInfo = getUnsafeBootstrapInfo(resolved);
    return {
      path: resolved,
      exists: true,
      isDir: true,
      isGitRepo: false,
      gitRoot: null,
      hasCommit: false,
      isDirty: false,
      hasCrewDir: await pathExists(path.join(resolved, '.crew')),
      hasTasks: false,
      hasDecisions: await pathExists(path.join(resolved, 'DECISIONS.md')),
      fileCount,
      canBootstrapGit: !unsafeInfo,
      unsafeCode: unsafeInfo?.code ?? null,
      unsafeReason: unsafeInfo?.reason ?? null,
    };
  }
  const gitRoot = await realpath(topRes.stdout.trim());
  const [headRes, statusRes, hasTasksDir, hasCrewDir, hasDecisions] = await Promise.all([
    execute('git', ['rev-parse', 'HEAD'], { cwd: gitRoot, timeoutMs: 15_000 }),
    execute('git', ['status', '--porcelain=v1'], { cwd: gitRoot, timeoutMs: 15_000 }),
    pathExists(path.join(gitRoot, '.crew', 'tasks')),
    pathExists(path.join(gitRoot, '.crew')),
    pathExists(path.join(gitRoot, 'DECISIONS.md')),
  ]);
  let hasTasks = false;
  if (hasTasksDir) {
    try {
      const files = await readdir(path.join(gitRoot, '.crew', 'tasks'));
      hasTasks = files.some(name => name.endsWith('.yaml'));
    } catch { /* ignore */ }
  }
  return {
    path: resolved,
    exists: true,
    isDir: true,
    isGitRepo: true,
    gitRoot,
    hasCommit: headRes.exitCode === 0,
    isDirty: statusRes.exitCode === 0 && Boolean(statusRes.stdout.trim()),
    hasCrewDir,
    hasTasks,
    hasDecisions,
    fileCount,
    canBootstrapGit: false,
    unsafeCode: null,
    unsafeReason: null,
  };
}

async function collectEnvironment(activeCwd, recentProjects = []) {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const [gitProbe, toolProbes, defaultModels, connections] = await Promise.all([
    execute('git', ['--version'], { timeoutMs: 10_000 }),
    Promise.all(['claude', 'codex', 'agy', 'grok'].map(async tool => {
      try {
        const probe = await getAdapter(tool).probe();
        return { tool, ...probe };
      } catch (error) {
        return { tool, installed: false, version: null, error: error.message };
      }
    })),
    detectCliDefaultModels({ cwd: activeCwd, recentProjects }),
    detectToolConnections({ cwd: activeCwd }),
  ]);
  const tools = toolProbes.map(item => ({
    ...item,
    connection: connections[item.tool] ?? null,
  }));
  let playwright = false;
  const resolvePaths = activeCwd
    ? [activeCwd, path.dirname(fileURLToPath(import.meta.url))]
    : [path.dirname(fileURLToPath(import.meta.url))];
  try { require.resolve('playwright', { paths: resolvePaths }); playwright = true; } catch { /* optional */ }

  return {
    node: { ok: nodeMajor >= 20, version: process.version },
    git: {
      ok: gitProbe.exitCode === 0 && !gitProbe.timedOut,
      version: gitProbe.exitCode === 0 ? gitProbe.stdout.trim() : null,
    },
    tools,
    defaultModels,
    playwright,
    agyTransport: 'acp',
    agyAuthMode: detectAuthMode(process.env),
    proxyEnvWarnings: detectProxyEnvWarnings(process.env),
  };
}

async function probeGitMetaFast(dir) {
  const statusRes = await execute('git', ['status', '--porcelain=v2', '--branch'], {
    cwd: dir,
    timeoutMs: 10_000,
  });
  if (statusRes.exitCode !== 0) {
    return { isGitRepo: false, branch: null, hasCommit: false, isDirty: false };
  }
  let branch = null;
  let hasCommit = false;
  let isDirty = false;
  for (const rawLine of statusRes.stdout.split(/\r?\n/)) {
    if (!rawLine) continue;
    if (rawLine.startsWith('# branch.oid ')) {
      const oid = rawLine.slice('# branch.oid '.length).trim();
      hasCommit = Boolean(oid && oid !== '(initial)');
    } else if (rawLine.startsWith('# branch.head ')) {
      const head = rawLine.slice('# branch.head '.length).trim();
      branch = head && head !== '(detached)' ? head : null;
    } else if (!rawLine.startsWith('#')) {
      isDirty = true;
    }
  }
  return { isGitRepo: true, branch, hasCommit, isDirty };
}

function buildLlmsGuide(origin) {
  return [
    '# crew Local Multi-Model Workbench — Browser Agent Guide',
    '',
    `Base URL: ${origin}`,
    `Agent Orchestration Console (flat, zero-modal): ${origin}/agent`,
    `Open specific folder directly: ${origin}/agent?cwd=D%3A%5Cpath%5Cto%5Cproject`,
    '',
    '## Quick Operating Rules for Any Browser Agent',
    '1. Visit /agent directly — no login or random token URL is required on localhost.',
    '2. Check the top Status Lamp ([data-crew-status]):',
    '   - idle / done: ready for input or reading results.',
    '   - partial: read completed answers and check failed participants and summary status before retrying.',
    '   - running: wait and refresh (do not resubmit).',
    '   - waiting_approval: inspect the preview and ask the user before approving or requesting changes.',
    '3. Select models (claude, codex, agy, grok). Enable Conductor Mode (noSummary) when you will synthesize answers yourself.',
    '4. Read all answers in one screen or toggle the structured JSON snapshot (#crew-agent-snapshot).',
    '5. Never trigger OS native file/folder dialogs — type local paths in the plain text inputs.',
    '',
    '## Optional Same-Origin JavaScript Bridge (window.crew)',
    '- await window.crew.getState() -> structured JSON snapshot of project, models, active jobs, latest meeting & relay',
    '- await window.crew.openProject(dirPath)',
    '- await window.crew.ask({ question, models: ["claude", "codex", "grok"], noSummary: true, wait: true })',
    '- await window.crew.followUp({ question, to: "codex", noSummary: true, wait: true })',
    '- await window.crew.decide({ adopt: "claude-claude-opus-5-5", title: "Decision title" })',
    '- await window.crew.startRelay({ goal, designer: "claude", builder: "codex", reviewer: "grok" })',
    '- await window.crew.approveRun(runId) / await window.crew.reviseRun(runId, note)',
    '',
  ].join('\n');
}

export async function startUiServer({
  cwd = null,
  port = 4173,
  distDir = DEFAULT_WEB_DIST_DIR,
  token = null,
  allowEmptyProject = false,
  fallbackPort = false,
  persistState = false,
  registerInstance = false,
  stateDir,
  runtimeOverrides = {},
} = {}) {
  const store = createStateStore(stateDir);
  const resolvedToken = token
    ?? (persistState ? await store.loadOrCreateToken() : randomBytes(24).toString('hex'));
  let activeCwd = null;

  if (!allowEmptyProject) {
    await assertProjectRoot(cwd);
    activeCwd = await realpath(cwd);
  } else if (cwd) {
    try {
      activeCwd = await resolveProjectDir(cwd, { allowNonGit: true });
    } catch {
      activeCwd = null;
    }
  }

  if (allowEmptyProject && !activeCwd && persistState) {
    const saved = await store.loadRecent();
    const candidates = [saved.current, ...saved.recent.map(item => item.cwd)].filter(Boolean);
    for (const candidate of candidates) {
      try {
        const s = await stat(path.resolve(candidate));
        if (s.isDirectory()) {
          activeCwd = await realpath(path.resolve(candidate));
          break;
        }
      } catch { /* skip removed or moved directories */ }
    }
  }

  if (persistState && activeCwd) {
    await store.recordProject(activeCwd);
  }

  const sse = createSseHub();
  const jobs = createJobManager(sse);
  const getCwd = () => activeCwd;
  const getRecentProjects = async () => (persistState
    ? (await store.loadRecent()).recent
    : activeCwd
      ? [{ cwd: activeCwd, name: path.basename(activeCwd), lastOpenedAt: new Date().toISOString() }]
      : []);
  const getPreferences = () => store.loadPreferences();
  const meetingRoutes = createMeetingRoutes({ getCwd, getPreferences, jobs, sse, runtimeOverrides });
  const runRoutes = createRunRoutes({
    getCwd,
    getPreferences,
    getEnvironmentCached,
    jobs,
    sse,
    applyMeetingConfig: meetingRoutes.applyMeetingConfig,
    runtimeOverrides,
  });

  let gitMetaCache = { cwd: null, at: 0, value: null };
  const GIT_META_TTL_MS = 3_000;
  function invalidateGitMetaCache() {
    gitMetaCache = { cwd: null, at: 0, value: null };
  }

  let envCache = null;
  const ENV_CACHE_TTL_MS = 5 * 60_000;
  async function getEnvironmentCached({ forceRefresh = false, cwd = activeCwd } = {}) {
    if (cwd !== activeCwd) throw httpError(409, 'The active project has changed. Refresh the view.', 'PROJECT_CHANGED');
    if (!forceRefresh && envCache?.cwd === cwd) {
      if (envCache.inflight) return envCache.inflight;
      if (Date.now() - envCache.at < ENV_CACHE_TTL_MS) return envCache.value;
    }
    // Swapping the whole entry keeps in-flight probes from relabelling another project's results.
    const entry = { cwd, at: 0, value: null, inflight: null };
    if (forceRefresh) invalidateCliDefaultModelsCache();
    envCache = entry;
    entry.inflight = (async () => {
      const probe = runtimeOverrides.collectEnvironment ?? collectEnvironment;
      const result = await probe(cwd, await getRecentProjects());
      if (cwd !== activeCwd) throw httpError(409, 'The active project has changed. Refresh the view.', 'PROJECT_CHANGED');
      if (envCache !== entry) return getEnvironmentCached({ cwd });
      entry.at = Date.now();
      entry.value = { ...result, cwd, crewRoot: CREW_ROOT, checkedAt: new Date(entry.at).toISOString() };
      return entry.value;
    })().finally(() => { entry.inflight = null; });
    return entry.inflight;
  }

  let listeningPort = port;
  const serveStatic = createStaticHandler(distDir, {
    getHtmlHeaders(req) {
      const headers = {
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "frame-ancestors 'none'",
      };
      if (isAllowedLoopbackHost(req.headers.host) && isAllowedOrigin(req.headers.origin, listeningPort, false)) {
        headers['Set-Cookie'] = `${SESSION_COOKIE}=${encodeURIComponent(resolvedToken)}; HttpOnly; SameSite=Strict; Path=/`;
      }
      return headers;
    },
  });

  async function buildMeta(cwd = activeCwd) {
    let branch = null;
    let isGitRepo = false;
    let hasDecisions = false;
    let hasCrewDir = false;
    let hasCommit = false;
    let isDirty = false;
    if (cwd) {
      const now = Date.now();
      const cachedGit =
        gitMetaCache.cwd === cwd && gitMetaCache.value && now - gitMetaCache.at < GIT_META_TTL_MS
          ? gitMetaCache.value
          : null;
      const [decExists, crewExists, gitInfo] = await Promise.all([
        pathExists(path.join(cwd, 'DECISIONS.md')),
        pathExists(path.join(cwd, '.crew')),
        cachedGit ? Promise.resolve(cachedGit) : probeGitMetaFast(cwd),
      ]);
      if (!cachedGit && activeCwd === cwd) {
        gitMetaCache = { cwd, at: Date.now(), value: gitInfo };
      }
      hasDecisions = decExists;
      hasCrewDir = crewExists;
      isGitRepo = gitInfo.isGitRepo;
      branch = gitInfo.branch;
      hasCommit = gitInfo.hasCommit;
      isDirty = gitInfo.isDirty;
    }
    const recentProjects = await getRecentProjects();
    const [defaultModels, preferences, service] = await Promise.all([
      envCache?.cwd === cwd && envCache.value && Date.now() - envCache.at < ENV_CACHE_TTL_MS
        ? envCache.value.defaultModels
        : (runtimeOverrides.detectCliDefaultModels ?? detectCliDefaultModels)({ cwd, recentProjects }),
      store.loadPreferences(),
      getAutoStartStatus(),
    ]);
    if (activeCwd !== cwd) throw httpError(409, 'The active project has changed. Refresh the view.', 'PROJECT_CHANGED');
    return {
      hasProject: Boolean(cwd),
      projectName: cwd ? path.basename(cwd) : null,
      cwd,
      isGitRepo,
      branch,
      hasDecisions,
      hasCrewDir,
      hasCommit,
      isDirty,
      recentProjects,
      defaultModels,
      preferences,
      service,
      activeJobs: jobs.list().filter(job => job.status === 'running'),
    };
  }

  async function buildBootstrap(query = null) {
    const [meta, meetingsRes, runs] = await Promise.all([
      buildMeta(),
      activeCwd ? meetingRoutes.listForDirDetailed(activeCwd) : Promise.resolve({ meetings: [], corruptMeetings: [] }),
      activeCwd ? runRoutes.listForDir(activeCwd) : Promise.resolve([]),
    ]);
    const jobsList = jobs.list();
    let selected = null;
    let meetingDetail = null;
    let runDetail = null;

    if (meta.hasProject) {
      const reqKind = query?.get('kind');
      const reqId = query?.get('id');
      if (reqKind === 'meeting' && reqId && meetingsRes.meetings.some(m => m.meetingId === reqId)) {
        selected = { kind: 'meeting', id: reqId };
      } else if (reqKind === 'run' && reqId && runs.some(r => r.runId === reqId)) {
        selected = { kind: 'run', id: reqId };
      } else {
        const latestMeeting = meetingsRes.meetings[0];
        const latestRun = runs[0];
        if (latestMeeting && latestRun) {
          selected = Date.parse(latestMeeting.updatedAt) >= Date.parse(latestRun.updatedAt)
            ? { kind: 'meeting', id: latestMeeting.meetingId }
            : { kind: 'run', id: latestRun.runId };
        } else if (latestMeeting) {
          selected = { kind: 'meeting', id: latestMeeting.meetingId };
        } else if (latestRun) {
          selected = { kind: 'run', id: latestRun.runId };
        }
      }
      if (selected?.kind === 'meeting') {
        try { meetingDetail = await meetingRoutes.getMeetingDetail(selected.id); } catch { /* ignore */ }
      } else if (selected?.kind === 'run') {
        try { runDetail = await runRoutes.getRunDetail(selected.id); } catch { /* ignore */ }
      }
    }

    return {
      meta,
      meetings: meetingsRes.meetings,
      corruptMeetings: meetingsRes.corruptMeetings,
      runs,
      jobs: jobsList,
      selected,
      meetingDetail,
      runDetail,
    };
  }

  async function buildAgentSnapshot(query = null) {
    const [meta, meetingsRes, runs, envInfo] = await Promise.all([
      buildMeta(),
      activeCwd ? meetingRoutes.listForDirDetailed(activeCwd) : Promise.resolve({ meetings: [], corruptMeetings: [] }),
      activeCwd ? runRoutes.listForDir(activeCwd) : Promise.resolve([]),
      getEnvironmentCached().catch(() => null),
    ]);
    const activeJobs = jobs.list().filter(j => j.status === 'running');
    const reqMeetingId = query?.get('meetingId') || meetingsRes.meetings[0]?.meetingId || null;
    const reqRunId = query?.get('runId') || runs[0]?.runId || null;

    let latestMeeting = null;
    if (activeCwd && reqMeetingId) {
      try {
        const detail = await meetingRoutes.getMeetingDetail(reqMeetingId);
        const latestRound = detail.meeting.rounds.at(-1) ?? null;
        latestMeeting = {
          meetingId: detail.meeting.meetingId,
          title: detail.meeting.title,
          participants: detail.meeting.participants,
          summarizer: detail.meeting.summarizer,
          roundCount: detail.meeting.rounds.length,
          decisions: detail.meeting.decisions,
          activeJobId: detail.activeJobId,
          latestRound: latestRound
            ? {
                n: latestRound.n,
                status: latestRound.status,
                noSummary: Boolean(latestRound.noSummary),
                question: detail.roundQuestions[latestRound.n] ?? '',
                to: latestRound.to,
                answers: latestRound.to.map(pid => ({
                  id: pid,
                  status: latestRound.answers?.[pid]?.status ?? 'pending',
                  durationMs: latestRound.answers?.[pid]?.durationMs ?? null,
                  error: latestRound.answers?.[pid]?.error ?? null,
                  text: detail.roundAnswers?.[latestRound.n]?.[pid] ?? null,
                })),
                ...roundProgress(latestRound),
                summary: detail.roundSummaries?.[latestRound.n] ?? null,
              }
            : null,
        };
      } catch { /* ignore */ }
    }

    let latestRun = null;
    if (activeCwd && reqRunId) {
      try {
        const detail = await runRoutes.getRunDetail(reqRunId);
        const lastRoundNum = detail.state.rounds.at(-1)?.n ?? detail.state.round;
        const lastArtifacts = detail.roundArtifacts?.[lastRoundNum] ?? null;
        const [designPreview, reviewPreview, diffPreview] = await Promise.all([
          detail.hasDesign ? runRoutes.readRunTextFile(reqRunId, 'design.md', 24_000) : Promise.resolve(null),
          lastArtifacts?.reviewPath ? runRoutes.readRunTextFile(reqRunId, lastArtifacts.reviewPath, 16_000) : Promise.resolve(null),
          lastArtifacts?.diffPath ? runRoutes.readRunTextFile(reqRunId, lastArtifacts.diffPath, 16_000) : Promise.resolve(null),
        ]);
        latestRun = {
          runId: detail.state.runId,
          title: detail.state.title || detail.state.task,
          goal: detail.taskSheet?.goal ?? '',
          roles: detail.taskSheet?.roles ?? null,
          status: detail.state.status,
          approvalStage: detail.state.approvalStage ?? null,
          stopReason: detail.state.stopReason ?? null,
          round: detail.state.round,
          nextStep: detail.state.nextStep,
          branch: detail.state.branch,
          originalBranch: detail.state.originalBranch ?? null,
          mergedAt: detail.state.mergedAt ?? null,
          activeJobId: detail.activeJobId,
          hasDesign: detail.hasDesign,
          hasReport: detail.hasReport,
          designPreview,
          reviewPreview,
          diffPreview,
        };
      } catch { /* ignore */ }
    }

    if (activeCwd !== meta.cwd) throw httpError(409, 'The active project has changed. Refresh the view.', 'PROJECT_CHANGED');
    const round = latestMeeting?.latestRound;
    const meetingSelected = Boolean(query?.get('meetingId')) && !query?.get('runId');
    const runSelected = Boolean(query?.get('runId')) && !query?.get('meetingId');
    const showMeeting = round && !runSelected && (meetingSelected || !latestRun ||
      Date.parse(meetingsRes.meetings[0]?.updatedAt) >= Date.parse(runs[0]?.updatedAt));
    let status = 'idle';
    let statusDetail = 'Ready for instructions';
    if (activeJobs.length > 0) {
      status = 'running';
      statusDetail = activeJobs[0].logs.at(-1)?.line || 'A task is running';
    } else if (!meetingSelected && latestRun?.status === 'waiting_approval') {
      status = 'waiting_approval';
      statusDetail = latestRun.approvalStage === 'review' ? 'Review the relay changes' : 'Review the proposed design';
    } else if (showMeeting) {
      if (round.status === 'running') {
        status = 'running';
        statusDetail = `Round ${round.n} is in progress`;
      } else if (round.status === 'interrupted' || round.status === 'failed') {
        status = 'error';
        statusDetail = round.status === 'interrupted' ? 'Round interrupted. Retry unfinished answers.' : 'No participants answered.';
      } else if (round.partial) {
        status = 'partial';
        statusDetail = `${round.answeredCount} of ${round.participantCount} answered` +
          (!round.noSummary && round.summaryStatus !== 'ok' ? ' · Summary unavailable' : '');
      } else if (round.status === 'done') {
        status = 'done';
        statusDetail = `Round ${round.n} complete · ${round.answeredCount} of ${round.participantCount} answered`;
      }
    } else if (latestRun?.status === 'running') {
      status = 'running';
      statusDetail = 'Relay in progress';
    } else if (latestRun?.status === 'error' || latestRun?.status === 'stopped') {
      status = 'error';
      statusDetail = latestRun.stopReason === 'interrupted' ? 'Relay interrupted. Resume from the last checkpoint.' : 'Relay stopped';
    } else if (latestRun?.status === 'approved') {
      status = 'done';
      statusDetail = 'Relay approved';
    }

    const availableActions = ['open_project', 'ask_models'];
    if (round && !latestMeeting.activeJobId && !['running', 'interrupted'].includes(round.status)) {
      availableActions.push('follow_up', 'write_decision');
      if (round.answeredCount) availableActions.push('resummarize');
    }
    if (meta.isGitRepo) availableActions.push('start_relay');
    if (latestRun?.status === 'waiting_approval') {
      if (meta.preferences?.agentAutoApproveDesign !== false) {
        availableActions.push('approve_run', 'revise_run');
      }
    }
    if (latestRun?.status === 'approved' && !latestRun.mergedAt && meta.preferences?.agentAllowMerge) {
      availableActions.push('merge_run');
    }

    return {
      status,
      statusDetail,
      timestamp: new Date().toISOString(),
      project: meta.hasProject
        ? {
            cwd: meta.cwd,
            name: meta.projectName,
            isGitRepo: meta.isGitRepo,
            branch: meta.branch,
            isDirty: meta.isDirty,
          }
        : null,
      recentProjects: meta.recentProjects,
      preferences: meta.preferences,
      service: meta.service,
      tools: (envInfo?.tools ?? []).map(item => ({
        tool: item.tool,
        installed: item.installed,
        version: item.version,
        defaultModel: meta.defaultModels?.[item.tool]?.model ?? null,
      })),
      activeJobs: activeJobs.map(j => ({
        jobId: j.jobId,
        kind: j.kind,
        targetId: j.targetId,
        startedAt: j.startedAt,
        lastLog: j.logs.at(-1)?.line ?? null,
      })),
      meetings: meetingsRes.meetings.slice(0, 15).map(m => ({
        meetingId: m.meetingId,
        title: m.title,
        roundCount: m.roundCount,
        status: m.status,
        answeredCount: m.answeredCount,
        participantCount: m.participantCount,
        partial: m.partial,
        summaryStatus: m.summaryStatus,
        updatedAt: m.updatedAt,
      })),
      runs: runs.slice(0, 15).map(r => ({
        runId: r.runId,
        title: r.title || r.task,
        status: r.status,
        approvalStage: r.approvalStage,
        round: r.round,
        branch: r.branch,
        updatedAt: r.updatedAt,
      })),
      latestMeeting,
      latestRun,
      availableActions,
    };
  }

  function ensureNoActiveJobs(message) {
    if (jobs.list().some(job => job.status === 'running')) {
      throw httpError(409, message, 'JOB_CONFLICT');
    }
  }

  let closed = false;
  let server;

  async function close() {
    if (closed) return;
    closed = true;
    await jobs.cancelAll();
    sse.closeAll();
    if (registerInstance) {
      await store.clearInstance(process.pid).catch(() => {});
    }
    const closedPromise = new Promise(resolve => server.close(() => resolve()));
    server.closeAllConnections?.();
    await closedPromise;
  }

  server = http.createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url || '/', `http://127.0.0.1:${listeningPort}`);
      const pathname = requestUrl.pathname;
      const method = (req.method || 'GET').toUpperCase();

      if (pathname === '/llms.txt' && (method === 'GET' || method === 'HEAD')) {
        const text = buildLlmsGuide(`http://127.0.0.1:${listeningPort}`);
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(method === 'HEAD' ? undefined : text);
        return;
      }

      if (!pathname.startsWith('/api/')) {
        if (method !== 'GET' && method !== 'HEAD') {
          return sendError(res, 405, 'Unsupported request method.', 'METHOD_NOT_ALLOWED');
        }
        return await serveStatic(req, res, pathname);
      }

      if (!isAllowedLoopbackHost(req.headers.host)) {
        return sendError(res, 403, 'Only local requests are allowed.', 'FORBIDDEN_HOST');
      }

      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, { ok: true, app: 'crew-ui', pid: process.pid });
      }

      const bearerToken = extractBearerToken(req);
      const hasBearerAuth = safeEqual(bearerToken, resolvedToken);
      if (!isAllowedOrigin(req.headers.origin, listeningPort, hasBearerAuth)) {
        return sendError(res, 403, 'Cross-origin requests are blocked.', 'FORBIDDEN_ORIGIN');
      }

      if (pathname === '/api/auth/session' && method === 'POST') {
        const body = await readJsonBody(req);
        if (!safeEqual(body.token, resolvedToken)) {
          return sendError(res, 401, 'Invalid access token.', 'UNAUTHORIZED');
        }
        return sendJson(res, 200, { ok: true }, {
          'Set-Cookie': `${SESSION_COOKIE}=${encodeURIComponent(resolvedToken)}; HttpOnly; SameSite=Strict; Path=/`,
        });
      }

      const cookies = parseCookies(req);
      const cookieOk = safeEqual(cookies[SESSION_COOKIE], resolvedToken);
      const queryTokenOk = pathname === '/api/events' && safeEqual(requestUrl.searchParams.get('token'), resolvedToken);
      if (!hasBearerAuth && !cookieOk && !queryTokenOk) {
        return sendError(res, 401, 'Reopen the workbench from the launcher to reconnect.', 'UNAUTHORIZED');
      }

      const isAgentActor = String(req.headers['x-crew-actor'] || '').trim().toLowerCase() === 'agent';

      if (pathname === '/api/bootstrap' && method === 'GET') {
        return sendJson(res, 200, await buildBootstrap(requestUrl.searchParams));
      }
      if (pathname === '/api/agent/snapshot' && method === 'GET') {
        return sendJson(res, 200, await buildAgentSnapshot(requestUrl.searchParams));
      }
      if (pathname === '/api/service/autostart' && method === 'GET') {
        return sendJson(res, 200, await getAutoStartStatus());
      }
      if (pathname === '/api/service/autostart' && method === 'POST') {
        const body = await readJsonBody(req);
        if (typeof body.enabled !== 'boolean') {
          throw httpError(400, 'The enabled field must be true or false.', 'INVALID_AUTOSTART');
        }
        const status = await setAutoStartEnabled(body.enabled);
        const preferences = await store.savePreferences({ autoStartPrompted: true });
        sse.broadcast('project.changed', {
          cwd: activeCwd,
          projectName: activeCwd ? path.basename(activeCwd) : null,
          reason: 'service-autostart',
        });
        return sendJson(res, 200, { ok: true, service: status, preferences });
      }
      if (pathname === '/api/meta' && method === 'GET') {
        return sendJson(res, 200, await buildMeta());
      }
      if (pathname === '/api/projects/overview' && method === 'GET') {
        const excludeCurrent = requestUrl.searchParams.get('excludeCurrent') === '1';
        const recent = await getRecentProjects();
        const dirs = [];
        const seen = new Set();
        const activeKey = activeCwd
          ? activeCwd.trim().replace(/[\\/]+$/, '').toLowerCase()
          : '';
        const addDir = (dir, name) => {
          if (!dir) return;
          const key = dir.trim().replace(/[\\/]+$/, '').toLowerCase();
          if (!key || seen.has(key)) return;
          if (excludeCurrent && activeKey && key === activeKey) return;
          seen.add(key);
          dirs.push({ cwd: dir, name: name || path.basename(dir) });
        };
        if (activeCwd && !excludeCurrent) addDir(activeCwd, path.basename(activeCwd));
        for (const p of recent) addDir(p.cwd, p.name);
        const projects = await Promise.all(dirs.map(async ({ cwd: dir, name }) => {
          const [branch, meetings, runs] = await Promise.all([
            currentBranch(dir).catch(() => null),
            meetingRoutes.listForDir(dir),
            runRoutes.listForDir(dir),
          ]);
          return { cwd: dir, name, branch, meetings, runs };
        }));
        return sendJson(res, 200, { projects });
      }
      if (pathname === '/api/env' && method === 'GET') {
        const forceRefresh = requestUrl.searchParams.get('refresh') === '1';
        return sendJson(res, 200, await getEnvironmentCached({ forceRefresh }));
      }

      if (pathname === '/api/project/browse' && method === 'POST') {
        const body = await readJsonBody(req);
        const controller = new AbortController();
        const onResClose = () => {
          if (!res.writableFinished) controller.abort();
        };
        res.on('close', onResClose);
        try {
          const browseFn = runtimeOverrides.browseFolder ?? browseFolderWindows;
          const initial =
            typeof body.initialPath === 'string' && body.initialPath.trim()
              ? body.initialPath.trim()
              : (activeCwd ?? '');
          const selected = await browseFn(initial, controller.signal);
          if (controller.signal.aborted || res.writableEnded) return;
          return sendJson(res, 200, { cancelled: !selected, path: selected || null });
        } finally {
          res.off('close', onResClose);
        }
      }

      if (pathname === '/api/project/list-dirs' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await listDirectories(body.path, activeCwd));
      }

      if (pathname === '/api/project/inspect' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await inspectFolder(body.path));
      }

      if (pathname === '/api/project/select' && method === 'POST') {
        ensureNoActiveJobs('Finish or stop the active task before switching projects.');
        const body = await readJsonBody(req);
        const rootDir = await resolveProjectDir(body.path, { allowNonGit: Boolean(body.allowNonGit) });
        activeCwd = rootDir;
        invalidateGitMetaCache();
        if (persistState) await store.recordProject(activeCwd);
        sse.broadcast('project.changed', { cwd: activeCwd, projectName: path.basename(activeCwd), reason: 'select' });
        return sendJson(res, 200, await buildMeta());
      }

      if (pathname === '/api/project/bootstrap' && method === 'POST') {
        ensureNoActiveJobs('Finish or stop the active task before initializing a project.');
        const body = await readJsonBody(req);
        const info = await inspectFolder(body.path);
        if (!info.exists || !info.isDir) {
          throw httpError(400, info.unsafeReason || 'Choose an existing folder.', info.unsafeCode || 'INVALID_PATH');
        }
        if (info.isGitRepo) {
          throw httpError(400, 'Open this existing Git repository directly.', 'ALREADY_GIT_REPO');
        }
        if (!info.canBootstrapGit) {
          throw httpError(400, info.unsafeReason || 'Select a different folder to initialize Git.', 'UNSAFE_DIR', {
            unsafeCode: info.unsafeCode ?? null,
          });
        }
        let gitInit = await execute('git', ['init', '-b', 'main'], { cwd: info.path, timeoutMs: 15_000 });
        if (gitInit.exitCode !== 0) {
          gitInit = await execute('git', ['init'], { cwd: info.path, timeoutMs: 15_000 });
        }
        if (gitInit.exitCode !== 0) {
          throw httpError(500, `Git initialization failed: ${gitInit.stderr.trim() || gitInit.error || 'Unknown error'}`, 'GIT_INIT_FAILED');
        }
        const rootDir = await realpath(info.path);
        const { initProject } = await import('../cli.js');
        const logs = [];
        await initProject(rootDir, line => logs.push(String(line)), { seedMeeting: false });
        await commitCrewFiles(rootDir, 'crew: setup');
        const wt = await inspectWorktree(rootDir);
        if (!wt.hasCommit) {
          await createInitialCommit(rootDir, 'chore: initial commit');
        }
        activeCwd = rootDir;
        invalidateGitMetaCache();
        if (persistState) await store.recordProject(activeCwd);
        sse.broadcast('project.changed', { cwd: activeCwd, projectName: path.basename(activeCwd), reason: 'bootstrap' });
        return sendJson(res, 200, { ok: true, meta: await buildMeta(), logs });
      }

      if (pathname === '/api/project/init' && method === 'POST') {
        if (!activeCwd) {
          throw httpError(400, 'Select a project folder.', 'NO_PROJECT');
        }
        const { initProject } = await import('../cli.js');
        const logs = [];
        await initProject(activeCwd, line => logs.push(String(line)), { seedMeeting: false });
        invalidateGitMetaCache();
        sse.broadcast('project.changed', { cwd: activeCwd, projectName: path.basename(activeCwd), reason: 'init' });
        return sendJson(res, 200, { ok: true, meta: await buildMeta(), logs });
      }

      if (pathname === '/api/project/git-prepare' && method === 'POST') {
        ensureNoActiveJobs('Finish or stop the active task before preparing Git.');
        if (!activeCwd) {
          throw httpError(400, 'Select a Git project.', 'NO_PROJECT');
        }
        const body = await readJsonBody(req);
        const action = typeof body.action === 'string' ? body.action.trim() : '';
        const message = typeof body.message === 'string' && body.message.trim() ? body.message.trim() : undefined;
        let result;
        if (action === 'commit-crew') {
          result = await commitCrewFiles(activeCwd, message ?? 'crew: setup');
        } else if (action === 'initial-commit') {
          result = await createInitialCommit(activeCwd, message ?? 'chore: initial commit');
        } else if (action === 'stash') {
          const wtBeforeStash = await inspectWorktree(activeCwd);
          if (wtBeforeStash.hasCommit && wtBeforeStash.crewFiles.length > 0) {
            await commitCrewFiles(activeCwd, 'crew: setup');
          }
          result = await stashUserChanges(activeCwd, message);
        } else {
          throw httpError(400, 'Choose a valid Git preparation action.', 'INVALID_ACTION');
        }
        invalidateGitMetaCache();
        sse.broadcast('project.changed', { cwd: activeCwd, projectName: path.basename(activeCwd), reason: 'git-prepare' });
        return sendJson(res, 200, { ok: true, meta: await buildMeta(), result });
      }

      if (pathname === '/api/project/switch-branch' && method === 'POST') {
        ensureNoActiveJobs('Finish or stop the active task before switching branches.');
        if (!activeCwd) {
          throw httpError(400, 'Select a Git project.', 'NO_PROJECT');
        }
        const curBranch = await currentBranch(activeCwd).catch(() => null);
        const projectRuns = await listRuns(activeCwd);
        const blockingRun = projectRuns.find(({ state }) => {
          const isolated = Boolean(state.worktreePath);
          if (isolated && (!curBranch || state.branch !== curBranch)) return false;
          return (
            state.status === 'running' ||
            state.status === 'waiting_approval' ||
            (curBranch && state.branch === curBranch && state.status === 'stopped' && state.stopReason !== 'abandoned')
          );
        });
        if (blockingRun) {
          throw httpError(
            409,
            'This relay is still active. Crew will return to the original branch when it finishes.',
            'RELAY_IN_PROGRESS',
            { runId: blockingRun.state.runId, branch: blockingRun.state.branch, status: blockingRun.state.status },
          );
        }
        const body = await readJsonBody(req);
        const targetBranch = typeof body.branch === 'string' ? body.branch.trim() : '';
        if (!targetBranch) {
          throw httpError(400, 'Enter a target branch.', 'INVALID_BRANCH');
        }
        await switchBranch(activeCwd, targetBranch);
        invalidateGitMetaCache();
        sse.broadcast('project.changed', { cwd: activeCwd, projectName: path.basename(activeCwd), reason: 'switch-branch' });
        return sendJson(res, 200, { ok: true, meta: await buildMeta() });
      }

      if (pathname === '/api/config/meeting' && method === 'POST') {
        return await meetingRoutes.handleSaveMeetingConfig(req, res);
      }
      if (pathname === '/api/config/preferences' && method === 'GET') {
        return sendJson(res, 200, { preferences: await store.loadPreferences() });
      }
      if (pathname === '/api/config/preferences' && method === 'POST') {
        const body = await readJsonBody(req);
        const boolKeys = [
          'webSearch',
          'autoStartPrompted',
          'agentAutoApproveDesign',
          'agentAllowMerge',
          'agentDefaultConductorMode',
        ];
        const patch = {};
        for (const key of boolKeys) {
          if (body[key] !== undefined) {
            if (typeof body[key] !== 'boolean') {
              throw httpError(400, `${key} must be true or false.`, 'INVALID_PREFERENCES');
            }
            patch[key] = body[key];
          }
        }
        const preferences = await store.savePreferences(patch);
        sse.broadcast('project.changed', {
          cwd: activeCwd,
          projectName: activeCwd ? path.basename(activeCwd) : null,
          reason: 'preferences',
        });
        return sendJson(res, 200, { ok: true, preferences });
      }

      if (pathname === '/api/server/shutdown' && method === 'POST') {
        const body = await readJsonBody(req);
        const running = jobs.list().filter(job => job.status === 'running');
        if (running.length > 0 && !body.force) {
          throw httpError(409, 'Tasks are still running. Confirm to cancel them and stop the service.', 'JOBS_RUNNING');
        }
        sendJson(res, 200, { ok: true });
        setTimeout(() => { void close(); }, 150).unref();
        return;
      }

      if (pathname === '/api/events' && method === 'GET') {
        return sse.addClient(req, res);
      }
      if (pathname === '/api/jobs' && method === 'GET') {
        return sendJson(res, 200, { jobs: jobs.list() });
      }
      let match = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
      if (match && method === 'GET') {
        const job = jobs.get(decodeURIComponent(match[1]));
        if (!job) throw httpError(404, 'Job not found.', 'JOB_NOT_FOUND');
        return sendJson(res, 200, { job });
      }
      match = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(pathname);
      if (match && method === 'POST') {
        const result = await jobs.cancel(decodeURIComponent(match[1]));
        return sendJson(res, 200, { ok: true, ...result });
      }

      // Decisions & defaults & tasks
      if (pathname === '/api/decisions' && method === 'GET') {
        return await meetingRoutes.handleGetDecisions(req, res);
      }
      if (pathname === '/api/config/defaults' && method === 'GET') {
        return await runRoutes.handleGetDefaults(req, res, requestUrl.searchParams);
      }
      if (pathname === '/api/config/defaults' && method === 'POST') {
        return await runRoutes.handleSaveDefaults(req, res);
      }
      if (pathname === '/api/tasks' && method === 'GET') {
        return await runRoutes.handleGetTasks(req, res);
      }
      if (pathname === '/api/tasks' && method === 'POST') {
        return await runRoutes.handleCreateTask(req, res);
      }

      // Meetings
      if (pathname === '/api/meetings' && method === 'GET') {
        return await meetingRoutes.handleGetMeetings(req, res);
      }
      if (pathname === '/api/meetings' && method === 'POST') {
        return await meetingRoutes.handleCreateMeeting(req, res);
      }
      if ((match = /^\/api\/meetings\/([^/]+)$/.exec(pathname)) && method === 'GET') {
        return await meetingRoutes.handleGetMeeting(req, res, decodeURIComponent(match[1]), requestUrl.searchParams);
      }
      if ((match = /^\/api\/meetings\/([^/]+)$/.exec(pathname)) && method === 'PATCH') {
        return await meetingRoutes.handleUpdateMeeting(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/meetings\/([^/]+)$/.exec(pathname)) && method === 'DELETE') {
        return await meetingRoutes.handleDeleteMeeting(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/meetings\/([^/]+)\/participants$/.exec(pathname)) && method === 'PATCH') {
        return await meetingRoutes.handleUpdateMeetingParticipants(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/meetings\/([^/]+)\/file$/.exec(pathname)) && method === 'GET') {
        return await meetingRoutes.handleGetMeetingFile(req, res, decodeURIComponent(match[1]), requestUrl.searchParams);
      }
      if ((match = /^\/api\/meetings\/([^/]+)\/attachment$/.exec(pathname)) && method === 'GET') {
        return await meetingRoutes.handleGetMeetingAttachment(req, res, decodeURIComponent(match[1]), requestUrl.searchParams);
      }
      if ((match = /^\/api\/meetings\/([^/]+)\/ask$/.exec(pathname)) && method === 'POST') {
        return await meetingRoutes.handleAskFollowUp(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/meetings\/([^/]+)\/retry$/.exec(pathname)) && method === 'POST') {
        return await meetingRoutes.handleRetryMeeting(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/meetings\/([^/]+)\/summarize$/.exec(pathname)) && method === 'POST') {
        return await meetingRoutes.handleSummarizeMeeting(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/meetings\/([^/]+)\/decide\/preview$/.exec(pathname)) && method === 'POST') {
        return await meetingRoutes.handleDecidePreview(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/meetings\/([^/]+)\/decide$/.exec(pathname)) && method === 'POST') {
        return await meetingRoutes.handleDecideCommit(req, res, decodeURIComponent(match[1]));
      }

      // Runs
      if (pathname === '/api/runs' && method === 'GET') {
        return await runRoutes.handleGetRuns(req, res);
      }
      if (pathname === '/api/runs' && method === 'POST') {
        return await runRoutes.handleStartRun(req, res);
      }
      if ((match = /^\/api\/runs\/([^/]+)$/.exec(pathname)) && method === 'GET') {
        return await runRoutes.handleGetRun(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/runs\/([^/]+)$/.exec(pathname)) && method === 'PATCH') {
        return await runRoutes.handleUpdateRun(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/runs\/([^/]+)$/.exec(pathname)) && method === 'DELETE') {
        return await runRoutes.handleDeleteRun(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/runs\/([^/]+)\/roles$/.exec(pathname)) && method === 'PATCH') {
        return await runRoutes.handleUpdateRunRoles(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/runs\/([^/]+)\/file$/.exec(pathname)) && method === 'GET') {
        return await runRoutes.handleGetRunFile(req, res, decodeURIComponent(match[1]), requestUrl.searchParams);
      }
      if ((match = /^\/api\/runs\/([^/]+)\/shot\/([^/]+)$/.exec(pathname)) && method === 'GET') {
        return await runRoutes.handleGetRunShot(req, res, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
      }
      if ((match = /^\/api\/runs\/([^/]+)\/attachment$/.exec(pathname)) && method === 'GET') {
        return await runRoutes.handleGetRunAttachment(req, res, decodeURIComponent(match[1]), requestUrl.searchParams);
      }
      if ((match = /^\/api\/runs\/([^/]+)\/approve$/.exec(pathname)) && method === 'POST') {
        if (isAgentActor) {
          const prefs = await store.loadPreferences();
          if (prefs.agentAutoApproveDesign === false) {
            throw httpError(403, 'Agent approval is disabled. Review manually or enable it in Settings.', 'AGENT_APPROVE_DISABLED');
          }
        }
        invalidateGitMetaCache();
        return await runRoutes.handleApproveRun(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/runs\/([^/]+)\/revise$/.exec(pathname)) && method === 'POST') {
        if (isAgentActor) {
          const prefs = await store.loadPreferences();
          if (prefs.agentAutoApproveDesign === false) {
            throw httpError(403, 'Agent revisions are disabled. Request changes manually or enable them in Settings.', 'AGENT_APPROVE_DISABLED');
          }
        }
        invalidateGitMetaCache();
        return await runRoutes.handleReviseRun(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/runs\/([^/]+)\/resume$/.exec(pathname)) && method === 'POST') {
        invalidateGitMetaCache();
        return await runRoutes.handleResumeRun(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/runs\/([^/]+)\/merge$/.exec(pathname)) && method === 'POST') {
        if (isAgentActor) {
          const prefs = await store.loadPreferences();
          if (!prefs.agentAllowMerge) {
            throw httpError(403, 'Merging requires human approval. Agent merges can be enabled in Settings.', 'AGENT_MERGE_DISABLED');
          }
        }
        invalidateGitMetaCache();
        return await runRoutes.handleMergeRun(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/runs\/([^/]+)\/abandon$/.exec(pathname)) && method === 'POST') {
        invalidateGitMetaCache();
        return await runRoutes.handleAbandonRun(req, res, decodeURIComponent(match[1]));
      }
      if ((match = /^\/api\/runs\/([^/]+)\/restore-stash$/.exec(pathname)) && method === 'POST') {
        invalidateGitMetaCache();
        return await runRoutes.handleRestoreStash(req, res, decodeURIComponent(match[1]));
      }

      return sendError(res, 404, `Unknown route: ${method} ${pathname}`, 'NOT_FOUND');
    } catch (error) {
      if (error instanceof HttpError) {
        return sendError(res, error.status, error.message, error.code, error.details ?? null);
      }
      if (error?.code && typeof error.code === 'string' && !error.code.startsWith('ERR_')) {
        const status = [
          'MERGE_CONFLICT',
          'JOB_CONFLICT',
          'MEETING_BUSY',
          'RUN_BUSY',
          'ROUND_NOT_FINISHED',
          'RELAY_IN_PROGRESS',
          'STASH_POP_CONFLICT',
        ].includes(error.code)
          ? 409
          : 400;
        return sendError(res, status, error.message, error.code, error.details ?? null);
      }
      return sendError(res, 500, error?.message || 'Internal server error.', 'INTERNAL_ERROR');
    }
  });

  async function listenOn(listenPort) {
    await new Promise((resolve, reject) => {
      const onError = err => {
        if (err.code === 'EADDRINUSE') {
          reject(err);
        } else {
          reject(err);
        }
      };
      server.once('error', onError);
      server.listen(listenPort, '127.0.0.1', () => {
        server.removeListener('error', onError);
        resolve();
      });
    });
  }

  try {
    await listenOn(port);
  } catch (err) {
    if (err.code === 'EADDRINUSE' && fallbackPort) {
      await listenOn(0);
    } else if (err.code === 'EADDRINUSE') {
      throw new Error(`Port ${port} is in use. Run crew ui --port <port> with another port.`);
    } else {
      throw err;
    }
  }

  const address = server.address();
  listeningPort = typeof address === 'object' && address ? address.port : port;
  const cleanUrl = `http://127.0.0.1:${listeningPort}/`;
  const agentUrl = `http://127.0.0.1:${listeningPort}/agent`;
  const url = `http://127.0.0.1:${listeningPort}/?token=${resolvedToken}`;

  if (registerInstance) {
    await store.writeInstance({
      pid: process.pid,
      port: listeningPort,
      url,
      cleanUrl,
      agentUrl,
      startedAt: new Date().toISOString(),
    });
  }

  // Pre-warm environment & tool probes asynchronously after listening so /api/env and /api/agent/snapshot respond instantly.
  if (persistState) {
    setTimeout(() => {
      if (!closed) void getEnvironmentCached().catch(() => {});
    }, 150).unref();
  }

  return { server, port: listeningPort, url, cleanUrl, agentUrl, token: resolvedToken, close, jobs, sse, store, getCwd };
}

export async function uiMain(args, options = {}) {
  const log = options.log ?? console.log;
  const { port, openBrowser, launcher, installShortcut, distDir } = parseUiArgs(args);

  if (installShortcut) {
    if (process.platform !== 'win32') {
      throw new Error('Desktop shortcuts are only available on Windows.');
    }
    const psScript = path.join(CREW_ROOT, 'launcher', 'install-desktop.ps1');
    const res = await execute(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScript, '-NoLaunch'],
      { cwd: CREW_ROOT, timeoutMs: 120_000 },
    );
    if (res.stdout.trim()) log(res.stdout.trim());
    if (res.exitCode !== 0) {
      throw new Error(res.stderr.trim() || 'Could not create the desktop shortcut.');
    }
    return 0;
  }

  const instance = await startUiServer({
    cwd: launcher ? null : (options.cwd ?? process.cwd()),
    port,
    distDir,
    allowEmptyProject: launcher,
    fallbackPort: launcher,
    persistState: true,
    registerInstance: true,
  });

  log(`Crew is running on this computer.`);
  log(`Workbench · ${instance.cleanUrl}`);
  log(`Agent console · ${instance.agentUrl}`);
  log('Press Ctrl+C to stop the service.');
  if (openBrowser) {
    try { openUrlInBrowser(instance.cleanUrl); } catch { /* ignore launch failure */ }
  }
  await new Promise(resolve => {
    if (options.signal?.aborted) return resolve();
    const onAbort = () => resolve();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    instance.server.once('close', resolve);
  });
  await instance.close();
  return 0;
}
