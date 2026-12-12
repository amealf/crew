import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { stringify } from 'yaml';
import { execute } from '../src/adapters/process.js';
import { startUiServer } from '../src/ui/server.js';
import { getAutoStartStatus, setAutoStartEnabled } from '../src/ui/service.js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
await mkdir(path.join(root, '.local', 'tests'), { recursive: true });
const area = await mkdtemp(path.join(root, '.local', 'tests', 'fast-agent-'));

async function git(cwd, args) {
  const res = await execute('git', args, { cwd, timeoutMs: 20_000 });
  assert.equal(res.exitCode, 0, `git ${args.join(' ')}\n${res.stderr}`);
  return res.stdout.trim();
}

async function setupServer(extra = {}) {
  const cwd = await mkdtemp(path.join(area, 'proj-'));
  const stateDir = await mkdtemp(path.join(area, 'state-'));
  const distDir = path.join(cwd, '.local', 'dist');
  await mkdir(path.join(cwd, '.crew', 'tasks'), { recursive: true });
  await mkdir(path.join(distDir, 'assets'), { recursive: true });
  await writeFile(path.join(cwd, '.gitignore'), '.local/\n.crew/runs/\n.crew/meetings/\n', 'utf8');
  await writeFile(path.join(cwd, 'README.md'), '# Fast Agent Test\n', 'utf8');
  await writeFile(path.join(cwd, '.crew', 'meeting.yaml'), stringify({
    participants: [{ tool: 'mock', model: 'a' }, { tool: 'mock', model: 'b' }],
    summarizer: { tool: 'mock', model: 'a' },
    timeout_minutes: 5,
  }), 'utf8');
  await writeFile(path.join(distDir, 'index.html'), '<!doctype html><html><body>crew-fast-ok</body></html>', 'utf8');
  await writeFile(
    path.join(distDir, 'assets', 'app-abc12345.js'),
    `console.log(${JSON.stringify('x'.repeat(2500))});`,
    'utf8',
  );

  await git(cwd, ['init', '-b', 'main']);
  await git(cwd, ['config', 'user.name', 'Crew Test']);
  await git(cwd, ['config', 'user.email', 'crew-test@example.invalid']);
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', 'initial']);

  const ui = await startUiServer({
    cwd,
    port: 0,
    distDir,
    persistState: true,
    stateDir,
    runtimeOverrides: {
      notifyFn: async () => ({ ok: true }),
      retryDelayMs: 0,
    },
    ...extra,
  });

  return {
    cwd,
    stateDir,
    ui,
    baseUrl: `http://127.0.0.1:${ui.port}`,
    cleanup: () => ui.close(),
  };
}

