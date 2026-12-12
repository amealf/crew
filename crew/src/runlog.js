import path from 'node:path';
import { mkdir, readFile, writeFile, rename, appendFile, readdir, stat, realpath } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import net from 'node:net';
import { stringify } from 'yaml';
import { setTimeout as delay } from 'node:timers/promises';
import { projectPath } from './paths.js';

const writeQueues = new Map();
export async function atomicJson(file, value) {
  return atomicText(file, `${JSON.stringify(value, null, 2)}\n`);
}

export async function atomicText(file, content) {
  const previous = writeQueues.get(file) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(async () => {
    const temp = `${file}.tmp-${process.pid}-${randomUUID()}`;
    await writeFile(temp, content, { encoding: 'utf8', flag: 'wx' });
    for (let attempt = 0; ; attempt += 1) {
      try { await rename(temp, file); break; }
      catch (error) {
        // A concurrent reader or scanner can briefly block replacement on Windows.
        if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt === 5) throw error;
        await delay(20 * (attempt + 1));
      }
    }
  });
  writeQueues.set(file, pending);
  try { await pending; }
  finally { if (writeQueues.get(file) === pending) writeQueues.delete(file); }
}

async function runFile(runDir, name) {
  const cwd = path.resolve(runDir, '..', '..', '..');
  return projectPath(cwd, path.join(runDir, name));
}

export async function saveState(runDir, state) {
  await atomicJson(await runFile(runDir, 'state.json'), state);
}

export async function event(runDir, data) {
  await appendFile(await runFile(runDir, 'events.log'), `${JSON.stringify({ time: new Date().toISOString(), ...data })}\n`, 'utf8');
}

