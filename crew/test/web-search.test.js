import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { invocation as claudeInvocation } from '../src/adapters/claude.js';
import { invocation as codexInvocation } from '../src/adapters/codex.js';
import { decideAcpPermission } from '../src/adapters/agy.js';
import { invocation as grokInvocation } from '../src/adapters/grok.js';
import { execute } from '../src/adapters/process.js';
import { startUiServer } from '../src/ui/server.js';

const root = fileURLToPath(new URL('..', import.meta.url));
await mkdir(path.join(root, '.local', 'tests'), { recursive: true });
const area = await mkdtemp(path.join(root, '.local', 'tests', 'web-search-'));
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
  await git(cwd, ['config', 'user.name', 'Crew WebSearch Test']);
  await git(cwd, ['config', 'user.email', 'crew-websearch@example.invalid']);
  await git(cwd, ['config', 'core.autocrlf', 'false']);
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', 'initial']);
  return cwd;
}

test('四家适配器默认开启只读联网搜索，关闭时严格切回离线边界', () => {
  // Claude
  const claudeOn = claudeInvocation({ mode: 'read' });
  assert.ok(claudeOn.includes('Read,Grep,Glob,WebSearch,WebFetch'));
  const claudeOff = claudeInvocation({ mode: 'read', webSearch: false });
  assert.ok(claudeOff.includes('Read,Grep,Glob'));
  assert.ok(!claudeOff.includes('Read,Grep,Glob,WebSearch,WebFetch'));

  // Codex
  const codexOn = codexInvocation({ mode: 'read' }, 'D:\\proj');
  assert.ok(codexOn.includes('web_search=live'));
  const codexOff = codexInvocation({ mode: 'read', webSearch: false }, 'D:\\proj');
  assert.ok(codexOff.includes('web_search=disabled'));

  // Grok
  const grokOn = grokInvocation({ mode: 'read' });
  assert.ok(!grokOn.includes('--disable-web-search'));
  assert.ok(grokOn.includes('Read,Grep,Glob,WebSearch,WebFetch'));
  const grokOff = grokInvocation({ mode: 'read', webSearch: false });
  assert.ok(grokOff.includes('--disable-web-search'));

  // agy ACP permission boundary
  const permOpts = [
    { optionId: 'allow', kind: 'allow_once' },
    { optionId: 'deny', kind: 'reject_once' },
  ];
  const webFetchCall = { toolCall: { toolCallId: 'w1', kind: 'fetch', title: 'read_url_content' }, options: permOpts };
  const webSearchCall = { toolCall: { toolCallId: 'w2', kind: 'search', title: 'search_web' }, options: permOpts };
  const editCall = { toolCall: { toolCallId: 'e1', kind: 'edit', title: 'write_file' }, options: permOpts };
  const execCall = { toolCall: { toolCallId: 'x1', kind: 'execute', title: 'run_shell' }, options: permOpts };

  // Default ON: read mode allows fetch & search_web, still rejects edit & shell execute
  assert.equal(decideAcpPermission(webFetchCall, 'read', { webSearch: true }).outcome.optionId, 'allow');
  assert.equal(decideAcpPermission(webSearchCall, 'read', { webSearch: true }).outcome.optionId, 'allow');
  assert.equal(decideAcpPermission(editCall, 'read', { webSearch: true }).outcome.optionId, 'deny');
  assert.equal(decideAcpPermission(execCall, 'read', { webSearch: true }).outcome.optionId, 'deny');

  // Switch OFF: read AND write modes both reject web fetch & search_web
  assert.equal(decideAcpPermission(webFetchCall, 'read', { webSearch: false }).outcome.optionId, 'deny');
  assert.equal(decideAcpPermission(webSearchCall, 'read', { webSearch: false }).outcome.optionId, 'deny');
  assert.equal(decideAcpPermission(webFetchCall, 'write', { webSearch: false }).outcome.optionId, 'deny');
  assert.equal(decideAcpPermission(editCall, 'write', { webSearch: false }).outcome.optionId, 'allow');
});

