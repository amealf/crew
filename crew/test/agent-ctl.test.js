import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { main } from '../src/cli.js';
import { invocation as codexInvocation } from '../src/adapters/codex.js';
import { invocation as claudeInvocation } from '../src/adapters/claude.js';
import { execute } from '../src/adapters/process.js';
import { startUiServer } from '../src/ui/server.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
await mkdir(path.join(root, '.local', 'tests'), { recursive: true });
const area = await mkdtemp(path.join(root, '.local', 'tests', 'agent-ctl-'));
const externalArea = await mkdtemp(path.join(os.tmpdir(), 'crew-agent-ctl-'));
test.after(async () => {
  await rm(externalArea, { recursive: true, force: true }).catch(() => {});
});

async function runCli(args, options = {}) {
  const logs = [];
  const code = await main(args, {
    log: line => logs.push(String(line)),
    notifyFn: async () => ({ ok: true }),
    retryDelayMs: 0,
    ...options,
  });
  return { code, logs, output: logs.join('\n') };
}

test('adapter 策略：codex 只读模式携带 --skip-git-repo-check，claude 写模式放行常见测试命令', () => {
  const readArgs = codexInvocation({ mode: 'read', model: 'gpt-6.2-astra' }, area);
  assert.ok(readArgs.includes('--skip-git-repo-check'));
  assert.ok(readArgs.includes('read-only'));

  const writeArgs = codexInvocation({ mode: 'write', model: 'gpt-6.2-astra' }, area);
  assert.ok(!writeArgs.includes('--skip-git-repo-check'));
  assert.ok(writeArgs.includes('workspace-write'));

  const claudeWrite = claudeInvocation({ mode: 'write', model: 'claude-opus-5-5' });
  const allowedIdx = claudeWrite.indexOf('--allowedTools');
  assert.ok(allowedIdx >= 0);
  const allowedStr = claudeWrite[allowedIdx + 1];
  assert.ok(allowedStr.includes('Bash(npm test*)'));
  assert.ok(allowedStr.includes('Bash(pytest*)'));
  assert.ok(allowedStr.includes('Bash(npx tsc*)'));
  assert.ok(!claudeWrite.some(arg => /dangerously|bypass/.test(arg)));
});

test('crew doctor --json 输出结构化环境、工具与默认模型信息', async () => {
  const dir = await mkdtemp(path.join(area, 'doc-'));
  const res = await runCli(['doctor', '--json', '--cwd', dir]);
  const parsed = JSON.parse(res.output);
  assert.equal(typeof parsed.ok, 'boolean');
  assert.equal(parsed.node.ok, true);
  assert.equal(typeof parsed.git.ok, 'boolean');
  assert.deepEqual(parsed.tools.map(t => t.tool), ['claude', 'codex', 'agy', 'grok']);
  assert.ok(parsed.recommendedPreset && Array.isArray(parsed.recommendedPreset.participants));
  assert.ok(!parsed.recommendedPreset.participants.some(p => p.tool === 'grok'));
  assert.ok(!Object.values(parsed.recommendedPreset.relayRoles).some(r => r.tool === 'grok'));
  assert.ok(parsed.defaultModels && typeof parsed.defaultModels === 'object');
});

