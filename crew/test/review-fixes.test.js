import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { stringify } from 'yaml';
import { execute, createTailCollector } from '../src/adapters/process.js';
import { runChecks } from '../src/checks.js';
import { runTask, resumeRun } from '../src/engine.js';
import { stashUserChanges } from '../src/gitops.js';
import { ask, participantHistory, summarize } from '../src/meeting.js';
import { previewDecision } from '../src/meeting-decisions.js';
import { listMeetings, loadMeeting } from '../src/meeting-log.js';
import { startUiServer } from '../src/ui/server.js';
import { ctlMain } from '../src/ctl-cli.js';

const root = fileURLToPath(new URL('..', import.meta.url));
await mkdir(path.join(root, '.local', 'tests'), { recursive: true });
const area = await mkdtemp(path.join(root, '.local', 'tests', 'review-fixes-'));
const quiet = { notifyFn: async () => ({ ok: true }), retryDelayMs: 0, log: () => {} };

async function git(cwd, args, env = process.env) {
  const res = await execute('git', args, { cwd, timeoutMs: 20_000, env });
  assert.equal(res.exitCode, 0, `git ${args.join(' ')}\n${res.stderr}`);
  return res.stdout.trim();
}

async function createGitProject(namePrefix) {
  const cwd = await mkdtemp(path.join(area, `${namePrefix}-`));
  await mkdir(path.join(cwd, '.local'), { recursive: true });
  await mkdir(path.join(cwd, '.crew', 'tasks'), { recursive: true });
  await writeFile(path.join(cwd, '.gitignore'), '.local/\n.crew/runs/\n.crew/meetings/\n', 'utf8');
  await writeFile(path.join(cwd, 'DECISIONS.md'), '', 'utf8');
  await writeFile(path.join(cwd, 'README.md'), '# Review Fix Test\n', 'utf8');
  await git(cwd, ['init', '-b', 'main']);
  await git(cwd, ['config', 'user.name', 'Review Test']);
  await git(cwd, ['config', 'user.email', 'review-test@example.invalid']);
  await git(cwd, ['config', 'core.autocrlf', 'false']);
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', 'init']);
  return cwd;
}

test('P1-1：干跑预演保持严格只读，不覆盖手写任务单的注释、清单、截图与时长上限', async () => {
  const cwd = await createGitProject('p1-dryrun');
  const taskPath = path.join(cwd, '.crew', 'tasks', 'hand-edited.yaml');
  const handWrittenYaml = `# 手写注释必须保留
goal: 完成用户登录页改版
roles:
  designer:
    tool: mock
    model: designer
  builder:
    tool: mock
    model: builder
  reviewer:
    tool: mock
    model: reviewer
flow:
  - design
  - approve
  - loop:
      - build
      - check
      - review
human_review: true
checks:
  commands:
    - node -e "console.log('ok')"
  screenshots:
    - url: index.html
      width: 1280
review_checklist:
  - 不得破坏原有登录态
stop_when:
  max_hours: 2
  max_rounds: 3
`;
  await writeFile(taskPath, handWrittenYaml, 'utf8');
  const beforeBytes = await readFile(taskPath);

  const ui = await startUiServer({
    cwd,
    port: 0,
    persistState: false,
    registerInstance: false,
    runtimeOverrides: { notifyFn: async () => ({ ok: true }), retryDelayMs: 0 },
  });
  try {
    const headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };
    // 1) Read-only preview of existing task sheet by name
    const res1 = await fetch(`http://127.0.0.1:${ui.port}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: 'hand-edited', dryRun: true }),
    });
    assert.equal(res1.status, 200);
    const data1 = await res1.json();
    assert.equal(data1.dryRun, true);
    assert.equal(data1.goal, '完成用户登录页改版');

    // 2) In-memory preview with modified sheetDraft must NOT write to disk either
    const res2 = await fetch(`http://127.0.0.1:${ui.port}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        taskName: 'hand-edited',
        dryRun: true,
        sheetDraft: {
          name: 'hand-edited',
          goal: '临时预览修改后的目标',
          includeDesign: true,
          approveDesign: false,
          humanReview: false,
          designer: 'mock:designer',
          builder: 'mock:builder',
          reviewer: 'mock:reviewer',
          commands: [],
        },
      }),
    });
    assert.equal(res2.status, 200);
    const data2 = await res2.json();
    assert.equal(data2.dryRun, true);
    assert.equal(data2.goal, '临时预览修改后的目标');

    const afterBytes = await readFile(taskPath);
    assert.equal(Buffer.compare(beforeBytes, afterBytes), 0, '预演前后任务单文件必须逐字节完全一致');
  } finally {
    await ui.close();
  }
});