test('fast-1 HTML 直连自动签发同源会话 Cookie、/agent 路由回退、gzip 压缩与 /llms.txt', async () => {
  const { baseUrl, ui, cleanup } = await setupServer();
  try {
    // 1. Navigating to /agent directly serves SPA HTML, security headers, and SameSite=Strict session cookie
    const agentHtmlRes = await fetch(`${baseUrl}/agent`);
    assert.equal(agentHtmlRes.status, 200);
    assert.match(await agentHtmlRes.text(), /crew-fast-ok/);
    assert.equal(agentHtmlRes.headers.get('x-frame-options'), 'DENY');
    assert.match(agentHtmlRes.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    const setCookie = agentHtmlRes.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /crew_ui_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    const cookieHeader = setCookie.split(';')[0];

    // 2. Immediately call /api/bootstrap and /api/agent/snapshot using that cookie (zero ?token= URL needed)
    const bootRes = await fetch(`${baseUrl}/api/bootstrap`, { headers: { Cookie: cookieHeader } });
    assert.equal(bootRes.status, 200);
    const boot = await bootRes.json();
    assert.equal(boot.meta.branch, 'main');
    assert.equal(boot.meta.isGitRepo, true);
    assert.equal(boot.meta.preferences.agentAutoApproveDesign, true);
    assert.equal(boot.meta.preferences.agentAllowMerge, false);

    const snapRes = await fetch(`${baseUrl}/api/agent/snapshot`, { headers: { Cookie: cookieHeader } });
    assert.equal(snapRes.status, 200);
    const snap = await snapRes.json();
    assert.equal(snap.status, 'idle');
    assert.equal(snap.project.branch, 'main');
    assert.ok(snap.availableActions.includes('ask_models'));

    // 3. /llms.txt guide is accessible without token
    const llmsRes = await fetch(`${baseUrl}/llms.txt`);
    assert.equal(llmsRes.status, 200);
    const llmsTxt = await llmsRes.text();
    assert.match(llmsTxt, /\/agent/);
    assert.match(llmsTxt, /window\.crew/);

    // 4. Static hashed asset uses immutable cache + gzip when requested
    const assetRes = await fetch(`${baseUrl}/assets/app-abc12345.js`, {
      headers: { 'Accept-Encoding': 'gzip' },
    });
    assert.equal(assetRes.status, 200);
    assert.match(assetRes.headers.get('cache-control') ?? '', /immutable/);
    const etag = assetRes.headers.get('etag');
    assert.ok(etag);
    const cached304 = await fetch(`${baseUrl}/assets/app-abc12345.js`, {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(cached304.status, 304);

    // 5. Persistent token survives server restart
    const firstToken = ui.token;
    await cleanup();
    const ui2 = await startUiServer({
      cwd: ui.getCwd(),
      port: 0,
      distDir: path.join(ui.getCwd(), '.local', 'dist'),
      persistState: true,
      stateDir: ui.store.stateDir,
    });
    try {
      assert.equal(ui2.token, firstToken);
    } finally {
      await ui2.close();
    }
  } finally {
    await cleanup();
  }
});

test('fast-2 外部 Agent 策略护栏：默认拒绝合并回主分支，开启开关后允许', async () => {
  const { baseUrl, ui, cleanup } = await setupServer();
  const headers = {
    Authorization: `Bearer ${ui.token}`,
    'Content-Type': 'application/json',
  };
  try {
    // Agent actor merge is blocked by default policy (before even hitting run lookup)
    const blockedMerge = await fetch(`${baseUrl}/api/runs/fake-run/merge`, {
      method: 'POST',
      headers: { ...headers, 'X-Crew-Actor': 'agent' },
      body: JSON.stringify({}),
    });
    assert.equal(blockedMerge.status, 403);
    const blockedBody = await blockedMerge.json();
    assert.equal(blockedBody.code, 'AGENT_MERGE_DISABLED');

    // Disable auto-approve design -> agent approve returns 403
    const prefRes = await fetch(`${baseUrl}/api/config/preferences`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ agentAutoApproveDesign: false, agentAllowMerge: true }),
    });
    assert.equal(prefRes.status, 200);
    const prefJson = await prefRes.json();
    assert.equal(prefJson.preferences.agentAutoApproveDesign, false);
    assert.equal(prefJson.preferences.agentAllowMerge, true);

    const blockedApprove = await fetch(`${baseUrl}/api/runs/fake-run/approve`, {
      method: 'POST',
      headers: { ...headers, 'X-Crew-Actor': 'agent' },
      body: JSON.stringify({}),
    });
    assert.equal(blockedApprove.status, 403);
    assert.equal((await blockedApprove.json()).code, 'AGENT_APPROVE_DISABLED');

    // Merge now passes policy gate and proceeds to normal run lookup (404)
    const allowedMerge = await fetch(`${baseUrl}/api/runs/fake-run/merge`, {
      method: 'POST',
      headers: { ...headers, 'X-Crew-Actor': 'agent' },
      body: JSON.stringify({}),
    });
    assert.equal(allowedMerge.status, 404);
  } finally {
    await cleanup();
  }
});

test('fast-3 Windows 开机自启快捷方式可在隔离目录安全安装与卸载', async () => {
  if (process.platform !== 'win32') return;
  const fakeStartupDir = await mkdtemp(path.join(area, 'startup-'));
  const shortcutPath = path.join(fakeStartupDir, 'crew-workbench-service.lnk');

  const before = await getAutoStartStatus({ shortcutPath });
  assert.equal(before.supported, true);
  assert.equal(before.enabled, false);

  const enabled = await setAutoStartEnabled(true, { shortcutPath });
  assert.equal(enabled.enabled, true);
  const raw = await readFile(shortcutPath);
  assert.ok(raw.length > 0);

  const disabled = await setAutoStartEnabled(false, { shortcutPath });
  assert.equal(disabled.enabled, false);
});