test('设置接口默认开启 webSearch，切换开关后实时生效于会审和接力执行', async () => {
  const cwd = await createRepo('ui-websearch');
  const stateDir = await mkdtemp(path.join(area, 'ui-state-'));
  const scriptPath = path.join(cwd, '.local', 'mock.json');
  await writeFile(scriptPath, JSON.stringify({
    a: [
      { text: '第 1 轮（联网开启）回答完成。' },
      { text: '第 1 轮总结完成。' },
      { text: '第 2 轮（联网关闭）回答完成。' },
      { text: '第 2 轮总结完成。' },
    ],
    builder: [{ text: '实现完成', files: { 'ws.txt': 'ok\n' } }],
    reviewer: [{ text: '### 必须修改\n无\n### 结论\nVERDICT: APPROVED' }],
  }), 'utf8');

  const prevScript = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptPath;
  const server = await startUiServer({ cwd, port: 0, stateDir, runtimeOverrides: quiet });

  try {
    const origin = new URL(server.url).origin;
    const authHeaders = { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' };

    // 1. Default preference in /api/meta is webSearch: true
    const meta1 = await (await fetch(`${origin}/api/meta`, { headers: { Authorization: `Bearer ${server.token}` } })).json();
    assert.equal(meta1.preferences?.webSearch, true);

    // 2. Round 1 runs with webSearch: true recorded in adapter meta.json
    const createRes = await fetch(`${origin}/api/meetings`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ question: '联网默认开启测试', participants: ['mock:a'] }),
    });
    assert.equal(createRes.status, 202);
    const { meetingId } = await createRes.json();

    for (let i = 0; i < 60; i += 1) {
      const d = await (await fetch(`${origin}/api/meetings/${encodeURIComponent(meetingId)}`, {
        headers: { Authorization: `Bearer ${server.token}` },
      })).json();
      if (d.meeting.rounds[0]?.status === 'done' && !d.activeJobId) break;
      await delay(100);
    }
    const r1Meta = JSON.parse(await readFile(path.join(cwd, '.crew', 'meetings', meetingId, 'rounds', 'r1', 'mock', 'meta.json'), 'utf8'));
    assert.equal(r1Meta.webSearch, true);

    // 3. Toggle webSearch OFF via Settings API -> /api/meta reflects false
    const saveRes = await fetch(`${origin}/api/config/preferences`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ webSearch: false }),
    });
    assert.equal(saveRes.status, 200);
    const saveJson = await saveRes.json();
    assert.equal(saveJson.preferences.webSearch, false);

    const meta2 = await (await fetch(`${origin}/api/meta`, { headers: { Authorization: `Bearer ${server.token}` } })).json();
    assert.equal(meta2.preferences?.webSearch, false);

    // 4. Follow-up Round 2 picks up webSearch: false immediately
    const askRes = await fetch(`${origin}/api/meetings/${encodeURIComponent(meetingId)}/ask`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ question: '关闭联网后再追问' }),
    });
    assert.equal(askRes.status, 202);
    for (let i = 0; i < 60; i += 1) {
      const d = await (await fetch(`${origin}/api/meetings/${encodeURIComponent(meetingId)}`, {
        headers: { Authorization: `Bearer ${server.token}` },
      })).json();
      if (d.meeting.rounds.length >= 2 && d.meeting.rounds[1]?.status === 'done' && !d.activeJobId) break;
      await delay(100);
    }
    const r2Meta = JSON.parse(await readFile(path.join(cwd, '.crew', 'meetings', meetingId, 'rounds', 'r2', 'mock', 'meta.json'), 'utf8'));
    assert.equal(r2Meta.webSearch, false);

    // 5. Relay also inherits webSearch: false
    await fetch(`${origin}/api/tasks`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'ws-relay',
        goal: '验证接力读取联网开关',
        includeDesign: false,
        approveDesign: false,
        humanReview: false,
        maxRounds: 1,
        builder: 'mock:builder',
        reviewer: 'mock:reviewer',
        overwrite: true,
      }),
    });
    const runRes = await fetch(`${origin}/api/runs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ taskName: 'ws-relay' }),
    });
    assert.equal(runRes.status, 202);
    const { runId } = await runRes.json();
    for (let i = 0; i < 60; i += 1) {
      const r = await (await fetch(`${origin}/api/runs/${encodeURIComponent(runId)}`, {
        headers: { Authorization: `Bearer ${server.token}` },
      })).json();
      if (r.state?.status === 'approved' && !r.activeJobId) break;
      await delay(100);
    }
    const stepDirs = (await readdir(path.join(cwd, '.crew', 'runs', runId, 'steps'))).sort();
    const buildDir = stepDirs.find(n => n.includes('build'));
    assert.ok(buildDir);
    const buildMeta = JSON.parse(await readFile(path.join(cwd, '.crew', 'runs', runId, 'steps', buildDir, 'meta.json'), 'utf8'));
    assert.equal(buildMeta.webSearch, false);
  } finally {
    await server.close();
    if (prevScript === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prevScript;
  }
});

test.after(async () => {
  await rm(area, { recursive: true, force: true }).catch(() => {});
});
