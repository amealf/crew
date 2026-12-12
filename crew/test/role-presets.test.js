import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { promptContext } from '../src/engine.js';
import { renderPrompt } from '../src/prompts.js';
import { validateTaskSheet } from '../src/tasksheet.js';
import { startUiServer } from '../src/ui/server.js';

const execFileAsync = promisify(execFile);
let area;

async function git(cwd, args) {
  await execFileAsync('git', args, { cwd, windowsHide: true });
}

async function createGitProject(name) {
  const cwd = path.join(area, name);
  await mkdir(cwd, { recursive: true });
  await git(cwd, ['init', '-b', 'main']);
  await git(cwd, ['config', 'user.name', 'Test User']);
  await git(cwd, ['config', 'user.email', 'test@example.com']);
  await writeFile(path.join(cwd, '.gitignore'), '.local/\n.crew/runs/\n.crew/meetings/\n', 'utf8');
  await writeFile(path.join(cwd, 'README.md'), `# ${name}\n`, 'utf8');
  await git(cwd, ['add', '.']);
  await git(cwd, ['commit', '-m', 'init']);
  return cwd;
}

test.before(async () => {
  area = await mkdtemp(path.join(os.tmpdir(), 'crew-role-presets-'));
});

test.after(async () => {
  if (area) await rm(area, { recursive: true, force: true });
});

test('validateTaskSheet 支持 role_preset 与角色专属 focus / prompt 并拒绝非法类型', () => {
  const sheet = validateTaskSheet({
    goal: '实现前端组件与接口联调',
    role_preset: 'frontend',
    roles: {
      designer: {
        tool: 'mock',
        model: 'a',
        focus: 'frontend',
        prompt: '  重点设计明暗主题与键盘交互  ',
      },
      builder: {
        tool: 'mock',
        model: 'b',
        focus: 'frontend',
        prompt: '使用既有组件库并补齐测试',
      },
      reviewer: {
        tool: 'mock',
        model: 'c',
        focus: 'backend',
        prompt: '检查接口字段与边界校验',
      },
    },
    flow: ['design', 'approve', { loop: ['build', 'review'] }],
  }, { warn: () => {} });

  assert.equal(sheet.role_preset, 'frontend');
  assert.equal(sheet.roles.designer.focus, 'frontend');
  assert.equal(sheet.roles.designer.prompt, '重点设计明暗主题与键盘交互');
  assert.equal(sheet.roles.reviewer.focus, 'backend');

  assert.throws(() => validateTaskSheet({
    goal: '非法 focus 类型',
    roles: {
      builder: { tool: 'mock', focus: 123 },
      reviewer: { tool: 'mock' },
    },
    flow: [{ loop: ['build', 'review'] }],
  }, { warn: () => {} }), /focus/);

  assert.throws(() => validateTaskSheet({
    goal: '非法 prompt 类型',
    roles: {
      builder: { tool: 'mock', prompt: ['bad'] },
      reviewer: { tool: 'mock' },
    },
    flow: [{ loop: ['build', 'review'] }],
  }, { warn: () => {} }), /prompt/);
});

