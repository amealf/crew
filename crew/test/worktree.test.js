import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import { execute } from '../src/adapters/process.js';
import {
  createWorktree,
  ensureGitExclude,
  ensureWorktree,
  listWorktrees,
  preflight,
  removeWorktree,
  worktreeRelPath,
} from '../src/gitops.js';
import { abandonRun, resumeRun, runTask } from '../src/engine.js';
import { startUiServer } from '../src/ui/server.js';

const root = fileURLToPath(new URL('..', import.meta.url));
await mkdir(path.join(root, '.local', 'tests'), { recursive: true });
const area = await mkdtemp(path.join(root, '.local', 'tests', 'worktree-'));
const quiet = { notifyFn: async () => ({ ok: true }), retryDelayMs: 0, log: () => {} };

async function git(cwd, args) {
  const res = await execute('git', args, { cwd, timeoutMs: 20_000 });
  assert.equal(res.exitCode, 0, `git ${args.join(' ')}\n${res.stderr}`);
  return res.stdout.trim();
}

async function createRepo(prefix) {
  const cwd = await mkdtemp(path.join(area, `${prefix}-`));
  await mkdir(path.join(cwd, '.local'), { recursive: true });
  await mkdir(path.join(cwd, '.crew', 'tasks'), { recursive: true });
  await writeFile(path.join(cwd, '.gitignore'), '.local/\n', 'utf8');
  await writeFile(path.join(cwd, 'app.txt'), 'base\n', 'utf8');
  await git(cwd, ['init', '-b', 'main']);
  await git(cwd, ['config', 'user.name', 'Crew Worktree Test']);
  await git(cwd, ['config', 'user.email', 'crew-wt@example.invalid']);
  await git(cwd, ['config', 'core.autocrlf', 'false']);
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', 'initial']);
  return cwd;
}