test('普通非 Git 目录支持 --cwd 会审、config 调模型与 meetings --json，且不生成 .git', async () => {
  const plainDir = await mkdtemp(path.join(externalArea, 'plain-中文 目录-'));
  await mkdir(path.join(plainDir, '.local'), { recursive: true });
  await writeFile(path.join(plainDir, 'notes.txt'), '纯文档目录测试\n', 'utf8');
  const scriptFile = path.join(plainDir, '.local', 'mock-plain.json');
  await writeFile(
    scriptFile,
    JSON.stringify({
      a: [{ text: '方案 A：适合普通资料目录直接讨论。' }],
      b: [{ text: '方案 B：免去初始化 Git 的步骤。' }],
    }),
    'utf8',
  );

  const prev = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptFile;
  try {
    // 1. Configure default models directly on non-Git folder via --cwd
    const setRes = await runCli([
      'config', 'set',
      '--cwd', plainDir,
      '--meeting', 'mock:a,mock:b',
      '--designer', 'mock:a',
      '--builder', 'mock:b',
      '--reviewer', 'mock:a',
      '--json',
    ]);
    assert.equal(setRes.code, 0);
    const cfg = JSON.parse(setRes.output);
    assert.equal(cfg.isGitRepo, false);
    assert.deepEqual(cfg.meeting.participants.map(p => `${p.tool}:${p.model}`), ['mock:a', 'mock:b']);
    assert.equal(cfg.relayRoles.builder.model, 'b');

    // 2. Run read-only meeting via --cwd without needing git init
    const askRes = await runCli(['ask', '评估普通目录讨论流程', '--cwd', plainDir, '--no-summary']);
    assert.equal(askRes.code, 0, askRes.output);

    const listRes = await runCli(['meetings', '--cwd', plainDir, '--json']);
    assert.equal(listRes.code, 0);
    const listed = JSON.parse(listRes.output);
    assert.equal(listed.meetings.length, 1);
    assert.equal(listed.meetings[0].rounds[0].status, 'done');

    // Confirm no .git directory was created
    await assert.rejects(readFile(path.join(plainDir, '.git', 'HEAD'), 'utf8'));

    // 3. Test --use-cli-defaults writes model: null participants
    const cliDefRes = await runCli(['config', 'set', '--cwd', plainDir, '--use-cli-defaults', '--json']);
    assert.equal(cliDefRes.code, 0);
    const cliDef = JSON.parse(cliDefRes.output);
    assert.ok(cliDef.meeting.participants.length > 0);
    assert.ok(cliDef.meeting.participants.every(p => p.model === null));
  } finally {
    if (prev === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prev;
  }
});

test('Git 仓库子目录仍被拒绝用于会审，防止 .crew 分散', async () => {
  const repoDir = await mkdtemp(path.join(area, 'git-sub-'));
  const subDir = path.join(repoDir, 'nested');
  await mkdir(subDir, { recursive: true });
  await execute('git', ['init', '-b', 'main'], { cwd: repoDir, timeoutMs: 15_000 });
  await assert.rejects(
    runCli(['meetings', '--cwd', subDir]),
    err => err.code === 'NOT_REPO_ROOT',
  );
});

test('crew ctl 自动读取本机令牌遥控网页工作台：status、open 非 Git 目录、config、ask --wait、decide 全链路', async () => {
  const stateDir = await mkdtemp(path.join(externalArea, 'state-'));
  const plainDir = await mkdtemp(path.join(externalArea, 'ctl-plain-'));
  await mkdir(path.join(plainDir, '.local'), { recursive: true });
  await writeFile(path.join(plainDir, 'doc.md'), '# 项目说明\n', 'utf8');
  const scriptFile = path.join(plainDir, '.local', 'mock-ctl.json');
  await writeFile(
    scriptFile,
    JSON.stringify({
      a: [{ text: '观点 A：优先支持零 Git 只读会审。' }],
      b: [{ text: '观点 B：用 crew ctl 保持浏览器实时同步。' }],
    }),
    'utf8',
  );

  const prevScript = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptFile;

  const ui = await startUiServer({
    cwd: null,
    port: 0,
    allowEmptyProject: true,
    persistState: true,
    registerInstance: true,
    stateDir,
    runtimeOverrides: {
      notifyFn: async () => ({ ok: true }),
      retryDelayMs: 0,
    },
  });

  try {
    // 1. status (without and with --show-url)
    const st1 = await runCli(['ctl', 'status', '--json'], { stateDir });
    assert.equal(st1.code, 0);
    const statusObj = JSON.parse(st1.output);
    assert.equal(statusObj.running, true);
    assert.equal(statusObj.port, ui.port);
    assert.equal(statusObj.url, undefined);

    const st2 = await runCli(['ctl', 'status', '--show-url', '--json'], { stateDir });
    assert.equal(JSON.parse(st2.output).url, ui.url);

    // 2. open plain non-Git directory remotely
    const opened = await runCli(['ctl', 'open', plainDir, '--json'], { stateDir });
    assert.equal(opened.code, 0);
    const openedObj = JSON.parse(opened.output);
    assert.equal(openedObj.meta.isGitRepo, false);
    assert.equal(openedObj.meta.hasProject, true);

    // 3. update default models remotely
    const cfgRes = await runCli(['ctl', 'config', '--meeting', 'mock:a,mock:b', '--json'], { stateDir });
    assert.equal(cfgRes.code, 0);
    const cfgObj = JSON.parse(cfgRes.output);
    assert.deepEqual(cfgObj.meetingConfig.participants.map(p => `${p.tool}:${p.model}`), ['mock:a', 'mock:b']);

    // 4. ask --wait --json via live UI server
    const askRes = await runCli(
      ['ctl', 'ask', '确认遥控流程正常', '--no-summary', '--wait', '--json'],
      { stateDir },
    );
    assert.equal(askRes.code, 0, askRes.output);
    const askObj = JSON.parse(askRes.output);
    assert.equal(askObj.ok, true);
    assert.equal(askObj.round, 1);
    assert.match(askObj.answers['mock-a'], /零 Git 只读会审/);
    assert.match(askObj.answers['mock-b'], /crew ctl/);

    // 5. decide remotely & verify DECISIONS.md written
    const decRes = await runCli(
      ['ctl', 'decide', askObj.meetingId, '--adopt', 'mock-a', '--title', '启用普通目录会审', '--json'],
      { stateDir },
    );
    assert.equal(decRes.code, 0, decRes.output);
    const decObj = JSON.parse(decRes.output);
    assert.equal(decObj.id, 'D-001');
    const ledger = await readFile(path.join(plainDir, 'DECISIONS.md'), 'utf8');
    assert.match(ledger, /启用普通目录会审/);
  } finally {
    await ui.close();
    if (prevScript === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prevScript;
  }
});