test('renderPrompt 按角色注入专属提示词，未配置时自动省略对应段落', async () => {
  const cwd = await createGitProject('prompt-injection');
  const runDir = path.join(cwd, '.crew', 'runs', 'run-test');
  const state = { round: 1, rounds: [] };

  const sheetWithPrompts = validateTaskSheet({
    goal: '新增接力角色配置',
    role_preset: 'frontend',
    roles: {
      designer: { tool: 'mock', focus: 'frontend', prompt: 'DESIGNER_FRONTEND_PROMPT_991' },
      builder: { tool: 'mock', focus: 'frontend', prompt: 'BUILDER_FRONTEND_PROMPT_992' },
      reviewer: { tool: 'mock', focus: 'backend', prompt: 'REVIEWER_BACKEND_PROMPT_993' },
    },
    flow: ['design', { loop: ['build', 'review'] }],
  }, { warn: () => {} });

  const designerPrompt = await renderPrompt(
    'designer',
    await promptContext({ cwd, sheet: sheetWithPrompts, state, runDir, role: 'designer' }),
  );
  assert.match(designerPrompt, /## Role instructions/);
  assert.match(designerPrompt, /DESIGNER_FRONTEND_PROMPT_991/);
  assert.doesNotMatch(designerPrompt, /BUILDER_FRONTEND_PROMPT_992/);

  const builderPrompt = await renderPrompt(
    'builder',
    await promptContext({ cwd, sheet: sheetWithPrompts, state, runDir, role: 'builder' }),
  );
  assert.match(builderPrompt, /## Role instructions/);
  assert.match(builderPrompt, /BUILDER_FRONTEND_PROMPT_992/);

  const reviewerPrompt = await renderPrompt(
    'reviewer',
    await promptContext({ cwd, sheet: sheetWithPrompts, state, runDir, role: 'reviewer' }),
  );
  assert.match(reviewerPrompt, /## Role instructions/);
  assert.match(reviewerPrompt, /REVIEWER_BACKEND_PROMPT_993/);

  const legacySheet = validateTaskSheet({
    goal: '旧格式任务单',
    roles: {
      designer: { tool: 'mock' },
      builder: { tool: 'mock' },
      reviewer: { tool: 'mock' },
    },
    flow: ['design', { loop: ['build', 'review'] }],
  }, { warn: () => {} });

  const legacyPrompt = await renderPrompt(
    'designer',
    await promptContext({ cwd, sheet: legacySheet, state, runDir, role: 'designer' }),
  );
  assert.doesNotMatch(legacyPrompt, /## Role instructions/);
});

test('UI 接口支持对象角色干跑预览（零落盘）、保存任务单与切换模型时保留角色提示词', async () => {
  const cwd = await createGitProject('ui-role-presets');
  const scriptPath = path.join(cwd, '.local', 'mock.json');
  await mkdir(path.dirname(scriptPath), { recursive: true });
  await writeFile(scriptPath, JSON.stringify({
    d: [{ text: '# 设计方案\n\n采用前端组件化方案。' }],
    b: [{ text: '实现完成。' }],
    r: [{ text: 'VERDICT: APPROVED\n\n没有阻塞问题。' }],
  }), 'utf8');

  const prevMock = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptPath;
  const ui = await startUiServer({
    cwd,
    port: 0,
    persistState: false,
    registerInstance: false,
    runtimeOverrides: { notifyFn: async () => ({ ok: true }), retryDelayMs: 0 },
  });
  try {
    const headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };
    const draft = {
      name: 'd-001-frontend-plan',
      goal: '基于会审决议 D-001 执行落地：实现顶部筛选条',
      rolePreset: 'frontend',
      includeDesign: true,
      approveDesign: true,
      humanReview: true,
      designer: { tool: 'mock', model: 'd', focus: 'frontend', prompt: '前端设计专属指令-A' },
      builder: { tool: 'mock', model: 'b', focus: 'frontend', prompt: '前端实现专属指令-B' },
      reviewer: { tool: 'mock', model: 'r', focus: 'backend', prompt: '后端接口审阅指令-C' },
    };

    // 1. Dry-run via sheetDraft returns roleFocus/rolePrompt and writes zero files to .crew/tasks
    const dryRes = await fetch(`http://127.0.0.1:${ui.port}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: draft.name, dryRun: true, sheetDraft: draft }),
    });
    assert.equal(dryRes.status, 200);
    const dryBody = await dryRes.json();
    assert.equal(dryBody.dryRun, true);
    assert.equal(dryBody.role, 'designer');
    assert.equal(dryBody.roleFocus, 'frontend');
    assert.equal(dryBody.rolePrompt, '前端设计专属指令-A');
    assert.match(dryBody.prompt, /## Role instructions[\s\S]*前端设计专属指令-A/);
    const taskFilesBefore = await readdir(path.join(cwd, '.crew', 'tasks')).catch(() => []);
    assert.equal(taskFilesBefore.length, 0, 'dry-run 不应写入任务单文件');

    // 2. Save task sheet and verify fields round-trip via GET /api/tasks
    const createRes = await fetch(`http://127.0.0.1:${ui.port}/api/tasks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...draft, overwrite: true }),
    });
    assert.equal(createRes.status, 200);
    const tasksBody = await (await fetch(`http://127.0.0.1:${ui.port}/api/tasks`, { headers })).json();
    const saved = tasksBody.tasks.find(item => item.name === draft.name);
    assert.ok(saved?.valid);
    assert.equal(saved.sheet.role_preset, 'frontend');
    assert.equal(saved.sheet.roles.designer.focus, 'frontend');
    assert.equal(saved.sheet.roles.designer.prompt, '前端设计专属指令-A');
    assert.equal(saved.sheet.roles.reviewer.focus, 'backend');
    assert.equal(saved.sheet.roles.reviewer.prompt, '后端接口审阅指令-C');

    // 3. Start run (stops at approve design gate), then swap builder model via string and verify focus/prompt stay intact
    const startRes = await fetch(`http://127.0.0.1:${ui.port}/api/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ taskName: draft.name }),
    });
    assert.equal(startRes.status, 202);
    const { runId } = await startRes.json();
    let runDetail = null;
    for (let i = 0; i < 60; i += 1) {
      await new Promise(r => setTimeout(r, 80));
      runDetail = await (await fetch(`http://127.0.0.1:${ui.port}/api/runs/${runId}`, { headers })).json();
      if (!runDetail.activeJobId && runDetail.state.status === 'waiting_approval') break;
    }
    assert.equal(runDetail.state.status, 'waiting_approval', `unexpected status error: ${runDetail.state.error ?? JSON.stringify(runDetail.state)}`);

    const patchRes = await fetch(`http://127.0.0.1:${ui.port}/api/runs/${runId}/roles`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ builder: 'mock:b2' }),
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.taskSheet.roles.builder.model, 'b2');
    assert.equal(patched.taskSheet.roles.builder.focus, 'frontend');
    assert.equal(patched.taskSheet.roles.builder.prompt, '前端实现专属指令-B');

    // Verify lastUsed defaults expose rolePreset and role prompts
    const defaultsBody = await (await fetch(`http://127.0.0.1:${ui.port}/api/config/defaults`, { headers })).json();
    assert.equal(defaultsBody.lastUsed.relay.rolePreset, 'frontend');
    assert.equal(defaultsBody.lastUsed.relay.roles.designer.prompt, '前端设计专属指令-A');
  } finally {
    await ui.close();
    if (prevMock === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prevMock;
  }
});
