import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { access, mkdir, mkdtemp, writeFile, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import { execute } from '../src/adapters/process.js';
import { startUiServer } from '../src/ui/server.js';

const root = fileURLToPath(new URL('..', import.meta.url));
await mkdir(path.join(root, '.local', 'tests'), { recursive: true });
const area = await mkdtemp(path.join(root, '.local', 'tests', 'ui-'));

async function git(cwd, args) {
  const result = await execute('git', args, { cwd, timeoutMs: 20_000 });
  assert.equal(result.exitCode, 0, `git ${args.join(' ')}\n${result.stderr}`);
  return result.stdout.trim();
}

async function setupProject(script, extra = {}) {
  const cwd = await mkdtemp(path.join(area, 'project-'));
  await mkdir(path.join(cwd, '.local'), { recursive: true });
  await mkdir(path.join(cwd, '.crew', 'tasks'), { recursive: true });
  await writeFile(path.join(cwd, '.gitignore'), '.local/\n.crew/runs/\n.crew/meetings/\n', 'utf8');
  await writeFile(path.join(cwd, 'README.md'), '# UI Test Project\n', 'utf8');
  await writeFile(path.join(cwd, '.crew', 'meeting.yaml'), stringify({
    participants: [{ tool: 'mock', model: 'a' }, { tool: 'mock', model: 'b' }],
    summarizer: { tool: 'mock', model: 's' },
    timeout_minutes: 5,
  }), 'utf8');
  await writeFile(path.join(cwd, '.crew', 'tasks', 'demo.yaml'), stringify({
    goal: '完成一个小功能并通过审阅。',
    roles: {
      designer: { tool: 'mock', model: 'designer' },
      builder: { tool: 'mock', model: 'builder' },
      reviewer: { tool: 'mock', model: 'reviewer' },
    },
    flow: ['design', 'approve', { loop: ['build', 'check', 'review'] }],
    human_review: true,
    checks: { commands: ['node -e "process.exit(0)"'] },
    review_checklist: ['代码有改动且检查通过'],
  }), 'utf8');

  const distDir = path.join(cwd, '.local', 'dist');
  await mkdir(distDir, { recursive: true });
  await writeFile(path.join(distDir, 'index.html'), '<!doctype html><html><body>crew-ui-ok</body></html>', 'utf8');

  const scriptFile = path.join(cwd, '.local', 'mock.json');
  await writeFile(scriptFile, JSON.stringify(script), 'utf8');

  await git(cwd, ['init', '-b', 'main']);
  await git(cwd, ['config', 'user.name', 'Crew UI Test']);
  await git(cwd, ['config', 'user.email', 'crew-ui-test@example.invalid']);
  await git(cwd, ['config', 'core.autocrlf', 'false']);
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', 'initial']);

  const prevScript = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptFile;

  const ui = await startUiServer({
    cwd,
    port: 0,
    distDir,
    runtimeOverrides: {
      notifyFn: async () => ({ ok: true }),
      retryDelayMs: 0,
      progressIntervalMs: 60_000,
    },
    ...extra,
  });

  const baseUrl = `http://127.0.0.1:${ui.port}`;
  const cleanup = async () => {
    await ui.close();
    if (prevScript === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prevScript;
  };
  return { cwd, ui, baseUrl, cleanup };
}

async function connectSse(url) {
  const controller = new AbortController();
  const events = [];
  const res = await fetch(url, { signal: controller.signal });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const done = (async () => {
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done: eof } = await reader.read();
      if (eof) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let event = 'message';
        let data = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (data) events.push({ event, data: JSON.parse(data) });
      }
    }
  })().catch(error => {
    if (error.name !== 'AbortError' && error?.code !== 'UND_ERR_ABORTED') throw error;
  });
  return {
    events,
    close: async () => {
      controller.abort();
      try { await reader.cancel(); } catch { /* ignore */ }
      await done;
    },
  };
}

async function waitForEvent(events, predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = events.find(predicate);
    if (found) return found;
    await delay(25);
  }
  throw new Error(`等待 SSE 事件超时。已收到：${JSON.stringify(events.map(e => e.event))}`);
}

test('ui-1 令牌鉴权、Cookie 会话、跨源拦截与静态页服务', async () => {
  const { baseUrl, ui, cleanup } = await setupProject({});
  try {
    // Static root serves HTML without API auth
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /crew-ui-ok/);

    // Missing token -> 401
    const unauth = await fetch(`${baseUrl}/api/meta`);
    assert.equal(unauth.status, 401);

    // Bad token -> 401
    const badLogin = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'wrong-token' }),
    });
    assert.equal(badLogin.status, 401);

    // Foreign Origin -> 403
    const evilOrigin = await fetch(`${baseUrl}/api/meta`, {
      headers: { Origin: 'https://evil.example', Authorization: `Bearer ${ui.token}` },
    });
    assert.equal(evilOrigin.status, 403);

    // Exchange valid token for HttpOnly; SameSite=Strict cookie
    const login = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: ui.token }),
    });
    assert.equal(login.status, 200);
    const setCookie = login.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    const cookieHeader = setCookie.split(';')[0];

    const metaRes = await fetch(`${baseUrl}/api/meta`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(metaRes.status, 200);
    const meta = await metaRes.json();
    assert.equal(meta.branch, 'main');
    assert.equal(meta.hasDecisions, false);
  } finally {
    await cleanup();
  }
});