export function stamp(date) {
  const two = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

export async function createRun(cwd, taskName, taskPath, sheet, initialization) {
  if (typeof taskName !== 'string' || !/^[\p{L}\p{N}_.-]+$/u.test(taskName) || ['.', '..'].includes(taskName)) {
    throw new Error('Use letters, numbers, hyphens, underscores or periods in task names. The names . and .. are reserved.');
  }
  if (initialization !== undefined && (!initialization || typeof initialization.originalBranch !== 'string' || !initialization.originalBranch.trim()
    || typeof initialization.baseCommit !== 'string' || !initialization.baseCommit.trim())) {
    throw new Error('The initial run record must include originalBranch and baseCommit.');
  }
  const snapshot = initialization?.draft
    ? stringify(initialization.draft)
    : await readFile(await projectPath(cwd, taskPath), 'utf8');
  const runs = await projectPath(cwd, path.join('.crew', 'runs'));
  await mkdir(runs, { recursive: true });
  const prefix = `${taskName}-${stamp(new Date())}`;
  let runId, runDir;
  for (let attempt = 0; ; attempt += 1) {
    runId = attempt ? `${prefix}-${attempt + 1}` : prefix;
    runDir = await projectPath(cwd, path.join(runs, runId));
    try { await mkdir(runDir); break; } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  for (const name of ['reviews', 'checks', 'shots', 'steps']) await mkdir(path.join(runDir, name));
  await writeFile(path.join(runDir, 'task.yaml'), snapshot, 'utf8');
  await writeFile(path.join(runDir, 'events.log'), '', 'utf8');
  const first = sheet.flow[0];
  const initialNextStep = typeof first === 'string' ? first : 'build';
  const state = { runId, task: taskName, status: 'running', stopReason: null,
    startedAt: new Date().toISOString(), elapsedMs: 0, branch: null, baseCommit: null,
    round: 1, nextStep: initialNextStep, stallCount: 0,
    malformedCount: 0, rounds: [], stepSeq: 0 };
  if (initialization !== undefined) {
    Object.assign(state, {
      originalBranch: initialization.originalBranch,
      baseCommit: initialization.baseCommit,
      branch: `crew/${runId}`,
      nextStep: 'initialize',
      initialNextStep,
      ...(initialization.isolation === 'worktree' || initialization.worktreePath
        ? {
            isolation: 'worktree',
            worktreePath: initialization.worktreePath ?? path.posix.join('.crew', 'worktrees', runId),
            worktreeStatus: 'pending',
          }
        : {}),
    });
  }
  await saveState(runDir, state);
  return { runDir, state };
}

export class RunLookupError extends Error {}

export async function loadRun(cwd, runId) {
  const runs = await projectPath(cwd, path.join('.crew', 'runs'));
  if (runId !== undefined && (!runId || path.basename(runId) !== runId || runId.includes('\\') || runId.includes('/') || runId === '.' || runId === '..')) {
    throw new RunLookupError('Invalid run ID. Use the full run ID shown by crew status.');
  }
  let runDir;
  if (runId) runDir = await projectPath(cwd, path.join(runs, runId));
  else {
    let directories;
    try { directories = await readdir(runs, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') throw new RunLookupError('No runs yet. Start one with crew run <task>.'); throw error; }
    const candidates = [];
    for (const entry of directories) {
      if (!entry.isDirectory()) continue;
      const directory = await projectPath(cwd, path.join(runs, entry.name));
      try {
        await stat(path.join(directory, 'state.json'));
        const details = await stat(directory);
        candidates.push({ directory, created: details.birthtimeMs || details.mtimeMs, name: entry.name });
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    candidates.sort((a, b) => b.created - a.created || b.name.localeCompare(a.name));
    if (!candidates.length) throw new RunLookupError('No runs yet. Start one with crew run <task>.');
    runDir = candidates[0].directory;
  }
  let state;
  try { state = JSON.parse(await readFile(await projectPath(cwd, path.join(runDir, 'state.json')), 'utf8')); }
  catch (error) { throw new RunLookupError(`Cannot read state.json for run ${path.basename(runDir)}. Check the run ID and file. ${error.message}`); }
  if (!state || typeof state !== 'object' || Array.isArray(state) || state.runId !== path.basename(runDir)) throw new RunLookupError('Invalid run ID in state.json. Check the run record.');
  return { runDir, state, taskPath: await projectPath(cwd, path.join(runDir, 'task.yaml')) };
}

export async function listRuns(cwd) {
  const runs = await projectPath(cwd, path.join('.crew', 'runs'));
  let directories;
  try { directories = await readdir(runs, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const entries = [];
  for (const entry of directories) {
    if (!entry.isDirectory() || entry.name.startsWith('doctor-')) continue;
    const directory = await projectPath(cwd, path.join(runs, entry.name));
    let stateRaw;
    try { stateRaw = await readFile(await projectPath(cwd, path.join(directory, 'state.json')), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    let state;
    try { state = JSON.parse(stateRaw); }
    catch { continue; }
    if (!state || typeof state !== 'object' || Array.isArray(state) || state.runId !== entry.name) continue;
    const details = await stat(directory);
    const created = details.birthtimeMs || details.mtimeMs || 0;
    const updated = Date.parse(state.updatedAt || state.startedAt || '') || created;
    entries.push({
      runDir: directory,
      state,
      taskPath: await projectPath(cwd, path.join(directory, 'task.yaml')),
      created,
      updated,
    });
  }
  return entries.sort((a, b) => b.updated - a.updated
    || b.created - a.created
    || b.state.runId.localeCompare(a.state.runId, undefined, { numeric: true }));
}

export async function nextStepDir(runDir, state, step) {
  if (!/^[a-z][a-z-]*$/.test(step)) throw new Error('Invalid step name.');
  let directory;
  for (;;) {
    state.stepSeq = (state.stepSeq ?? 0) + 1;
    directory = await runFile(runDir, path.join('steps', `${String(state.stepSeq).padStart(2, '0')}-${step}`));
    try { await mkdir(directory); break; } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  await saveState(runDir, state);
  return directory;
}

async function lockAddress(cwd, scope) {
  const root = await realpath(cwd);
  const identity = process.platform === 'win32' ? root.toLowerCase() : root;
  const hash = createHash('sha256').update(scope ? `${identity}\0${scope}` : identity).digest('hex').slice(0, 32);
  // Local IPC supplies an atomic OS-owned lease. A killed process releases it
  // automatically, without deleting lock files or racing stale-file takeovers.
  return process.platform === 'win32' ? `\\\\.\\pipe\\crew-scheduler-${hash}` : `\0crew-scheduler-${hash}`;
}

// Only a missing listener proves there is no CLI owner. Reads never take a writer's lock.
export async function hasIpcOwner(cwd, scope) {
  const address = await lockAddress(cwd, scope);
  return new Promise(resolve => {
    const socket = net.createConnection(address, () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', error => resolve(!['ENOENT', 'ECONNREFUSED'].includes(error.code)));
  });
}

export async function acquireIpcLock(cwd, scope, busyMessage) {
  const address = await lockAddress(cwd, scope);
  const server = net.createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    const fail = error => reject(Object.assign(new Error(error.code === 'EADDRINUSE' ? busyMessage : `Cannot acquire the run lock. ${error.message}`), { code: error.code }));
    server.once('error', fail);
    server.listen(address, () => { server.removeListener('error', fail); resolve(); });
  });
  server.unref();
  return () => new Promise(resolve => server.close(resolve));
}

export async function acquireLock(cwd) {
  const root = await realpath(cwd);
  const runs = await projectPath(root, path.join('.crew', 'runs'));
  await mkdir(runs, { recursive: true });
  const lockPath = await projectPath(root, path.join(runs, 'lock.json'));
  const release = await acquireIpcLock(root, '', 'Crew is already running in this project. Wait for the current run to finish or stop it before continuing.');
  const owner = randomUUID();
  try { await atomicJson(lockPath, { pid: process.pid, owner, acquiredAt: new Date().toISOString() }); }
  catch (error) { await release(); throw error; }
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try { await atomicJson(lockPath, null); }
    finally { await release(); }
  };
}
