import path from 'node:path';
import { mkdir, readFile, writeFile, realpath, lstat, rename, access } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { execute } from './adapters/process.js';
import { projectPath } from './paths.js';

const allowedCommands = new Set(['rev-parse', 'status', 'check-ignore', 'add', 'commit', 'switch', 'merge', 'stash', 'diff', 'ls-files', 'ls-tree', 'restore', 'reset', 'log', 'check-ref-format', 'worktree']);
const allowedWorktreeSubcommands = new Set(['add', 'list', 'remove', 'prune']);
const DEFAULT_EXCLUDE_PATTERNS = ['.crew/runs/', '.crew/worktrees/'];

function sameFsPath(a, b) {
  if (!a || !b) return false;
  const na = path.resolve(a);
  const nb = path.resolve(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

async function exists(target) {
  try { await access(target); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export function worktreeRelPath(runId) {
  if (typeof runId !== 'string' || !runId || path.basename(runId) !== runId || runId.includes('\\') || runId.includes('/') || runId === '.' || runId === '..') {
    throw new Error('Invalid worktree run ID.');
  }
  return path.posix.join('.crew', 'worktrees', runId);
}

function taggedError(message, code, details = null) {
  const err = new Error(message);
  err.code = code;
  if (details !== null) err.details = details;
  return err;
}

export function isCrewManagedFile(filePath) {
  const norm = String(filePath ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
  if (!norm) return false;
  return (
    norm === '.gitignore' ||
    norm === 'DECISIONS.md' ||
    norm === '.crew/meeting.yaml' ||
    norm === '.crew/defaults.json' ||
    norm.startsWith('.crew/tasks/') ||
    norm.startsWith('.crew/prompts/')
  );
}

async function gitIdentityArgs(cwd) {
  const [nameRes, emailRes] = await Promise.all([
    execute('git', ['config', '--get', 'user.name'], { cwd, timeoutMs: 10_000 }),
    execute('git', ['config', '--get', 'user.email'], { cwd, timeoutMs: 10_000 }),
  ]);
  const args = [];
  if (nameRes.exitCode !== 0 || !nameRes.stdout.trim()) args.push('-c', 'user.name=crew');
  if (emailRes.exitCode !== 0 || !emailRes.stdout.trim()) args.push('-c', 'user.email=crew@local');
  return args;
}

export async function git(cwd, args, { signal, timeoutMs = 60_000, configArgs = [] } = {}) {
  if (!allowedCommands.has(args[0])) throw new Error(`Crew does not allow git ${args[0]}.`);
  if (args[0] === 'reset' && (args[1] !== '--soft' || args.length !== 3)) throw new Error('Crew allows only git reset --soft to preserve local files.');
  if (args[0] === 'worktree' && !allowedWorktreeSubcommands.has(args[1])) {
    throw new Error(`Crew does not allow git worktree ${args[1] ?? ''}.`);
  }
  const result = await execute('git', ['-c', 'core.quotepath=false', ...configArgs, ...args], { cwd, timeoutMs, signal });
  if (result.exitCode !== 0 || result.error || result.timedOut || result.interrupted) {
    const error = new Error(`git ${args[0]} failed. ${result.error || result.stderr.trim() || result.stdout.trim() || 'The command did not finish.'} Check the repository status and Git configuration before retrying.`);
    error.exitCode = result.exitCode;
    error.interrupted = result.interrupted;
    error.timedOut = result.timedOut;
    throw error;
  }
  return result.stdout;
}

export const head = async cwd => (await git(cwd, ['rev-parse', 'HEAD'])).trim();
export const currentBranch = async cwd => {
  try {
    return (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  } catch (err) {
    const sym = await execute('git', ['symbolic-ref', '--short', 'HEAD'], { cwd, timeoutMs: 10_000 });
    if (sym.exitCode === 0 && sym.stdout.trim()) return sym.stdout.trim();
    throw err;
  }
};

function splitPaths(text) { return text.split('\0').filter(Boolean); }
function parseStatus(text) {
  const fields = text.split('\0');
  const entries = [];
  for (let i = 0; i < fields.length; i += 1) {
    if (!fields[i]) continue;
    const code = fields[i].slice(0, 2);
    const file = fields[i].slice(3);
    const oldFile = /[RC]/.test(code) ? fields[++i] : null;
    entries.push({ code, file, ...(oldFile ? { oldFile } : {}) });
  }
  return entries;
}

export async function inspectWorktree(cwd) {
  const [headRes, statusOut, branchName] = await Promise.all([
    execute('git', ['rev-parse', '--verify', 'HEAD'], { cwd, timeoutMs: 10_000 }),
    git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
    currentBranch(cwd).catch(() => null),
  ]);
  const entries = parseStatus(statusOut);
  const dirty = entries.filter(
    entry => !(entry.code === '??' && (entry.file.startsWith('.crew/runs/') || entry.file.startsWith('.crew/worktrees/'))),
  );
  const dirtyFiles = dirty.map(entry => entry.file);
  const crewFiles = dirtyFiles.filter(file => isCrewManagedFile(file));
  const userFiles = dirtyFiles.filter(file => !isCrewManagedFile(file));
  return {
    hasCommit: headRes.exitCode === 0,
    branch: branchName,
    dirtyFiles,
    crewFiles,
    userFiles,
  };
}

export async function commitCrewFiles(cwd, message = 'crew: setup') {
  await assertProjectRoot(cwd);
  const info = await inspectWorktree(cwd);
  if (!info.crewFiles.length) return { committed: false, files: [] };
  const idArgs = await gitIdentityArgs(cwd);
  const addRes = await execute('git', [...idArgs, 'add', '--', ...info.crewFiles], { cwd, timeoutMs: 30_000 });
  if (addRes.exitCode !== 0) {
    throw taggedError(addRes.stderr.trim() || 'git add failed', 'GIT_COMMIT_FAILED');
  }
  const commitArgs = info.hasCommit
    ? [...idArgs, 'commit', '--only', '-m', message, '--', ...info.crewFiles]
    : [...idArgs, 'commit', '-m', message];
  const commitRes = await execute('git', commitArgs, { cwd, timeoutMs: 30_000 });
  if (commitRes.exitCode !== 0) {
    throw taggedError(commitRes.stderr.trim() || commitRes.stdout.trim() || 'git commit failed', 'GIT_COMMIT_FAILED');
  }
  return { committed: true, files: info.crewFiles };
}

export async function createInitialCommit(cwd, message = 'chore: initial commit') {
  await assertProjectRoot(cwd);
  const info = await inspectWorktree(cwd);
  if (info.hasCommit) return { committed: false, branch: info.branch };
  const idArgs = await gitIdentityArgs(cwd);
  if (info.crewFiles.length > 0) {
    const addRes = await execute('git', [...idArgs, 'add', '--', ...info.crewFiles], { cwd, timeoutMs: 30_000 });
    if (addRes.exitCode !== 0) {
      throw taggedError(addRes.stderr.trim() || 'git add failed', 'GIT_COMMIT_FAILED');
    }
    const commitRes = await execute('git', [...idArgs, 'commit', '-m', message], { cwd, timeoutMs: 30_000 });
    if (commitRes.exitCode !== 0) {
      throw taggedError(commitRes.stderr.trim() || commitRes.stdout.trim() || 'git commit failed', 'GIT_COMMIT_FAILED');
    }
    return { committed: true, files: info.crewFiles, empty: false };
  }
  const emptyRes = await execute('git', [...idArgs, 'commit', '--allow-empty', '-m', message], { cwd, timeoutMs: 30_000 });
  if (emptyRes.exitCode !== 0) {
    throw taggedError(emptyRes.stderr.trim() || emptyRes.stdout.trim() || 'git commit failed', 'GIT_COMMIT_FAILED');
  }
  return { committed: true, files: [], empty: true };
}

export async function stashUserChanges(cwd, message) {
  await assertProjectRoot(cwd);
  const info = await inspectWorktree(cwd);
  if (!info.hasCommit) {
    throw taggedError('Create an initial commit before using git stash.', 'NO_INITIAL_COMMIT', {
      files: info.dirtyFiles,
      crewFiles: info.crewFiles,
      userFiles: info.userFiles,
    });
  }
  if (!info.dirtyFiles.length) return { stashed: false, files: [] };
  const stashTag = typeof message === 'string' && message.trim()
    ? message.trim()
    : `crew: auto-stash ${randomUUID().slice(0, 8)}`;
  const idArgs = await gitIdentityArgs(cwd);
  const pushRes = await execute(
    'git',
    [...idArgs, 'stash', 'push', '--include-untracked', '-m', stashTag],
    { cwd, timeoutMs: 30_000 },
  );
  if (pushRes.exitCode !== 0) {
    throw taggedError(
      pushRes.stderr.trim() || pushRes.stdout.trim() || 'git stash failed.',
      'GIT_STASH_FAILED',
    );
  }
  const revRes = await execute('git', ['rev-parse', 'stash@{0}'], { cwd, timeoutMs: 10_000 });
  const stashCommit = revRes.exitCode === 0 ? revRes.stdout.trim() || null : null;
  return { stashed: true, files: info.dirtyFiles, stashTag, stashCommit };
}

export async function popCrewStash(cwd, { stashTag, stashCommit } = {}) {
  await assertProjectRoot(cwd);
  if (!stashTag && !stashCommit) return { restored: false, missing: true };
  const listRes = await execute(
    'git',
    ['stash', 'list', '--format=%gd%x09%H%x09%s'],
    { cwd, timeoutMs: 10_000 },
  );
  if (listRes.exitCode !== 0) {
    throw taggedError(listRes.stderr.trim() || 'Cannot read the Git stash list.', 'GIT_STASH_FAILED');
  }
  const entries = listRes.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => {
      const [ref, hash, ...rest] = line.split('\t');
      return { ref, hash, subject: rest.join('\t') };
    });
  const match =
    (stashCommit && entries.find(e => e.hash === stashCommit)) ||
    (stashTag && entries.find(e => e.subject.includes(stashTag))) ||
    null;
  if (!match) return { restored: false, missing: true };

  const popRes = await execute('git', ['stash', 'pop', match.ref], { cwd, timeoutMs: 30_000 });
  if (popRes.exitCode === 0) {
    return { restored: true, ref: match.ref };
  }
  const unmerged = await execute('git', ['diff', '--name-only', '--diff-filter=U'], { cwd, timeoutMs: 10_000 });
  if (unmerged.exitCode === 0 && unmerged.stdout.trim()) {
    await execute('git', ['reset', '--merge'], { cwd, timeoutMs: 15_000 });
  }
  return {
    restored: false,
    conflict: true,
    ref: match.ref,
    error: (popRes.stderr || popRes.stdout || 'stash pop conflict').trim(),
  };
}

export async function assertProjectRoot(cwd) {
  let top;
  try { top = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim(); }
  catch { throw taggedError('Code relays require a Git repository. Open its root folder or run git init in a new project.', 'NOT_GIT_REPO'); }
  const actualRoot = await realpath(cwd);
  const actualTop = await realpath(top);
  const samePath = process.platform === 'win32' ? actualRoot.toLowerCase() === actualTop.toLowerCase() : actualRoot === actualTop;
  if (!samePath) throw taggedError(`Run Crew from the Git repository root at ${actualTop}.`, 'NOT_REPO_ROOT', { gitRoot: actualTop });
}

export async function assertMeetingDir(cwd) {
  let stats;
  try { stats = await lstat(cwd); }
  catch { throw taggedError(`Folder not found: ${cwd}`, 'PATH_NOT_FOUND'); }
  const actualRoot = await realpath(cwd);
  const realStats = stats.isSymbolicLink() ? await lstat(actualRoot) : stats;
  if (!realStats.isDirectory()) {
    throw taggedError(`Expected a folder at ${cwd}.`, 'NOT_A_DIRECTORY');
  }
  const topRes = await execute('git', ['rev-parse', '--show-toplevel'], { cwd: actualRoot, timeoutMs: 10_000 });
  if (topRes.exitCode === 0 && topRes.stdout.trim()) {
    const actualTop = await realpath(topRes.stdout.trim());
    const samePath = process.platform === 'win32'
      ? actualRoot.toLowerCase() === actualTop.toLowerCase()
      : actualRoot === actualTop;
    if (!samePath) {
      throw taggedError(`Run Crew from the Git repository root at ${actualTop}.`, 'NOT_REPO_ROOT', { gitRoot: actualTop });
    }
    return { cwd: actualRoot, isGitRepo: true };
  }
  return { cwd: actualRoot, isGitRepo: false };
}

export async function ensureGitExclude(cwd, patterns = DEFAULT_EXCLUDE_PATTERNS) {
  const rel = (await git(cwd, ['rev-parse', '--git-path', 'info/exclude'])).trim();
  const excludePath = path.resolve(cwd, rel);
  await mkdir(path.dirname(excludePath), { recursive: true });
  let text = '';
  try { text = await readFile(excludePath, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const existing = new Set(
    text.split(/\r?\n/).map(line => line.trim().replace(/^\//, '')).filter(Boolean),
  );
  const missing = patterns
    .map(p => String(p).trim().replace(/^\//, ''))
    .filter(p => p && !existing.has(p));
  if (missing.length > 0) {
    const suffix = `${text && !text.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`;
    await writeFile(excludePath, `${text}${suffix}`, 'utf8');
  }
  return excludePath;
}

export async function branchExists(cwd, branch) {
  if (!branch || typeof branch !== 'string') return false;
  const res = await execute('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd, timeoutMs: 10_000 });
  return res.exitCode === 0;
}

export async function listWorktrees(cwd) {
  const out = await git(cwd, ['worktree', 'list', '--porcelain']);
  const blocks = out.trim() ? out.trim().split(/\r?\n\r?\n/) : [];
  const items = [];
  for (const block of blocks) {
    const entry = { path: null, head: null, branch: null, detached: false, prunable: false };
    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith('worktree ')) entry.path = line.slice(9).trim();
      else if (line.startsWith('HEAD ')) entry.head = line.slice(5).trim();
      else if (line.startsWith('branch ')) {
        const ref = line.slice(7).trim();
        entry.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
      } else if (line === 'detached') entry.detached = true;
      else if (line.startsWith('prunable')) entry.prunable = true;
    }
    if (entry.path) items.push(entry);
  }
  return items;
}

async function resolveWorktreeEntry(cwd, target) {
  const canonicalTarget = await realpath(target).catch(() => path.resolve(target));
  const entries = await listWorktrees(cwd);
  for (const item of entries) {
    const itemReal = await realpath(item.path).catch(() => path.resolve(item.path));
    if (sameFsPath(itemReal, canonicalTarget)) return item;
  }
  return null;
}

export async function createWorktree(cwd, { branch, worktreePath, baseCommit }) {
  await assertProjectRoot(cwd);
  if (!branch || !branch.startsWith('crew/')) throw new Error('Run branch names must start with crew/.');
  await git(cwd, ['check-ref-format', '--branch', branch]);
  const target = await projectPath(cwd, worktreePath);
  await ensureGitExclude(cwd, DEFAULT_EXCLUDE_PATTERNS);
  await mkdir(path.dirname(target), { recursive: true });

  const existingEntry = await resolveWorktreeEntry(cwd, target);
  if (existingEntry) {
    if (!existingEntry.prunable && await exists(target)) {
      if (existingEntry.branch === branch) return await realpath(target);
      throw new Error(`The worktree at ${worktreePath} is on ${existingEntry.branch ?? 'HEAD'}. This run requires ${branch}.`);
    }
    await git(cwd, ['worktree', 'prune']);
  }

  // Verify the branch is not already checked out in a different worktree.
  const allEntries = await listWorktrees(cwd);
  const canonicalTarget = await realpath(target).catch(() => path.resolve(target));
  for (const item of allEntries) {
    if (item.branch !== branch) continue;
    const itemReal = await realpath(item.path).catch(() => path.resolve(item.path));
    if (!sameFsPath(itemReal, canonicalTarget)) {
      throw new Error(`Branch ${branch} is already checked out in ${item.path}.`);
    }
  }

  // Clean up any unregistered empty/leftover directory at target before adding.
  if (await exists(target)) {
    const probe = await execute('git', ['rev-parse', '--is-inside-work-tree'], { cwd: target, timeoutMs: 10_000 });
    if (probe.exitCode === 0 && await resolveWorktreeEntry(cwd, target)) {
      await assertBranch(target, branch);
      return await realpath(target);
    }
    throw new Error(`The existing folder at ${worktreePath} is not a valid Crew worktree. Inspect its contents before retrying.`);
  }

  if (await branchExists(cwd, branch)) {
    await git(cwd, ['worktree', 'add', target, branch]);
  } else {
    if (!baseCommit) throw new Error('Creating a worktree requires a starting commit (baseCommit).');
    await git(cwd, ['worktree', 'add', '-b', branch, target, baseCommit]);
  }
  return await realpath(target);
}

export async function ensureWorktree(cwd, { branch, worktreePath, baseCommit }) {
  await assertProjectRoot(cwd);
  const target = await projectPath(cwd, worktreePath);
  await ensureGitExclude(cwd, DEFAULT_EXCLUDE_PATTERNS);
  const existingEntry = await resolveWorktreeEntry(cwd, target);
  if (existingEntry && !existingEntry.prunable && await exists(target)) {
    await assertBranch(target, branch);
    return await realpath(target);
  }
  await git(cwd, ['worktree', 'prune']).catch(() => {});
  return await createWorktree(cwd, { branch, worktreePath, baseCommit });
}

export async function removeWorktree(cwd, worktreePath, { runId = path.basename(worktreePath) } = {}) {
  await assertProjectRoot(cwd);
  const target = await projectPath(cwd, worktreePath);
  const expected = path.resolve(await realpath(cwd), worktreeRelPath(runId));
  if (!sameFsPath(target, expected)) {
    throw taggedError('Worktree path does not match the run. The folder was kept.', 'WORKTREE_MISMATCH');
  }
  if (!await exists(target)) return { removed: true, existed: false };
  const entry = await resolveWorktreeEntry(cwd, target);
  if (!entry || entry.prunable || entry.branch !== `crew/${runId}` || !sameFsPath(await realpath(target), expected)) {
    throw taggedError(`Kept ${target}. Its Git registration or branch does not match this run.`, 'WORKTREE_MISMATCH');
  }
  // Git normally discards ignored files. Only the run's own mirrored context is disposable.
  const changes = parseStatus(await git(target, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored']));
  if (changes.some(({ code, file }) => code !== '!!' || !file.startsWith(`.crew/runs/${runId}/`))) {
    throw taggedError(`Kept ${target} because it contains local changes.`, 'DIRTY_WORKTREE');
  }
  await git(cwd, ['worktree', 'remove', target]);
  return { removed: true, existed: true };
}

export async function preflight(cwd, { allowDirty = false } = {}) {
  await assertProjectRoot(cwd);
  const info = await inspectWorktree(cwd);
  if (!info.hasCommit) {
    throw taggedError('Create an initial commit in this repository before starting a relay.', 'NO_INITIAL_COMMIT', {
      files: info.dirtyFiles,
      crewFiles: info.crewFiles,
      userFiles: info.userFiles,
    });
  }
  if (!allowDirty && info.dirtyFiles.length) {
    throw taggedError(
      `The working tree has uncommitted changes in ${info.dirtyFiles.join(', ')}. Commit or stash them before starting the relay.`,
      'DIRTY_WORKTREE',
      {
        files: info.dirtyFiles,
        crewFiles: info.crewFiles,
        userFiles: info.userFiles,
      },
    );
  }
  const trackedLogs = splitPaths(await git(cwd, ['ls-files', '-z', '--', '.crew/runs/', '.crew/worktrees/']));
  if (trackedLogs.length) {
    throw taggedError('Git is tracking .crew/runs/ or .crew/worktrees/. Stop tracking these folders with git rm --cached -r and commit the change before starting a relay.', 'TRACKED_RUNS', {
      files: trackedLogs,
    });
  }
  if (allowDirty) {
    await ensureGitExclude(cwd, DEFAULT_EXCLUDE_PATTERNS);
  } else {
    let ignored = false;
    try { await git(cwd, ['check-ignore', '-q', '--', '.crew/runs/__crew_ignore_probe__']); ignored = true; }
    catch (error) { if (error.exitCode !== 1) throw error; }
    if (!ignored) {
      const idArgs = await gitIdentityArgs(cwd);
      const ignorePath = await projectPath(cwd, '.gitignore');
      let text = '';
      try { text = await readFile(ignorePath, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await writeFile(ignorePath, `${text}${text && !text.endsWith('\n') ? '\n' : ''}.crew/runs/\n`, 'utf8');
      await execute('git', [...idArgs, 'add', '--', '.gitignore'], { cwd, timeoutMs: 15_000 });
      await execute('git', [...idArgs, 'commit', '--only', '-m', 'crew: ignore run records', '--', '.gitignore'], { cwd, timeoutMs: 15_000 });
    }
  }
  return { baseCommit: await head(cwd), branch: await currentBranch(cwd) };
}

export async function switchBranch(cwd, branch) {
  await assertProjectRoot(cwd);
  if (!branch || typeof branch !== 'string') throw taggedError('Specify a target branch.', 'INVALID_BRANCH');
  const info = await inspectWorktree(cwd);
  if (info.dirtyFiles.length) {
    throw taggedError(`Commit or stash uncommitted changes in ${info.dirtyFiles.join(', ')} before switching branches.`, 'DIRTY_WORKTREE', {
      files: info.dirtyFiles,
      crewFiles: info.crewFiles,
      userFiles: info.userFiles,
    });
  }
  if (info.branch === branch) return branch;
  await git(cwd, ['switch', branch]);
  return branch;
}

export async function mergeBranch(cwd, sourceBranch, targetBranch) {
  await assertProjectRoot(cwd);
  if (!sourceBranch || !targetBranch) throw taggedError('Specify both source and target branches.', 'INVALID_BRANCH');
  const info = await inspectWorktree(cwd);
  if (info.branch !== targetBranch) {
    if (info.dirtyFiles.length) {
      throw taggedError(`Commit or stash uncommitted changes in ${info.dirtyFiles.join(', ')} before merging.`, 'DIRTY_WORKTREE', {
        files: info.dirtyFiles,
        crewFiles: info.crewFiles,
        userFiles: info.userFiles,
      });
    }
    await git(cwd, ['switch', targetBranch]);
  } else if (info.dirtyFiles.length) {
    const staged = splitPaths(await git(cwd, ['diff', '--cached', '--name-only', '-z', '--']));
    const branchFiles = new Set(
      splitPaths(await git(cwd, ['diff', '--name-only', '-z', `${targetBranch}...${sourceBranch}`, '--'])),
    );
    const blocking = info.dirtyFiles.filter(f => staged.includes(f) || branchFiles.has(f));
    if (staged.length > 0 || blocking.length > 0) {
      const files = blocking.length > 0 ? blocking : staged;
      throw taggedError(`Commit or stash the staged or conflicting changes in ${files.join(', ')} before merging.`, 'DIRTY_WORKTREE', {
        files,
        crewFiles: files.filter(f => isCrewManagedFile(f)),
        userFiles: files.filter(f => !isCrewManagedFile(f)),
      });
    }
  }
  const idArgs = await gitIdentityArgs(cwd);
  const res = await execute(
    'git',
    [...idArgs, 'merge', '--no-ff', sourceBranch, '-m', `Merge branch '${sourceBranch}' into ${targetBranch}`],
    { cwd, timeoutMs: 30_000 },
  );
  if (res.exitCode !== 0) {
    const conflictOut = await execute('git', ['diff', '--name-only', '--diff-filter=U'], { cwd, timeoutMs: 10_000 });
    const conflictFiles = conflictOut.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    await execute('git', ['merge', '--abort'], { cwd, timeoutMs: 15_000 });
    throw taggedError(
      `Merging ${sourceBranch} into ${targetBranch} failed. Crew attempted to abort the merge. Check git status before retrying.`,
      'MERGE_CONFLICT',
      {
        sourceBranch,
        targetBranch,
        conflictFiles,
        output: (res.stderr || res.stdout || '').trim(),
      },
    );
  }
  return { mergedCommit: await head(cwd), targetBranch, sourceBranch };
}

export async function createBranch(cwd, name) {
  if (!name.startsWith('crew/')) throw new Error('Run branch names must start with crew/.');
  await git(cwd, ['check-ref-format', '--branch', name]);
  await git(cwd, ['switch', '-c', name]);
  return name;
}

export async function assertBranch(cwd, expected) {
  const actual = await currentBranch(cwd);
  if (actual !== expected) throw new Error(`The current branch is ${actual}. This run requires ${expected}. Run git switch ${expected} to continue.`);
}

export async function commitBuild(cwd, round, { baseCommit } = {}) {
  const current = await head(cwd);
  const message = `crew: round ${round} build`;
  if (baseCommit && current !== baseCommit) {
    const parent = (await git(cwd, ['rev-parse', 'HEAD^'])).trim();
    const subject = (await git(cwd, ['log', '-1', '--format=%s'])).trim();
    if (parent !== baseCommit || subject !== message) throw new Error('HEAD has changed since this round began. Check the run branch for extra commits before running crew resume.');
    const dirty = await git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    if (dirty) throw new Error('This round already has a commit. Save the new local changes before running crew resume.');
    const changedFiles = splitPaths(await git(cwd, ['diff', '--name-only', '-z', baseCommit, current, '--'])).length;
    return { commit: current, changedFiles };
  }
  await git(cwd, ['add', '-A']);
  const changedFiles = splitPaths(await git(cwd, ['diff', '--cached', '--name-only', '-z', '--'])).length;
  if (!changedFiles) return { commit: current, changedFiles: 0 };
  await git(cwd, ['commit', '-m', message], { configArgs: await gitIdentityArgs(cwd) });
  return { commit: await head(cwd), changedFiles };
}

export async function writeDiff(cwd, baseCommit, filePath, { artifactRoot = cwd } = {}) {
  const target = await projectPath(artifactRoot, filePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, await git(cwd, ['diff', '--binary', `${baseCommit}..HEAD`, '--']), 'utf8');
  return target;
}

export async function restoreRound(cwd, commit, recoveryDir, { artifactRoot = cwd } = {}) {
  // Resolve the commit before moving any files. Preserve HEAD and both diff layers.
  const targetCommit = (await git(cwd, ['rev-parse', '--verify', `${commit}^{commit}`])).trim();
  const originalHead = await head(cwd);
  const artifactBase = await realpath(artifactRoot);
  const recoveryRoot = await projectPath(artifactRoot, recoveryDir);
  const recoveryRelative = path.relative(artifactBase, recoveryRoot).split(path.sep).join('/');
  if (!recoveryRelative.startsWith('.crew/runs/')) throw new Error('The rollback recovery folder must be inside .crew/runs/ in this project.');
  const archive = await projectPath(artifactRoot, path.join(recoveryRoot, `${Date.now()}-${randomUUID()}`));
  await mkdir(archive, { recursive: true });
  const status = await git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const changed = splitPaths(await git(cwd, ['diff', '--name-only', '-z', targetCommit, '--']));
  const untracked = splitPaths(await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']));
  const files = [...new Set([...changed, ...untracked])];
  const stagedPatch = await git(cwd, ['diff', '--cached', '--binary', '--']);
  const worktreePatch = await git(cwd, ['diff', '--binary', '--']);
  await writeFile(path.join(archive, 'staged.patch'), stagedPatch, 'utf8');
  await writeFile(path.join(archive, 'worktree.patch'), worktreePatch, 'utf8');
  await writeFile(path.join(archive, 'manifest.json'), JSON.stringify({ originalHead, targetCommit, status, files, createdAt: new Date().toISOString() }, null, 2), 'utf8');
  const movedDirectories = [];
  for (const file of files.sort((a, b) => a.length - b.length)) {
    if (file === '.git' || file.startsWith('.git/') || file.startsWith('.crew/runs/') || file.startsWith('.crew/worktrees/')) throw new Error(`Cannot roll back a file in a protected folder: ${file}`);
    if (movedDirectories.some(parent => file.startsWith(`${parent}/`))) continue;
    // Check the parent rather than following a final symlink. Moving a link does
    // not read or write its target, including a link to a missing external file.
    const parent = await projectPath(cwd, path.dirname(file));
    const source = path.join(parent, path.basename(file));
    let info;
    try { info = await lstat(source); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    const destination = await projectPath(artifactRoot, path.join(archive, 'files', file));
    await mkdir(path.dirname(destination), { recursive: true });
    await rename(source, destination);
    if (info.isDirectory()) movedDirectories.push(file);
  }
  if (originalHead !== targetCommit) await git(cwd, ['reset', '--soft', targetCommit]);
  await git(cwd, ['restore', '--source', targetCommit, '--staged', '--worktree', '--', '.']);
  return { recoveryDir: archive, originalHead, commit: targetCommit };
}