test('ui-2 会审创建、SSE 推送、定向追问、预览与写入 DECISIONS.md 及路径穿越拒绝', async () => {
  const { cwd, baseUrl, ui, cleanup } = await setupProject({
    a: [{ text: '方案 A：建议拆模块。' }],
    b: [{ text: '方案 B：建议保留单文件。' }, { text: '方案 B 补充细节：先改入口。' }],
    s: [
      { text: '### 一致\n先写测试。\n### 分歧\n模块粒度。\n### 推荐\n采用方案 B。\n### 决议草稿\n标题：暂用单文件方案\n决定暂用方案 B。' },
      { text: '### 一致\n先改入口。\n### 分歧\n无\n### 推荐\n照 B 执行。\n### 决议草稿\n标题：先改入口模块\n先改入口再拆。' },
    ],
  });
  const sse = await connectSse(`${baseUrl}/api/events?token=${ui.token}`);
  const headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };
  try {
    const createRes = await fetch(`${baseUrl}/api/meetings`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ question: '下一步怎么改造？' }),
    });
    assert.equal(createRes.status, 202);
    const { jobId, meetingId } = await createRes.json();
    assert.match(meetingId, /^ask-/);

    const finished = await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === jobId);
    assert.equal(finished.data.status, 'done');

    const listRes = await fetch(`${baseUrl}/api/meetings`, { headers });
    const listData = await listRes.json();
    assert.equal(listData.meetings.length, 1);
    assert.equal(listData.meetings[0].meetingId, meetingId);
    assert.equal(listData.meetings[0].status, 'done');

    const detailRes = await fetch(`${baseUrl}/api/meetings/${meetingId}`, { headers });
    const detail = await detailRes.json();
    assert.equal(detail.roundQuestions[1], '下一步怎么改造？');
    assert.match(detail.roundAnswers[1]['mock-a'], /方案 A/);
    assert.match(detail.roundAnswers[1]['mock-b'], /方案 B/);
    assert.match(detail.roundSummaries[1], /采用方案 B/);

    // Path traversal rejected
    const badFile = await fetch(`${baseUrl}/api/meetings/${meetingId}/file?path=../../package.json`, { headers });
    assert.equal(badFile.status, 403);

    // Follow up only mock-b
    const askRes = await fetch(`${baseUrl}/api/meetings/${meetingId}/ask`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ question: '具体先改哪里？', to: 'mock-b' }),
    });
    assert.equal(askRes.status, 202);
    const askJob = await askRes.json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === askJob.jobId);

    const detail2 = await (await fetch(`${baseUrl}/api/meetings/${meetingId}`, { headers })).json();
    assert.equal(detail2.meeting.rounds.length, 2);
    assert.deepEqual(detail2.meeting.rounds[1].to, ['mock-b']);
    assert.match(detail2.roundAnswers[2]['mock-b'], /先改入口/);

    // Preview decision does not write DECISIONS.md
    const previewRes = await fetch(`${baseUrl}/api/meetings/${meetingId}/decide/preview`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ adopt: 'mock-b' }),
    });
    assert.equal(previewRes.status, 200);
    const preview = await previewRes.json();
    assert.equal(preview.nextId, 'D-001');
    assert.equal(preview.adoptedFrom, 'mock-b');
    assert.equal(preview.round, 2);
    assert.match(preview.markdownBlock, /## D-001 先改入口模块/);

    const decisionsBefore = await (await fetch(`${baseUrl}/api/decisions`, { headers })).json();
    assert.equal(decisionsBefore.exists, false);

    // Commit edited decision
    const commitRes = await fetch(`${baseUrl}/api/meetings/${meetingId}/decide`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: '确认先改入口，再补测试。', title: '确认先改入口' }),
    });
    assert.equal(commitRes.status, 200);
    const committed = await commitRes.json();
    assert.equal(committed.id, 'D-001');
    assert.match(committed.gitCommand, /DECISIONS\.md/);

    const ledger = await readFile(path.join(cwd, 'DECISIONS.md'), 'utf8');
    assert.match(ledger, /## D-001 确认先改入口/);
    assert.match(ledger, /确认先改入口，再补测试/);
  } finally {
    await cleanup();
    await sse.close();
  }
});

test('ui-3 中止进行中会审后立即释放锁并允许补跑', async () => {
  const { baseUrl, ui, cleanup } = await setupProject({
    a: [{ text: '第一轮慢回答 A', delayMs: 8000 }, { text: '补跑回答 A' }],
    b: [{ text: '第一轮慢回答 B', delayMs: 8000 }, { text: '补跑回答 B' }],
    s: [{ text: '### 一致\n完成\n### 分歧\n无\n### 推荐\n继续\n### 决议草稿\n标题：补跑完成\n补跑完成。' }],
  });
  const sse = await connectSse(`${baseUrl}/api/events?token=${ui.token}`);
  const headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };
  try {
    const createRes = await fetch(`${baseUrl}/api/meetings`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ question: '测试中止与补跑' }),
    });
    assert.equal(createRes.status, 202);
    const { jobId, meetingId } = await createRes.json();

    // Cancel immediately while workers are sleeping in delayMs
    await delay(120);
    const cancelRes = await fetch(`${baseUrl}/api/jobs/${jobId}/cancel`, { method: 'POST', headers });
    assert.equal(cancelRes.status, 200);
    const cancelled = await cancelRes.json();
    assert.equal(cancelled.status, 'cancelled');

    const interruptedDetail = await (await fetch(`${baseUrl}/api/meetings/${meetingId}`, { headers })).json();
    assert.equal(interruptedDetail.meeting.rounds[0].status, 'interrupted');

    // Immediately retry without IPC lock collision
    const retryRes = await fetch(`${baseUrl}/api/meetings/${meetingId}/retry`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(retryRes.status, 202);
    const retryJob = await retryRes.json();
    const retryDone = await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === retryJob.jobId);
    assert.equal(retryDone.data.status, 'done');

    const finalDetail = await (await fetch(`${baseUrl}/api/meetings/${meetingId}`, { headers })).json();
    assert.equal(finalDetail.meeting.rounds[0].status, 'done');
    assert.match(finalDetail.roundAnswers[1]['mock-a'], /补跑回答 A/);
  } finally {
    await cleanup();
    await sse.close();
  }
});