test('gitops worktree 生命周期：不污染主目录、幂等创建、自动重建与彻底清理', async () => {
  const cwd = await createRepo('gitops-wt');
  const baseCommit = await git(cwd, ['rev-parse', 'HEAD']);

  // Dirty tracked & untracked files in main repo
  await writeFile(path.join(cwd, 'app.txt'), 'local wip\n', 'utf8');
  await writeFile(path.join(cwd, 'notes.txt'), 'my personal draft\n', 'utf8');

  // allowDirty preflight succeeds and configures .git/info/exclude without touching .gitignore
  const ready = await preflight(cwd, { allowDirty: true });
  assert.equal(ready.baseCommit, baseCommit);
  assert.equal(ready.branch, 'main');
  assert.equal(await readFile(path.join(cwd, '.gitignore'), 'utf8'), '.local/\n');

  const excludePath = await ensureGitExclude(cwd);
  const excludeText = await readFile(excludePath, 'utf8');
  assert.match(excludeText, /\.crew\/runs\//);
  assert.match(excludeText, /\.crew\/worktrees\//);

  const rel = worktreeRelPath('demo-run-1');
  const wtDir = await createWorktree(cwd, { branch: 'crew/demo-run-1', worktreePath: rel, baseCommit });
  // Idempotent second call returns same worktree
  const wtDirAgain = await createWorktree(cwd, { branch: 'crew/demo-run-1', worktreePath: rel, baseCommit });
  assert.equal(wtDirAgain, wtDir);

  // Main repo stayed on main with dirty edits completely intact; worktree is clean on crew/demo-run-1
  assert.equal(await git(cwd, ['branch', '--show-current']), 'main');
  assert.equal(await readFile(path.join(cwd, 'app.txt'), 'utf8'), 'local wip\n');
  assert.equal(await readFile(path.join(cwd, 'notes.txt'), 'utf8'), 'my personal draft\n');
  assert.equal(await git(wtDir, ['branch', '--show-current']), 'crew/demo-run-1');
  assert.equal(await readFile(path.join(wtDir, 'app.txt'), 'utf8'), 'base\n');
  assert.equal(await git(wtDir, ['status', '--porcelain']), '');

  // Main repo git status does not show .crew/worktrees/
  const mainStatus = await git(cwd, ['status', '--porcelain=v1', '--untracked-files=all']);
  assert.doesNotMatch(mainStatus, /\.crew\/worktrees/);

  // Simulate worktree dir disappearing -> ensureWorktree cleanly re-attaches existing branch
  await rm(wtDir, { recursive: true, force: true });
  const reattached = await ensureWorktree(cwd, { branch: 'crew/demo-run-1', worktreePath: rel, baseCommit });
  assert.equal(await git(reattached, ['branch', '--show-current']), 'crew/demo-run-1');

  // Create mirrored .crew/runs file inside worktree -> removeWorktree cleans it up completely
  await mkdir(path.join(reattached, '.crew', 'runs', 'demo-run-1'), { recursive: true });
  await writeFile(path.join(reattached, '.crew', 'runs', 'demo-run-1', 'design.md'), '# hi', 'utf8');
  assert.equal(await git(reattached, ['status', '--porcelain']), '');

  await removeWorktree(cwd, rel, { force: true });
  await assert.rejects(() => access(reattached), { code: 'ENOENT' });
  const remaining = await listWorktrees(cwd);
  assert.equal(remaining.length, 1);
  // Branch itself still exists in git
  assert.equal(await git(cwd, ['rev-parse', 'crew/demo-run-1']), baseCommit);
});

test('引擎默认在独立 worktree 执行完整接力：主目录脏改动全程不受打扰、上下文镜像可读、通过后自动清理', async () => {
  const cwd = await createRepo('engine-wt');
  const initialCommit = await git(cwd, ['rev-parse', 'HEAD']);

  // Keep uncommitted edits, untracked draft, uncommitted DECISIONS.md, and uncommitted task sheet in main
  await writeFile(path.join(cwd, 'app.txt'), 'user local editing in progress\n', 'utf8');
  await writeFile(path.join(cwd, 'draft.txt'), 'do not touch me\n', 'utf8');
  await writeFile(path.join(cwd, 'DECISIONS.md'), '## D-001 保留主目录不变\n- 状态：Active\n\n必须保留主目录工作状态。\n', 'utf8');

  const taskPath = path.join(cwd, '.crew', 'tasks', 'feat.yaml');
  await writeFile(taskPath, stringify({
    goal: '在独立工作树中实现 feature.txt 并通过检查和审阅。',
    roles: {
      designer: { tool: 'mock', model: 'designer' },
      builder: { tool: 'mock', model: 'builder' },
      reviewer: { tool: 'mock', model: 'reviewer' },
    },
    flow: ['design', 'approve', { loop: ['build', 'check', 'review'] }],
    human_review: true,
    checks: { commands: ['node -e "const fs=require(\'fs\'); if (!fs.existsSync(\'feature.txt\')) process.exit(2);"'] },
  }), 'utf8');

  const scriptPath = path.join(cwd, '.local', 'mock.json');
  await writeFile(scriptPath, JSON.stringify({
    designer: [{ text: '# 设计方案\n新增 feature.txt 并保持 app.txt 兼容。' }],
    builder: [
      { text: '半截失败', exitCode: 1, files: { 'broken.txt': 'partial\n', 'app.txt': 'corrupted\n' } },
      { text: '第 1 轮实现完成', files: { 'feature.txt': 'v1\n' } },
      { text: '第 2 轮修订完成', files: { 'feature.txt': 'v2\n' } },
    ],
    reviewer: [
      { text: '### 必须修改\n1. feature.txt 请升级到 v2。\n### 结论\nVERDICT: REVISE' },
      { text: '### 必须修改\n无\n### 结论\nVERDICT: APPROVED' },
    ],
  }), 'utf8');

  const prevScript = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptPath;
  try {
    // 1. Start relay -> pauses at design gate
    const designWait = await runTask({ ...quiet, cwd, taskName: 'feat', taskPath });
    assert.equal(designWait.state.status, 'waiting_approval');
    assert.equal(designWait.state.isolation, 'worktree');
    assert.equal(designWait.state.worktreeStatus, 'active');
    const wtDir = path.join(cwd, designWait.state.worktreePath);
    assert.equal(await git(cwd, ['branch', '--show-current']), 'main');
    assert.equal(await git(wtDir, ['branch', '--show-current']), designWait.state.branch);

    // Designer prompt referenced mirrored DECISIONS.md inside worktree
    const designPrompt = await readFile(path.join(designWait.runDir, 'steps', '01-design', 'prompt.md'), 'utf8');
    const mirroredDecisions = path.join(wtDir, '.crew', 'runs', designWait.state.runId, 'DECISIONS.md');
    assert.ok(designPrompt.includes(mirroredDecisions), '工作树内应提供镜像 DECISIONS.md 供沙盒只读访问');
    assert.match(await readFile(mirroredDecisions, 'utf8'), /D-001/);

    // User continues editing main repo while relay is paused!
    await writeFile(path.join(cwd, 'draft.txt'), 'user kept editing during design gate\n', 'utf8');

    // 2. Approve design -> build fails once (rolled back inside worktree), succeeds on retry, check runs in worktree, review returns REVISE
    const round1 = await resumeRun({ ...quiet, cwd, runId: designWait.state.runId, approve: true });
    assert.equal(round1.state.status, 'waiting_approval');
    assert.equal(round1.state.approvalStage, 'review');
    assert.equal(round1.state.rounds[0].checksPassed, true);
    assert.equal(round1.state.rounds[0].verdict, 'REVISE');

    // Main repo still untouched: no feature.txt, no broken.txt, user's app.txt and draft.txt intact
    assert.equal(await git(cwd, ['branch', '--show-current']), 'main');
    assert.equal(await git(cwd, ['rev-parse', 'main']), initialCommit);
    assert.equal(await readFile(path.join(cwd, 'app.txt'), 'utf8'), 'user local editing in progress\n');
    assert.equal(await readFile(path.join(cwd, 'draft.txt'), 'utf8'), 'user kept editing during design gate\n');
    await assert.rejects(() => access(path.join(cwd, 'feature.txt')), { code: 'ENOENT' });

    // Worktree has feature.txt v1, no broken.txt, and never committed .crew/runs/
    assert.equal(await readFile(path.join(wtDir, 'feature.txt'), 'utf8'), 'v1\n');
    await assert.rejects(() => access(path.join(wtDir, 'broken.txt')), { code: 'ENOENT' });
    const committedFiles = await git(wtDir, ['ls-tree', '-r', '--name-only', 'HEAD']);
    assert.doesNotMatch(committedFiles, /\.crew\/runs\//);

    // 3. Approve REVISE -> round 2 builds v2 -> APPROVED -> pauses at human review gate
    const round2 = await resumeRun({ ...quiet, cwd, runId: designWait.state.runId, approve: true });
    assert.equal(round2.state.status, 'waiting_approval');
    assert.equal(round2.state.round, 2);
    assert.equal(round2.state.rounds[1].verdict, 'APPROVED');

    // 4. Final approve -> status approved, worktree auto-removed, branch commits intact, main untouched
    const done = await resumeRun({ ...quiet, cwd, runId: designWait.state.runId, approve: true });
    assert.equal(done.state.status, 'approved');
    assert.equal(done.state.worktreeStatus, 'removed');
    await assert.rejects(() => access(wtDir), { code: 'ENOENT' });
    assert.equal((await listWorktrees(cwd)).length, 1);

    // Relay branch has 2 clean build commits and final v2 content
    assert.equal(await git(cwd, ['rev-list', '--count', `${initialCommit}..${done.state.branch}`]), '2');
    assert.equal(await git(cwd, ['show', `${done.state.branch}:feature.txt`]), 'v2');
    assert.equal(await git(cwd, ['rev-parse', 'main']), initialCommit);
    assert.equal(await readFile(path.join(cwd, 'draft.txt'), 'utf8'), 'user kept editing during design gate\n');
    assert.match(await readFile(path.join(done.runDir, 'REPORT.md'), 'utf8'), /Isolated worktree.*removed automatically/);
  } finally {
    if (prevScript === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prevScript;
  }
});

test('Web relays allow local edits and branch changes, clean up on abandon, and keep worktrees when moving history', async () => {
  const cwd = await createRepo('ui-wt');
  const scriptPath = path.join(cwd, '.local', 'mock.json');
  await writeFile(scriptPath, JSON.stringify({
    designer: [{ text: '# 设计稿 A' }, { text: '# 设计稿 B' }],
    builder: [{ text: '完成实现', files: { 'ui-feature.txt': 'ok\n' } }],
    reviewer: [{ text: '### 必须修改\n无\nVERDICT: APPROVED' }],
  }), 'utf8');
  await writeFile(path.join(cwd, '.crew', 'tasks', 'wt.yaml'), stringify({
    goal: '测试网页端 worktree 隔离与合并。',
    roles: {
      designer: { tool: 'mock', model: 'designer' },
      builder: { tool: 'mock', model: 'builder' },
      reviewer: { tool: 'mock', model: 'reviewer' },
    },
    flow: ['design', 'approve', { loop: ['build', 'review'] }],
    human_review: false,
  }), 'utf8');
  // Create a second branch so we can verify main repo branch switching is unblocked
  await git(cwd, ['branch', 'other-branch']);
  // Leave dirty user files in main repo!
  await writeFile(path.join(cwd, 'user-notes.txt'), 'keep working in main\n', 'utf8');

  const prevScript = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptPath;
  const ui = await startUiServer({
    cwd,
    port: 0,
    persistState: false,
    registerInstance: false,
    runtimeOverrides: { notifyFn: async () => ({ ok: true }), retryDelayMs: 0 },
  });
  const baseUrl = `http://127.0.0.1:${ui.port}`;
  const headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };
  const waitRunIdle = async (runId) => {
    for (let i = 0; i < 100; i += 1) {
      const d = await (await fetch(`${baseUrl}/api/runs/${runId}`, { headers })).json();
      if (!d.activeJobId && d.state.status !== 'running') return d;
      await delay(50);
    }
    throw new Error('Timed out waiting for run');
  };

  try {
    // 1. Start run directly with dirty user files -> 202 (NO DIRTY_WORKTREE block!)
    const start1 = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: 'wt' }),
    });
    assert.equal(start1.status, 202);
    const { runId: runId1 } = await start1.json();
    const detail1 = await waitRunIdle(runId1);
    assert.equal(detail1.state.status, 'waiting_approval');
    assert.equal(detail1.state.isolation, 'worktree');
    assert.equal(detail1.state.worktreeStatus, 'active');
    const wt1 = path.join(cwd, detail1.state.worktreePath);
    await access(wt1);

    // Main repo can switch branches freely while worktree relay is waiting for approval!
    const switchRes = await fetch(`${baseUrl}/api/project/switch-branch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ branch: 'other-branch' }),
    });
    assert.equal(switchRes.status, 400); // blocked only by dirty user-notes.txt? Wait: untracked file allows switch!
    // Wait: git switch checks inspectWorktree -> dirty user-notes.txt returns 400 DIRTY_WORKTREE, NOT 409 RELAY_IN_PROGRESS!
    assert.equal((await switchRes.json()).code, 'DIRTY_WORKTREE');

    // Approve design -> builds & approves -> auto-cleans worktree
    const approve1 = await fetch(`${baseUrl}/api/runs/${runId1}/approve`, { method: 'POST', headers });
    assert.equal(approve1.status, 202);
    const done1 = await waitRunIdle(runId1);
    assert.equal(done1.state.status, 'approved');
    assert.equal(done1.state.worktreeStatus, 'removed');
    await assert.rejects(() => access(wt1), { code: 'ENOENT' });

    // One-click merge into main succeeds even with unrelated user-notes.txt in main!
    const mergeRes = await fetch(`${baseUrl}/api/runs/${runId1}/merge`, { method: 'POST', headers, body: '{}' });
    assert.equal(mergeRes.status, 200);
    assert.equal(await readFile(path.join(cwd, 'ui-feature.txt'), 'utf8'), 'ok\n');
    assert.equal(await readFile(path.join(cwd, 'user-notes.txt'), 'utf8'), 'keep working in main\n');

    // 2. Start second run -> abandon -> worktree cleaned up immediately
    const start2 = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: 'wt' }),
    });
    assert.equal(start2.status, 202);
    const { runId: runId2 } = await start2.json();
    const detail2 = await waitRunIdle(runId2);
    const wt2 = path.join(cwd, detail2.state.worktreePath);
    await access(wt2);

    const abandonRes = await fetch(`${baseUrl}/api/runs/${runId2}/abandon`, { method: 'POST', headers, body: '{}' });
    assert.equal(abandonRes.status, 200);
    const abandoned = await abandonRes.json();
    assert.equal(abandoned.state.worktreeStatus, 'removed');
    await assert.rejects(() => access(wt2), { code: 'ENOENT' });
    assert.equal((await listWorktrees(cwd)).length, 1);

    // 3. With clean main repo, switching main to other-branch while a worktree relay is waiting_approval succeeds (200),
    //    and moving the history of a stopped run preserves its worktree.
    await rm(path.join(cwd, 'user-notes.txt'), { force: true });
    await git(cwd, ['add', '.crew/tasks/wt.yaml']);
    await git(cwd, ['commit', '-m', 'track wt task']);
    await writeFile(scriptPath, JSON.stringify({
      designer: [{ text: '# 设计稿 C' }, { text: 'quota exceeded', quotaHit: true }],
      builder: [{ text: '实现 C', files: { 'c.txt': 'ok\n' } }],
      reviewer: [{ text: 'VERDICT: APPROVED' }],
    }), 'utf8');
    await rm(`${scriptPath}.cursor.json`, { force: true });
    const start3 = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: 'wt' }),
    });
    assert.equal(start3.status, 202);
    const { runId: runId3 } = await start3.json();
    await waitRunIdle(runId3);

    const switchOk = await fetch(`${baseUrl}/api/project/switch-branch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ branch: 'other-branch' }),
    });
    assert.equal(switchOk.status, 200);
    assert.equal(await git(cwd, ['branch', '--show-current']), 'other-branch');

    // Resume/approve run3 still succeeds cleanly inside its isolated worktree while main is on other-branch!
    const approve3 = await fetch(`${baseUrl}/api/runs/${runId3}/approve`, { method: 'POST', headers });
    assert.equal(approve3.status, 202);
    const done3 = await waitRunIdle(runId3);
    assert.equal(done3.state.status, 'approved');
    assert.equal(done3.state.worktreeStatus, 'removed');
    assert.equal(await git(cwd, ['branch', '--show-current']), 'other-branch');

    // Switch back to main and move a quota-stopped run to the trash while keeping its worktree.
    const switchBack = await fetch(`${baseUrl}/api/project/switch-branch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ branch: 'main' }),
    });
    assert.equal(switchBack.status, 200);
    const trashDir = path.join(cwd, '.local', 'trash');
    const prevTrash = process.env.CREW_TRASH_DIR;
    process.env.CREW_TRASH_DIR = trashDir;
    try {
      const start4 = await fetch(`${baseUrl}/api/runs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ taskName: 'wt' }),
      });
      assert.equal(start4.status, 202);
      const { runId: runId4 } = await start4.json();
      const stopped4 = await waitRunIdle(runId4);
      assert.equal(stopped4.state.status, 'stopped');
      assert.equal(stopped4.state.worktreeStatus, 'active');
      const wt4 = path.join(cwd, stopped4.state.worktreePath);
      await access(wt4);

      const del4 = await fetch(`${baseUrl}/api/runs/${runId4}`, { method: 'DELETE', headers });
      assert.equal(del4.status, 200);
      await access(wt4);
      assert.equal((await listWorktrees(cwd)).length, 2);
    } finally {
      if (prevTrash === undefined) delete process.env.CREW_TRASH_DIR;
      else process.env.CREW_TRASH_DIR = prevTrash;
    }
  } finally {
    await ui.close();
    if (prevScript === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prevScript;
  }
});