test('P2-1：额度暂停放回本地笔记后，直接续跑自动再暂存并在完成后再次放回', async () => {
  const cwd = await createGitProject('p2-quota-resume');
  const sheet = {
    goal: '验证额度暂停还原笔记后的无阻断续跑。',
    roles: {
      designer: { tool: 'mock', model: 'designer' },
      builder: { tool: 'mock', model: 'builder' },
      reviewer: { tool: 'mock', model: 'reviewer' },
    },
    flow: ['design', { loop: ['build', 'review'] }],
  };
  const taskPath = path.join(cwd, '.crew', 'tasks', 'task.yaml');
  await writeFile(taskPath, stringify(sheet), 'utf8');
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', 'add task']);

  const scriptPath = path.join(cwd, '.local', 'mock.json');
  await writeFile(scriptPath, JSON.stringify([
    { text: 'quota reached', quotaHit: true },
    { text: '# 设计方案\n完整设计' },
    { text: '实现完成', files: { 'feature.txt': 'ok\n' } },
    { text: '### 必须修改\n无\n### 结论\nVERDICT: APPROVED' },
  ]), 'utf8');

  const prev = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptPath;
  try {
    await writeFile(path.join(cwd, 'notes.txt'), 'my local draft\n', 'utf8');
    const stashedUserChanges = await stashUserChanges(cwd);
    assert.equal(stashedUserChanges.stashed, true);

    const paused = await runTask({
      ...quiet,
      cwd,
      taskName: 'task',
      taskPath,
      isolation: 'branch',
      returnToOriginalBranch: true,
      stashedUserChanges,
    });
    assert.equal(paused.state.status, 'stopped');
    assert.equal(paused.state.stopReason, 'quota');
    assert.equal(await git(cwd, ['branch', '--show-current']), 'main');
    assert.equal(await readFile(path.join(cwd, 'notes.txt'), 'utf8'), 'my local draft\n');

    const done = await resumeRun({
      ...quiet,
      cwd,
      runId: paused.state.runId,
      returnToOriginalBranch: true,
    });
    assert.equal(done.state.status, 'approved');
    assert.equal(await git(cwd, ['branch', '--show-current']), 'main');
    assert.equal(done.state.stashedUserChanges.restoreStatus, 'restored');
    assert.equal(await readFile(path.join(cwd, 'notes.txt'), 'utf8'), 'my local draft\n');
  } finally {
    if (prev === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prev;
  }
});

test('P2-2：未设置 Git 全局或仓库作者身份时，首轮自动提交复用兜底身份不中断', async () => {
  const cwd = await createGitProject('p2-git-identity');
  const sheet = {
    goal: '验证无作者身份配置时首轮自动提交成功。',
    roles: { builder: { tool: 'mock', model: 'builder' }, reviewer: { tool: 'mock', model: 'reviewer' } },
    flow: [{ loop: ['build', 'review'] }],
  };
  const taskPath = path.join(cwd, '.crew', 'tasks', 'task.yaml');
  await writeFile(taskPath, stringify(sheet), 'utf8');
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', 'add task']);

  // Remove repo author config and enforce user.useConfigOnly=true with empty global/system config
  await git(cwd, ['config', '--unset', 'user.name']);
  await git(cwd, ['config', '--unset', 'user.email']);
  await git(cwd, ['config', 'user.useConfigOnly', 'true']);

  const scriptPath = path.join(cwd, '.local', 'mock.json');
  await writeFile(scriptPath, JSON.stringify([
    { text: '实现完成', files: { 'built.txt': 'hello\n' } },
    { text: '### 必须修改\n无\n### 结论\nVERDICT: APPROVED' },
  ]), 'utf8');

  const emptyGlobalCfg = path.join(cwd, '.local', 'empty-gitconfig');
  await writeFile(emptyGlobalCfg, '', 'utf8');

  const prevScript = process.env.CREW_MOCK_SCRIPT;
  const prevNoSys = process.env.GIT_CONFIG_NOSYSTEM;
  const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
  const prevAuthorName = process.env.GIT_AUTHOR_NAME;
  const prevAuthorEmail = process.env.GIT_AUTHOR_EMAIL;
  const prevCommitterName = process.env.GIT_COMMITTER_NAME;
  const prevCommitterEmail = process.env.GIT_COMMITTER_EMAIL;

  process.env.CREW_MOCK_SCRIPT = scriptPath;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.GIT_CONFIG_GLOBAL = emptyGlobalCfg;
  delete process.env.GIT_AUTHOR_NAME;
  delete process.env.GIT_AUTHOR_EMAIL;
  delete process.env.GIT_COMMITTER_NAME;
  delete process.env.GIT_COMMITTER_EMAIL;

  try {
    const res = await runTask({ ...quiet, cwd, taskName: 'task', taskPath, returnToOriginalBranch: true });
    assert.equal(res.state.status, 'approved');
    assert.equal(res.state.rounds[0].changedFiles, 1);
    const author = await git(cwd, ['log', '-1', '--format=%an <%ae>', res.state.rounds[0].commit]);
    assert.equal(author, 'crew <crew@local>');
  } finally {
    const restore = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
    restore('CREW_MOCK_SCRIPT', prevScript);
    restore('GIT_CONFIG_NOSYSTEM', prevNoSys);
    restore('GIT_CONFIG_GLOBAL', prevGlobal);
    restore('GIT_AUTHOR_NAME', prevAuthorName);
    restore('GIT_AUTHOR_EMAIL', prevAuthorEmail);
    restore('GIT_COMMITTER_NAME', prevCommitterName);
    restore('GIT_COMMITTER_EMAIL', prevCommitterEmail);
  }
});

test('P2-3：重写总结失败时保留上一份成功总结且仍可采纳', async () => {
  const cwd = await createGitProject('p2-summary-preserve');
  const scriptPath = path.join(cwd, '.local', 'mock.json');
  await writeFile(scriptPath, JSON.stringify({
    a: [{ text: '模型 A 的回答。' }],
    b: [{ text: '模型 B 的回答。' }],
    sum: [
      { text: '## 决议草稿\nTITLE: 保留旧总结方案\n\n第一份有效总结正文。' },
      { text: 'quota exceeded', quotaHit: true },
    ],
  }), 'utf8');

  const prev = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptPath;
  try {
    await writeFile(path.join(cwd, '.crew', 'meeting.yaml'), stringify({
      participants: [{ tool: 'mock', model: 'a' }, { tool: 'mock', model: 'b' }],
      summarizer: { tool: 'mock', model: 'sum' },
    }), 'utf8');

    let createdId = null;
    const code1 = await ask({
      ...quiet,
      cwd,
      question: '验证重写总结失败不覆盖旧总结',
      onCreated: id => { createdId = id; },
    });
    assert.equal(code1, 0);
    assert.ok(createdId);

    const code2 = await summarize({ ...quiet, cwd, meetingId: createdId });
    assert.equal(code2, 2);

    const loaded = await loadMeeting(cwd, createdId);
    const round = loaded.state.rounds[0];
    assert.equal(round.summary.status, 'ok', '上一份成功总结状态必须保留');
    assert.equal(round.summary.output, 'rounds/r1/summary.md', '上一份成功总结路径必须保留');
    assert.equal(round.summaryRetryError.status, 'quota', '本次重写失败原因应单独记录');

    const preview = await previewDecision({ cwd, meetingId: createdId, adopt: 'summary' });
    assert.equal(preview.title, '保留旧总结方案');
    assert.match(preview.content, /第一份有效总结正文/);
  } finally {
    if (prev === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prev;
  }
});

test('P2-4：单条损坏的 meeting.json 不清空其余正常会审并单独标出受损编号', async () => {
  const cwd = await createGitProject('p2-corrupt-list');
  const scriptPath = path.join(cwd, '.local', 'mock.json');
  await writeFile(scriptPath, JSON.stringify({
    a: [{ text: 'ok1' }, { text: 'ok2' }, { text: 'ok3' }],
  }), 'utf8');
  const prev = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptPath;
  try {
    const ids = [];
    for (let i = 1; i <= 3; i += 1) {
      await ask({
        ...quiet,
        cwd,
        withTools: 'mock:a',
        noSummary: true,
        question: `正常会审 ${i}`,
        onCreated: id => ids.push(id),
      });
    }
    const brokenId = ids[1];
    await writeFile(path.join(cwd, '.crew', 'meetings', brokenId, 'meeting.json'), '{ broken json', 'utf8');

    const corrupt = [];
    const healthy = await listMeetings(cwd, { onCorrupt: item => corrupt.push(item) });
    assert.equal(healthy.length, 2);
    assert.deepEqual(corrupt.map(c => c.meetingId), [brokenId]);

    const ui = await startUiServer({
      cwd,
      port: 0,
      persistState: false,
      registerInstance: false,
      runtimeOverrides: { notifyFn: async () => ({ ok: true }), retryDelayMs: 0 },
    });
    try {
      const res = await fetch(`http://127.0.0.1:${ui.port}/api/meetings`, {
        headers: { Authorization: `Bearer ${ui.token}` },
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.meetings.length, 2);
      assert.equal(body.corruptMeetings.length, 1);
      assert.equal(body.corruptMeetings[0].meetingId, brokenId);
    } finally {
      await ui.close();
    }
  } finally {
    if (prev === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prev;
  }
});

test('Perf-1 与 Perf-4：ctl ask --wait 轮询轻量任务接口，详情支持按轮次读取，概览支持排除当前项目', async () => {
  const cwd = await createGitProject('perf-1-4-main');
  const otherCwd = await createGitProject('perf-1-4-other');
  const scriptPath = path.join(cwd, '.local', 'mock.json');
  await writeFile(scriptPath, JSON.stringify({
    a: [
      { text: '第 1 轮回答', delayMs: 20 },
      { text: '第 2 轮回答', delayMs: 20 },
      { text: '第 3 轮回答', delayMs: 350 },
    ],
  }), 'utf8');
  const stateDir = await mkdtemp(path.join(area, 'state-'));
  const prev = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptPath;
  const ui = await startUiServer({
    cwd: otherCwd,
    port: 0,
    stateDir,
    persistState: true,
    registerInstance: true,
    runtimeOverrides: { notifyFn: async () => ({ ok: true }), retryDelayMs: 0 },
  });
  try {
    const headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };
    // Switch to cwd so both otherCwd and cwd exist in recentProjects
    await fetch(`http://127.0.0.1:${ui.port}/api/project/select`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ path: cwd }),
    });

    // Perf-4: excludeCurrent=1 omits active cwd and returns otherCwd
    const ovRes = await fetch(`http://127.0.0.1:${ui.port}/api/projects/overview?excludeCurrent=1`, { headers });
    assert.equal(ovRes.status, 200);
    const ov = await ovRes.json();
    assert.ok(ov.projects.every(p => p.cwd.toLowerCase() !== cwd.toLowerCase()));
    assert.ok(ov.projects.some(p => p.cwd.toLowerCase() === otherCwd.toLowerCase()));

    // Create 2 rounds first
    const logs1 = [];
    const code1 = await ctlMain(['ask', '第一轮问题', '--with', 'mock:a', '--no-summary', '--wait', '--json'], {
      stateDir,
      log: s => logs1.push(s),
    });
    assert.equal(code1, 0);
    const r1 = JSON.parse(logs1.join('\n'));
    assert.equal(r1.round, 1);

    const logs2 = [];
    const code2 = await ctlMain(['ask', '第二轮问题', '--meeting', r1.meetingId, '--no-summary', '--wait', '--json'], {
      stateDir,
      log: s => logs2.push(s),
    });
    assert.equal(code2, 0);
    const r2 = JSON.parse(logs2.join('\n'));
    assert.equal(r2.round, 2);

    // Follow-up round 3 via ctl ask --wait
    const logs3 = [];
    const code3 = await ctlMain(['ask', '第三轮问题', '--meeting', r1.meetingId, '--no-summary', '--wait', '--json'], {
      stateDir,
      log: s => logs3.push(s),
    });
    assert.equal(code3, 0);
    const r3 = JSON.parse(logs3.join('\n'));
    assert.equal(r3.round, 3);
    assert.equal(r3.answers['mock-a'] ?? r3.answers.mock, '第 3 轮回答');

    // Verify ?round=3 and ?sinceRound=2 query filters
    const only3 = await (await fetch(`http://127.0.0.1:${ui.port}/api/meetings/${r1.meetingId}?round=3`, { headers })).json();
    assert.deepEqual(Object.keys(only3.roundQuestions), ['3']);
    const since2 = await (await fetch(`http://127.0.0.1:${ui.port}/api/meetings/${r1.meetingId}?sinceRound=2`, { headers })).json();
    assert.deepEqual(Object.keys(since2.roundQuestions).sort(), ['2', '3']);
  } finally {
    await ui.close();
    if (prev === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prev;
  }
});

test('Perf-2：追问历史按需倒序读取与旧算法逐字一致，且严格隔离参会者旧回答', async () => {
  const cwd = await createGitProject('perf-2-history');
  const meetingId = 'ask-20261126-120000';
  const dir = path.join(cwd, '.crew', 'meetings', meetingId);
  await mkdir(dir, { recursive: true });

  const rounds = [];
  for (let n = 1; n <= 30; n += 1) {
    const rDir = path.join(dir, 'rounds', `r${n}`);
    await mkdir(path.join(rDir, 'a'), { recursive: true });
    await mkdir(path.join(rDir, 'b'), { recursive: true });
    await writeFile(path.join(rDir, 'question.md'), `第 ${n} 轮问题内容`, 'utf8');
    await writeFile(path.join(rDir, 'a', 'output.md'), `A_SECRET_R${n}_` + '甲'.repeat(12_000), 'utf8');
    await writeFile(path.join(rDir, 'b', 'output.md'), `B_SECRET_R${n}_` + '乙'.repeat(12_000), 'utf8');
    rounds.push({
      n,
      to: ['a', 'b'],
      question: `rounds/r${n}/question.md`,
      status: 'done',
      answers: {
        a: { status: 'ok', output: `rounds/r${n}/a/output.md` },
        b: { status: 'ok', output: `rounds/r${n}/b/output.md` },
      },
      summary: null,
    });
  }
  const meeting = { dir, state: { meetingId, rounds, participants: [], decisions: [] } };
  await writeFile(path.join(dir, 'meeting.json'), JSON.stringify(meeting.state), 'utf8');

  const cache = new Map();
  const actualA = await participantHistory(meeting, 31, 'a', cwd, cache);
  const actualB = await participantHistory(meeting, 31, 'b', cwd, cache);

  // Reference full-read implementation
  async function referenceHistory(id) {
    const items = await Promise.all(rounds.map(async r => ({
      n: r.n,
      question: `### Round ${r.n}\nQuestion\n${await readFile(path.join(dir, r.question), 'utf8')}`,
      answer: `\nAnswer\n${await readFile(path.join(dir, r.answers[id].output), 'utf8')}`,
    })));
    const complete = item => item.question + item.answer;
    const record = `.crew/meetings/${meetingId}/meeting.json`;
    const shortened = cut => [
      complete(items[0]),
      `Answers from rounds ${items[1].n}–${items[cut - 1].n} were omitted. See the full record at ${record}.`,
      ...items.slice(1, cut).map(i => i.question),
      ...items.slice(cut).map(complete),
    ].join('\n\n');
    let cut = 2;
    while (cut < items.length - 1 && shortened(cut).length > 60_000) cut += 1;
    return shortened(cut);
  }

  assert.equal(actualA, await referenceHistory('a'));
  assert.equal(actualB, await referenceHistory('b'));
  assert.ok(!actualA.includes('B_SECRET_'), '参会者 A 不能看到参会者 B 的旧回答');
  assert.ok(!actualB.includes('A_SECRET_'), '参会者 B 不能看到参会者 A 的旧回答');
  assert.ok(actualA.length <= 60_000);
});

test('Perf-3：自动检查尾部环形缓冲保持顺序、中文跨块与精确末尾 200 行', async () => {
  // Unit test collector with split CRLF and Chinese chunks
  const collector = createTailCollector(3, 1024);
  collector.push('第一行\r');
  collector.push('\n第二行中文测试\r\n第三');
  collector.push('行拼接\n第四行\n');
  assert.equal(collector.finish(), '第二行中文测试\n第三行拼接\n第四行\n');

  // Real check runner emitting 3000 Chinese lines + stderr
  const cwd = await createGitProject('perf-3-checks');
  const runDir = path.join(cwd, '.crew', 'runs', 'run-tail-test');
  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(cwd, 'emit-big.cjs'), `
for (let i = 1; i <= 3000; i += 1) {
  process.stdout.write('日志行 ' + i + ' 中文输出测试 ' + 'x'.repeat(80) + '\\n');
}
process.stderr.write('错误尾行 1\\n错误尾行 2\\n');
`, 'utf8');

  const res = await runChecks({
    cwd,
    checks: { commands: ['node emit-big.cjs'] },
    runDir,
    round: 1,
    timeoutMs: 30_000,
  });
  assert.equal(res.passed, true);
  assert.equal(res.commands.length, 1);
  const lines = res.commands[0].outputTail.split('\n');
  assert.equal(lines.length, 200);
  assert.equal(lines.at(-1), '错误尾行 2');
  assert.equal(lines.at(-2), '错误尾行 1');
  assert.ok(lines.some(line => line.includes('日志行 3000 中文输出测试')));
  assert.ok(!lines.some(line => line.includes('日志行 1 中文输出测试')));
});