test('ui-4 接力启动、设计批准、人工退回、最终批准与读取 Diff/报告/截图安全', async () => {
  const { cwd, baseUrl, ui, cleanup } = await setupProject({
    designer: [{ text: '# 设计稿\n新增 src/app.js' }],
    builder: [
      { text: '第 1 轮实现', files: { 'src/app.js': 'export const v = 1;\n' } },
      { text: '第 2 轮按人工意见修改', files: { 'src/app.js': 'export const v = 2;\n' } },
    ],
    reviewer: [
      { text: '### 验收清单\n通过\n### 必须修改\n无\n### 结论\nVERDICT: APPROVED' },
      { text: '### 验收清单\n通过\n### 必须修改\n无\n### 结论\nVERDICT: APPROVED' },
    ],
  });
  const sse = await connectSse(`${baseUrl}/api/events?token=${ui.token}`);
  const headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };
  try {
    // Tasks & defaults endpoints
    const tasks = await (await fetch(`${baseUrl}/api/tasks`, { headers })).json();
    assert.equal(tasks.tasks.length, 1);
    assert.equal(tasks.tasks[0].name, 'demo');
    assert.equal(tasks.tasks[0].valid, true);

    const dryRun = await (await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: 'demo', dryRun: true }),
    })).json();
    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.role, 'designer');

    // Start run -> pauses at design approval gate
    const startRes = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: 'demo' }),
    });
    assert.equal(startRes.status, 202);
    const { jobId: job1, runId } = await startRes.json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === job1);

    const run1 = await (await fetch(`${baseUrl}/api/runs/${runId}`, { headers })).json();
    assert.equal(run1.state.status, 'waiting_approval');
    assert.equal(run1.state.approvalStage, 'design');
    assert.equal(run1.hasDesign, true);

    // Approve design -> runs round 1 -> pauses at human review gate
    const app1 = await (await fetch(`${baseUrl}/api/runs/${runId}/approve`, { method: 'POST', headers })).json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === app1.jobId);

    const run2 = await (await fetch(`${baseUrl}/api/runs/${runId}`, { headers })).json();
    assert.equal(run2.state.status, 'waiting_approval');
    assert.equal(run2.state.approvalStage, 'review');
    assert.equal(run2.checksByRound[1].passed, true);

    // Read diff-1.patch & reject traversal
    const diffRes = await fetch(`${baseUrl}/api/runs/${runId}/file?path=checks/diff-1.patch`, { headers });
    assert.equal(diffRes.status, 200);
    assert.match((await diffRes.json()).content, /src\/app\.js/);

    const badRunFile = await fetch(`${baseUrl}/api/runs/${runId}/file?path=../../package.json`, { headers });
    assert.equal(badRunFile.status, 403);
    const badShot = await fetch(`${baseUrl}/api/runs/${runId}/shot/..%2Fstate.json`, { headers });
    assert.equal(badShot.status, 400);

    // Human revise with note -> runs round 2 -> pauses at review gate
    const rev = await (await fetch(`${baseUrl}/api/runs/${runId}/revise`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ note: '请把 v 改成 2' }),
    })).json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === rev.jobId);

    const run3 = await (await fetch(`${baseUrl}/api/runs/${runId}`, { headers })).json();
    assert.equal(run3.state.status, 'waiting_approval');
    assert.equal(run3.state.round, 2);
    assert.equal(run3.roundArtifacts[1].humanReviewPath, 'reviews/human-review-1.md');

    // Final approve -> approved!
    const app2 = await (await fetch(`${baseUrl}/api/runs/${runId}/approve`, { method: 'POST', headers })).json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === app2.jobId);

    const run4 = await (await fetch(`${baseUrl}/api/runs/${runId}`, { headers })).json();
    assert.equal(run4.state.status, 'approved');
    assert.equal(run4.hasReport, true);

    const report = await (await fetch(`${baseUrl}/api/runs/${runId}/file?path=REPORT.md`, { headers })).json();
    assert.match(report.content, /Status: approved/);

    // Web UI mode automatically returned HEAD back to original main branch before merge
    const metaAfterApprove = await (await fetch(`${baseUrl}/api/meta`, { headers })).json();
    assert.equal(metaAfterApprove.branch, 'main');
    await assert.rejects(() => access(path.join(cwd, 'src', 'app.js')), { code: 'ENOENT' });

    // One-click merge brings the approved branch changes onto main
    const mergeRes = await fetch(`${baseUrl}/api/runs/${runId}/merge`, { method: 'POST', headers, body: '{}' });
    assert.equal(mergeRes.status, 200);
    const merged = await mergeRes.json();
    assert.equal(merged.state.mergedInto, 'main');
    assert.ok(merged.state.mergedAt);
    const mainFileExists = await readFile(path.join(cwd, 'src', 'app.js'), 'utf8');
    assert.match(mainFileExists, /v = 2/);

    // Verify human revision path is wrapped in backticks (Markdown-safe on Windows)
    const humanRev = await (await fetch(`${baseUrl}/api/runs/${runId}/file?path=reviews/human-review-1.md`, { headers })).json();
    assert.match(humanRev.content, /Model review at `[^`]+`/);
  } finally {
    await cleanup();
    await sse.close();
  }
});

test('ui-5 空项目启动器模式、引导检测、一键初始化 Git/.crew、保存配置、新建任务单与停止服务', async () => {
  const sandbox = await mkdtemp(path.join(area, 'launcher-'));
  const stateDir = path.join(sandbox, 'state');
  const distDir = path.join(sandbox, 'dist');
  // Create plainDir in os.tmpdir() so it is genuinely outside crew's git repository
  const plainDir = await mkdtemp(path.join(os.tmpdir(), 'crew-plain-'));
  const gitRepo = path.join(sandbox, 'git-app');
  const subDir = path.join(gitRepo, 'src', 'nested');
  const scriptFile = path.join(sandbox, 'mock.json');

  await mkdir(stateDir, { recursive: true });
  await mkdir(distDir, { recursive: true });
  await mkdir(subDir, { recursive: true });
  await writeFile(path.join(distDir, 'index.html'), '<!doctype html><html><body>launcher-ok</body></html>', 'utf8');
  await writeFile(path.join(plainDir, 'notes.txt'), 'hello', 'utf8');
  await writeFile(path.join(gitRepo, 'README.md'), '# Git App\n', 'utf8');
  await git(gitRepo, ['init', '-b', 'main']);
  await git(gitRepo, ['config', 'user.name', 'Crew UI Test']);
  await git(gitRepo, ['config', 'user.email', 'crew-ui-test@example.invalid']);
  await git(gitRepo, ['add', 'README.md']);
  await git(gitRepo, ['commit', '-m', 'init']);

  await writeFile(scriptFile, JSON.stringify({
    a: [{ text: '慢速回答', delayMs: 3000 }],
    b: [{ text: '普通回答 B' }],
  }), 'utf8');
  const prevScript = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptFile;

  const ui = await startUiServer({
    cwd: null,
    port: 0,
    distDir,
    allowEmptyProject: true,
    persistState: true,
    registerInstance: true,
    stateDir,
    runtimeOverrides: {
      browseFolder: async () => plainDir,
      notifyFn: async () => ({ ok: true }),
      retryDelayMs: 0,
      progressIntervalMs: 60_000,
    },
  });
  const baseUrl = `http://127.0.0.1:${ui.port}`;
  const headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };

  try {
    // 1. Instance file & /api/health
    const instRaw = JSON.parse(await readFile(path.join(stateDir, 'ui-instance.json'), 'utf8'));
    assert.equal(instRaw.pid, process.pid);
    assert.equal(instRaw.port, ui.port);
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.app, 'crew-ui');

    // 2. Empty state endpoints & /api/env
    const meta0 = await (await fetch(`${baseUrl}/api/meta`, { headers })).json();
    assert.equal(meta0.hasProject, false);
    assert.equal(meta0.projectName, null);
    assert.deepEqual(meta0.recentProjects, []);
    const emptyMeetings = await (await fetch(`${baseUrl}/api/meetings`, { headers })).json();
    assert.deepEqual(emptyMeetings.meetings, []);
    const emptyRuns = await (await fetch(`${baseUrl}/api/runs`, { headers })).json();
    assert.deepEqual(emptyRuns.runs, []);

    const envRes = await (await fetch(`${baseUrl}/api/env`, { headers })).json();
    assert.equal(envRes.node.ok, true);
    assert.equal(envRes.git.ok, true);
    assert.deepEqual(envRes.tools.map(t => t.tool), ['claude', 'codex', 'agy', 'grok']);

    // 3. Browse & inspect & safe bootstrap
    const browseRes = await (await fetch(`${baseUrl}/api/project/browse`, { method: 'POST', headers, body: '{}' })).json();
    assert.equal(browseRes.cancelled, false);
    assert.equal(browseRes.path, plainDir);

    const inspectPlain = await (await fetch(`${baseUrl}/api/project/inspect`, {
      method: 'POST', headers, body: JSON.stringify({ path: plainDir }),
    })).json();
    assert.equal(inspectPlain.isGitRepo, false);
    assert.equal(inspectPlain.canBootstrapGit, true);

    const selectPlain = await fetch(`${baseUrl}/api/project/select`, {
      method: 'POST', headers, body: JSON.stringify({ path: plainDir }),
    });
    assert.equal(selectPlain.status, 400);
    assert.equal((await selectPlain.json()).code, 'NOT_GIT_REPO');

    const rootUnsafe = await fetch(`${baseUrl}/api/project/bootstrap`, {
      method: 'POST', headers, body: JSON.stringify({ path: path.parse(sandbox).root }),
    });
    assert.equal(rootUnsafe.status, 400);
    assert.equal((await rootUnsafe.json()).code, 'UNSAFE_DIR');

    const bootstrapped = await (await fetch(`${baseUrl}/api/project/bootstrap`, {
      method: 'POST', headers, body: JSON.stringify({ path: plainDir }),
    })).json();
    assert.equal(bootstrapped.ok, true);
    assert.equal(bootstrapped.meta.hasProject, true);
    assert.equal(bootstrapped.meta.hasCrewDir, true);
    assert.equal(bootstrapped.meta.recentProjects.length, 1);

    // 4. Select subdirectory resolves to repo root & one-click init
    const switched = await (await fetch(`${baseUrl}/api/project/select`, {
      method: 'POST', headers, body: JSON.stringify({ path: subDir }),
    })).json();
    assert.equal(switched.cwd, await realpath(gitRepo));
    assert.equal(switched.hasCrewDir, false);
    assert.equal(switched.recentProjects.length, 2);

    const headBeforeInit = await git(gitRepo, ['rev-parse', 'HEAD']);
    const inited = await (await fetch(`${baseUrl}/api/project/init`, { method: 'POST', headers, body: '{}' })).json();
    assert.equal(inited.ok, true);
    assert.equal(await git(gitRepo, ['rev-parse', 'HEAD']), headBeforeInit);
    await assert.rejects(access(path.join(gitRepo, '.crew', 'meeting.yaml')), { code: 'ENOENT' });
    await access(path.join(gitRepo, '.crew', 'tasks', 'example.yaml'));

    // 5. Save meeting config & create relay task sheet via UI APIs
    const savedCfg = await (await fetch(`${baseUrl}/api/config/meeting`, {
      method: 'POST', headers, body: JSON.stringify({ participants: ['mock:a', 'mock:b'] }),
    })).json();
    assert.equal(savedCfg.ok, true);
    assert.equal(savedCfg.config.participants.length, 2);

    const createdTask = await (await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'ui-created',
        goal: '从网页新建的任务单',
        designer: 'mock:a',
        builder: 'mock:b',
        reviewer: 'mock:a',
        includeDesign: true,
        approveDesign: true,
        humanReview: true,
        maxRounds: 3,
        commands: ['node -e "process.exit(0)"'],
      }),
    })).json();
    assert.equal(createdTask.ok, true);
    const tasksList = await (await fetch(`${baseUrl}/api/tasks`, { headers })).json();
    const uiTask = tasksList.tasks.find(t => t.name === 'ui-created');
    assert.ok(uiTask && uiTask.valid);
    assert.equal(uiTask.sheet.stop_when.max_rounds, 3);
    assert.ok(uiTask.sheet.flow.includes('approve'));

    const envComplianceRes = await (await fetch(`${baseUrl}/api/env`, { headers })).json();
    assert.equal(envComplianceRes.agyTransport, 'acp');
    assert.ok(['oauth-personal', 'gemini-api-key', 'oauth-business'].includes(envComplianceRes.agyAuthMode));
    assert.ok(Array.isArray(envComplianceRes.proxyEnvWarnings));

    const defaultsRes = await (await fetch(`${baseUrl}/api/config/defaults`, { headers })).json();
    assert.equal(defaultsRes.agyTransport, 'acp');
    assert.equal(defaultsRes.agyAuthMode, envComplianceRes.agyAuthMode);

    const badTaskRes = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'bad-agy-model',
        goal: '不应允许',
        builder: 'mock:b',
        reviewer: 'agy:claude-sonnet-5-5',
        includeDesign: false,
      }),
    });
    assert.equal(badTaskRes.status, 400);

    // 6. Active job blocks switching & shutdown until cancelled; clean shutdown clears ui-instance.json
    const startSlow = await (await fetch(`${baseUrl}/api/meetings`, {
      method: 'POST', headers, body: JSON.stringify({ question: '测试运行期间锁定', participants: ['mock:a', 'mock:b'], noSummary: true }),
    })).json();
    const blockedSwitch = await fetch(`${baseUrl}/api/project/select`, {
      method: 'POST', headers, body: JSON.stringify({ path: plainDir }),
    });
    assert.equal(blockedSwitch.status, 409);

    const blockedStop = await fetch(`${baseUrl}/api/server/shutdown`, { method: 'POST', headers, body: '{}' });
    assert.equal(blockedStop.status, 409);

    await fetch(`${baseUrl}/api/jobs/${startSlow.jobId}/cancel`, { method: 'POST', headers });
    const closedPromise = new Promise(resolve => ui.server.once('close', resolve));
    const stopOk = await fetch(`${baseUrl}/api/server/shutdown`, { method: 'POST', headers, body: '{}' });
    assert.equal(stopOk.status, 200);
    await closedPromise;
    await assert.rejects(() => access(path.join(stateDir, 'ui-instance.json')));
  } finally {
    await ui.close();
    if (prevScript === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prevScript;
    await rm(plainDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('ui-6 git-prepare、crew配置静默提交、stash自动放回、设计版本历史、等待审批锁分支与放弃接力', async () => {
  const { cwd, baseUrl, ui, cleanup } = await setupProject({
    designer: [{ text: '# 设计 v1' }, { text: '# 设计 v2 修订版' }, { text: '# 静默接力设计' }],
    builder: [{ text: '实现', files: { 'ok.txt': '1\n' } }],
    reviewer: [{ text: 'VERDICT: APPROVED' }],
  });
  const sse = await connectSse(`${baseUrl}/api/events?token=${ui.token}`);
  const headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };
  try {
    // Save unified defaults (meeting participants + relayRoles)
    const saveDefRes = await fetch(`${baseUrl}/api/config/defaults`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        participants: ['mock:a'],
        relayRoles: { designer: 'mock:designer', builder: 'mock:builder', reviewer: 'mock:reviewer' },
      }),
    });
    assert.equal(saveDefRes.status, 200);
    const savedDef = await saveDefRes.json();
    assert.equal(savedDef.relayRoles.builder.model, 'builder');

    // Crew-managed task sheet + user dirty notes.txt -> 400 DIRTY_WORKTREE focuses userFiles while reporting crewFiles
    await writeFile(path.join(cwd, '.crew', 'tasks', 'fresh.yaml'), stringify({
      goal: '测试暂存自动恢复与设计修订',
      roles: { designer: { tool: 'mock', model: 'designer' }, builder: { tool: 'mock', model: 'builder' }, reviewer: { tool: 'mock', model: 'reviewer' } },
      flow: ['design', 'approve', { loop: ['build', 'review'] }],
      human_review: true,
    }), 'utf8');
    await writeFile(path.join(cwd, 'notes.txt'), 'important local draft\n', 'utf8');

    const dirtyStart = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: 'fresh', isolation: 'branch' }),
    });
    assert.equal(dirtyStart.status, 400);
    const dirtyErr = await dirtyStart.json();
    assert.equal(dirtyErr.code, 'DIRTY_WORKTREE');
    assert.ok(dirtyErr.details.crewFiles.length >= 2);
    assert.deepEqual(dirtyErr.details.userFiles, ['notes.txt']);

    // One-click stash commits crew files and stashes ONLY user notes.txt in a single call
    const prepRes = await fetch(`${baseUrl}/api/project/git-prepare`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'stash' }),
    });
    assert.equal(prepRes.status, 200);
    const prep = await prepRes.json();
    assert.equal(prep.result.stashed, true);
    assert.ok(prep.result.stashTag);
    await assert.rejects(() => access(path.join(cwd, 'notes.txt')));

    // Start run passing stashedUserChanges -> waits at design gate (designVersion = 1)
    const started = await (await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: 'fresh', isolation: 'branch', stashedUserChanges: prep.result }),
    })).json();
    assert.ok(started.runId);
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === started.jobId);

    // Switching branch via API while relay is waiting for approval returns 409 RELAY_IN_PROGRESS
    const switchBlocked = await fetch(`${baseUrl}/api/project/switch-branch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ branch: 'main' }),
    });
    assert.equal(switchBlocked.status, 409);
    const switchBlockedBody = await switchBlocked.json();
    assert.equal(switchBlockedBody.code, 'RELAY_IN_PROGRESS');

    // Revise design at design gate -> archives design-history/v1.md and bumps designVersion = 2
    const revDesign = await fetch(`${baseUrl}/api/runs/${started.runId}/revise`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ note: '请细化接口定义' }),
    });
    assert.equal(revDesign.status, 202);
    const revJob = await revDesign.json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === revJob.jobId);
    const runDetail2 = await (await fetch(`${baseUrl}/api/runs/${started.runId}`, { headers })).json();
    assert.equal(runDetail2.state.designVersion, 2);
    assert.equal(runDetail2.state.designRevisions[0].previousPath, 'design-history/v1.md');
    const prevDesign = await (await fetch(`${baseUrl}/api/runs/${started.runId}/file?path=design-history/v1.md`, { headers })).json();
    assert.equal(prevDesign.content, '# 设计 v1');
    const designFile = await (await fetch(`${baseUrl}/api/runs/${started.runId}/file?path=design.md`, { headers })).json();
    assert.equal(designFile.content, '# 设计 v2 修订版');

    // Abandon relay -> marks stopped('abandoned'), auto-returns to main, and auto-restores notes.txt
    const abandon = await fetch(`${baseUrl}/api/runs/${started.runId}/abandon`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.equal(abandon.status, 200);
    const abandoned = await abandon.json();
    assert.equal(abandoned.state.status, 'stopped');
    assert.equal(abandoned.state.stopReason, 'abandoned');
    assert.equal(abandoned.state.stashedUserChanges.restoreStatus, 'restored');
    assert.equal(await readFile(path.join(cwd, 'notes.txt'), 'utf8'), 'important local draft\n');
    const metaNow = await (await fetch(`${baseUrl}/api/meta`, { headers })).json();
    assert.equal(metaNow.branch, 'main');

    // Verify crew-only dirty files (no userFiles) silently auto-commit on /api/runs without 400
    await execute('git', ['add', 'notes.txt'], { cwd });
    await execute('git', ['commit', '-m', 'track notes'], { cwd });
    await writeFile(path.join(cwd, '.crew', 'tasks', 'silent.yaml'), stringify({
      goal: '测试 crew 文件静默自动提交',
      roles: { designer: { tool: 'mock', model: 'designer' }, builder: { tool: 'mock', model: 'builder' }, reviewer: { tool: 'mock', model: 'reviewer' } },
      flow: ['design', 'approve', { loop: ['build', 'review'] }],
      human_review: true,
    }), 'utf8');
    const silentRes = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: 'silent', isolation: 'branch' }),
    });
    assert.equal(silentRes.status, 202);
    const silentStarted = await silentRes.json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === silentStarted.jobId);
  } finally {
    await cleanup();
    await sse.close();
  }
});

test('ui-7 会审动态增删/更换独立参会模型、接力角色即时换模型、重命名与安全移入回收站', async () => {
  const { ui, baseUrl, cwd, cleanup } = await setupProject({
    a: [{ text: '方案 A v1' }],
    b: [{ text: '方案 B v1' }, { text: '方案 B v2' }],
    c: [{ text: '方案 C v2' }],
    d: [{ text: '方案 D 替换模型回答' }],
    designer: [{ text: '# 设计 v1' }],
    builder: [{ text: '完成实现' }],
    reviewer: [{ text: 'VERDICT: APPROVED' }],
  });
  const headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };
  const sse = await connectSse(`${baseUrl}/api/events?token=${encodeURIComponent(ui.token)}`);

  const trashDir = path.join(cwd, '.local', 'trash');
  const prevTrash = process.env.CREW_TRASH_DIR;
  process.env.CREW_TRASH_DIR = trashDir;

  try {
    // 1. Start meeting with mock:a and mock:b
    const createRes = await fetch(`${baseUrl}/api/meetings`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        question: '第一轮架构探讨',
        participants: ['mock:a', 'mock:b'],
        noSummary: true,
      }),
    });
    assert.equal(createRes.status, 202);
    const created = await createRes.json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === created.jobId);

    // 2. Rename meeting
    const renameRes = await fetch(`${baseUrl}/api/meetings/${created.meetingId}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ title: '自定义架构会审' }),
    });
    assert.equal(renameRes.status, 200);
    const listAfterRename = await (await fetch(`${baseUrl}/api/meetings`, { headers })).json();
    assert.equal(listAfterRename.meetings[0].title, '自定义架构会审');

    // 3. Reject duplicate participant model
    const dupRes = await fetch(`${baseUrl}/api/meetings/${created.meetingId}/participants`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ participants: ['mock:b', 'mock:b'] }),
    });
    assert.equal(dupRes.status, 400);
    assert.equal((await dupRes.json()).code, 'DUPLICATE_PARTICIPANT');

    // 4. Swap mock:a -> mock:d and add mock:c independently
    const swapRes = await fetch(`${baseUrl}/api/meetings/${created.meetingId}/participants`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ participants: ['mock:d', 'mock:b', 'mock:c'] }),
    });
    assert.equal(swapRes.status, 200);
    const swapped = await swapRes.json();
    assert.deepEqual(swapped.meeting.participants.map(p => p.id), ['mock-d', 'mock-b', 'mock-c']);
    assert.deepEqual(swapped.meeting.participantHistory.map(p => p.id), ['mock-a']);

    // 5. Run Round 2 follow-up with the new roster; verify Round 1 mock-a stays adoptable
    const ask2 = await fetch(`${baseUrl}/api/meetings/${created.meetingId}/ask`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ question: '第二轮引入新模型补充意见', noSummary: true }),
    });
    assert.equal(ask2.status, 202);
    const ask2Job = await ask2.json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === ask2Job.jobId);

    const detail2 = await (await fetch(`${baseUrl}/api/meetings/${created.meetingId}`, { headers })).json();
    assert.deepEqual(detail2.meeting.rounds[1].to, ['mock-d', 'mock-b', 'mock-c']);
    assert.match(detail2.roundAnswers[2]['mock-d'], /方案 D 替换模型回答/);
    assert.match(detail2.roundAnswers[2]['mock-c'], /方案 C v2/);
    assert.match(detail2.roundAnswers[1]['mock-a'], /方案 A v1/);

    const adoptOld = await fetch(`${baseUrl}/api/meetings/${created.meetingId}/decide/preview`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ adopt: 'mock-a', round: 1 }),
    });
    assert.equal(adoptOld.status, 200);
    assert.equal((await adoptOld.json()).adoptedFrom, 'mock-a');

    // 6. Start a relay and test rename, live role switching, protected delete, abandon & trash delete
    const startRun = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: 'demo' }),
    });
    assert.equal(startRun.status, 202);
    const runStarted = await startRun.json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === runStarted.jobId);

    const renameRun = await fetch(`${baseUrl}/api/runs/${runStarted.runId}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ title: '接力改名测试' }),
    });
    assert.equal(renameRun.status, 200);
    const runsList = await (await fetch(`${baseUrl}/api/runs`, { headers })).json();
    assert.equal(runsList.runs.find(r => r.runId === runStarted.runId).title, '接力改名测试');

    const badAgyRole = await fetch(`${baseUrl}/api/runs/${runStarted.runId}/roles`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ builder: 'agy:claude-sonnet-5-5' }),
    });
    assert.equal(badAgyRole.status, 400);

    const switchRoles = await fetch(`${baseUrl}/api/runs/${runStarted.runId}/roles`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ builder: 'mock:builder-v2', reviewer: 'mock:reviewer-v2' }),
    });
    assert.equal(switchRoles.status, 200);
    const roleUpdated = await switchRoles.json();
    assert.equal(roleUpdated.taskSheet.roles.builder.model, 'builder-v2');
    assert.equal(roleUpdated.taskSheet.roles.reviewer.model, 'reviewer-v2');

    // Deleting active waiting_approval relay must be blocked
    const delProtectedRun = await fetch(`${baseUrl}/api/runs/${runStarted.runId}`, {
      method: 'DELETE',
      headers,
    });
    assert.equal(delProtectedRun.status, 409);
    assert.equal((await delProtectedRun.json()).code, 'RELAY_IN_PROGRESS');

    // Abandon relay -> allow deleting relay & meeting into CREW_TRASH_DIR
    const ab = await fetch(`${baseUrl}/api/runs/${runStarted.runId}/abandon`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.equal(ab.status, 200);

    const delRun = await fetch(`${baseUrl}/api/runs/${runStarted.runId}`, {
      method: 'DELETE',
      headers,
    });
    assert.equal(delRun.status, 200);
    const runsAfterDel = await (await fetch(`${baseUrl}/api/runs`, { headers })).json();
    assert.equal(runsAfterDel.runs.some(r => r.runId === runStarted.runId), false);

    const delMeeting = await fetch(`${baseUrl}/api/meetings/${created.meetingId}`, {
      method: 'DELETE',
      headers,
    });
    assert.equal(delMeeting.status, 200);
    const meetingsAfterDel = await (await fetch(`${baseUrl}/api/meetings`, { headers })).json();
    assert.equal(meetingsAfterDel.meetings.some(m => m.meetingId === created.meetingId), false);

    const trashedEntries = await readdir(trashDir);
    assert.ok(trashedEntries.some(name => name.endsWith(runStarted.runId)));
    assert.ok(trashedEntries.some(name => name.endsWith(created.meetingId)));
  } finally {
    if (prevTrash === undefined) delete process.env.CREW_TRASH_DIR;
    else process.env.CREW_TRASH_DIR = prevTrash;
    await cleanup();
    await sse.close();
  }
});

test('ui-8 推荐默认分工预设、上一次任务记录继承与会审参会模型重排序', async () => {
  const { resolveRecommendedMeetingParticipants, resolveRecommendedRelayRoles } = await import('../src/role-defaults.js');
  // Unit check for built-in Khazix role defaults + graceful fallback when a CLI is absent
  assert.deepEqual(resolveRecommendedMeetingParticipants(['claude', 'codex', 'agy']), [
    { tool: 'claude', model: 'claude-opus-5-5' },
    { tool: 'agy', model: 'gemini-4-neon-high' },
    { tool: 'codex', model: 'gpt-6.2-astra' },
  ]);
  assert.deepEqual(resolveRecommendedRelayRoles(['claude', 'codex', 'agy']), {
    designer: { tool: 'claude', model: 'claude-opus-5-5' },
    builder: { tool: 'codex', model: 'gpt-6.2-astra' },
    reviewer: { tool: 'codex', model: 'gpt-6.2-sol' },
  });
  assert.deepEqual(resolveRecommendedRelayRoles(['codex']), {
    designer: { tool: 'codex' },
    builder: { tool: 'codex', model: 'gpt-6.2-astra' },
    reviewer: { tool: 'codex', model: 'gpt-6.2-sol' },
  });

  const { ui, baseUrl, cleanup } = await setupProject({
    a: [{ text: 'A1' }, { text: 'A2' }],
    b: [{ text: 'B1' }, { text: 'B2' }],
    c: [{ text: 'C1' }, { text: 'C2' }],
    designer: [{ text: '# 设计' }],
    builder: [{ text: '实现' }],
    reviewer: [{ text: 'VERDICT: APPROVED' }],
  });
  const headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };
  const sse = await connectSse(`${baseUrl}/api/events?token=${encodeURIComponent(ui.token)}`);

  try {
    // 1. Fresh project with no prior runs/meetings exposes recommendedPreset and null lastUsed
    const def0 = await (await fetch(`${baseUrl}/api/config/defaults`, { headers })).json();
    assert.ok(def0.recommendedPreset);
    assert.equal(def0.recommendedPreset.maxRounds, 2);
    assert.equal(def0.lastUsed.meeting, null);
    assert.equal(def0.lastUsed.relay, null);
    assert.equal(def0.projectConfigMtimes.defaultsJsonMs, null);

    // 2. Create a 3-model meeting, then reorder participants [a, b, c] -> [c, a, b]
    const createM = await fetch(`${baseUrl}/api/meetings`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        question: '重排序测试第一轮',
        participants: ['mock:a', 'mock:b', 'mock:c'],
        noSummary: true,
      }),
    });
    assert.equal(createM.status, 202);
    const createdM = await createM.json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === createdM.jobId);

    const reorderRes = await fetch(`${baseUrl}/api/meetings/${createdM.meetingId}/participants`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ participants: ['mock:c', 'mock:a', 'mock:b'] }),
    });
    assert.equal(reorderRes.status, 200);
    const reordered = await reorderRes.json();
    assert.deepEqual(reordered.meeting.participants.map(p => p.id), ['mock-c', 'mock-a', 'mock-b']);

    // Next round follows the reordered participant order
    const ask2 = await fetch(`${baseUrl}/api/meetings/${createdM.meetingId}/ask`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ question: '重排序测试第二轮', noSummary: true }),
    });
    assert.equal(ask2.status, 202);
    const ask2Job = await ask2.json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === ask2Job.jobId);
    const detailM = await (await fetch(`${baseUrl}/api/meetings/${createdM.meetingId}`, { headers })).json();
    assert.deepEqual(detailM.meeting.rounds[1].to, ['mock-c', 'mock-a', 'mock-b']);

    // 3. Start a relay run -> /api/config/defaults exposes both lastUsed.meeting (reordered) and lastUsed.relay
    const startRun = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: 'demo' }),
    });
    assert.equal(startRun.status, 202);
    const runStarted = await startRun.json();
    await waitForEvent(sse.events, e => e.event === 'job.finished' && e.data.jobId === runStarted.jobId);

    const def1 = await (await fetch(`${baseUrl}/api/config/defaults`, { headers })).json();
    assert.deepEqual(
      def1.lastUsed.meeting.participants.map(p => `${p.tool}:${p.model}`),
      ['mock:c', 'mock:a', 'mock:b'],
    );
    assert.equal(def1.lastUsed.relay.runId, runStarted.runId);
    assert.equal(def1.lastUsed.relay.roles.designer.model, 'designer');
    assert.equal(def1.lastUsed.relay.roles.builder.model, 'builder');
    assert.equal(def1.lastUsed.relay.roles.reviewer.model, 'reviewer');
    assert.equal(def1.lastUsed.relay.includeDesign, true);
    assert.equal(def1.lastUsed.relay.approveDesign, true);
    assert.equal(def1.lastUsed.relay.humanReview, true);

    // 4. Saving explicit defaults updates projectConfigMtimes.defaultsJsonMs past lastUsed.relay.updatedAtMs
    await delay(20);
    const saveDef = await fetch(`${baseUrl}/api/config/defaults`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        relayRoles: { designer: 'mock:d2', builder: 'mock:b2', reviewer: 'mock:r2' },
      }),
    });
    assert.equal(saveDef.status, 200);
    const savedDef = await saveDef.json();
    assert.ok(savedDef.projectConfigMtimes.defaultsJsonMs >= savedDef.lastUsed.relay.updatedAtMs);
    assert.equal(savedDef.relayRoles.reviewer.model, 'r2');

    // Clean up waiting_approval run before closing
    await fetch(`${baseUrl}/api/runs/${runStarted.runId}/abandon`, {
      method: 'POST',
      headers,
      body: '{}',
    });
  } finally {
    await cleanup();
    await sse.close();
  }
});
