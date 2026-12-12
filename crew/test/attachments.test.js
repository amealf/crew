import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import { execute } from '../src/adapters/process.js';
import { invocation as codexInvocation } from '../src/adapters/codex.js';
import {
  formatAttachmentsForPrompt,
  materializeAttachments,
  normalizeAttachmentInputs,
  safeServeMime,
} from '../src/attachments.js';
import { ask } from '../src/meeting.js';
import { loadMeeting } from '../src/meeting-log.js';
import { runTask } from '../src/engine.js';
import { startUiServer } from '../src/ui/server.js';
import { createStateStore } from '../src/ui/state-store.js';
import { ctlMain } from '../src/ctl-cli.js';
import { main as cliMain } from '../src/cli.js';

const root = fileURLToPath(new URL('..', import.meta.url));
await mkdir(path.join(root, '.local', 'tests'), { recursive: true });
const area = await mkdtemp(path.join(root, '.local', 'tests', 'attachments-'));
const quiet = { notifyFn: async () => ({ ok: true }), retryDelayMs: 0, log: () => {} };

// Minimal valid 1x1 transparent PNG
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const TINY_PNG_BUF = Buffer.from(TINY_PNG_BASE64, 'base64');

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
  await git(cwd, ['config', 'user.name', 'Crew Attach Test']);
  await git(cwd, ['config', 'user.email', 'crew-attach@example.invalid']);
  await git(cwd, ['config', 'core.autocrlf', 'false']);
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', 'initial']);
  return cwd;
}

async function withMockScript(cwd, scriptObj, fn) {
  await mkdir(path.join(cwd, '.local'), { recursive: true });
  const scriptPath = path.join(cwd, '.local', 'mock.json');
  await writeFile(scriptPath, JSON.stringify(scriptObj), 'utf8');
  const prev = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptPath;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = prev;
  }
}

async function createExternalFiles(prefix) {
  const extDir = await mkdtemp(path.join(area, `${prefix}-ext-`));
  const docPath = path.join(extDir, 'tech-spec.md');
  const imgPath = path.join(extDir, 'architecture.png');
  const htmlPath = path.join(extDir, 'raw.html');
  await writeFile(docPath, '# Architecture Spec\nUse SQLite WAL mode.\n', 'utf8');
  await writeFile(imgPath, TINY_PNG_BUF);
  await writeFile(htmlPath, '<script>alert(1)</script>', 'utf8');
  return { extDir, docPath, imgPath, htmlPath };
}

test('codex invocation 在传入图片时追加 -i 参数，未传图片时不追加', () => {
  const withoutImg = codexInvocation({ mode: 'read', model: 'gpt-5.4' }, 'D:\\proj');
  assert.ok(!withoutImg.includes('-i'));
  assert.equal(withoutImg.at(-1), '-');

  const withImgs = codexInvocation(
    { mode: 'read', model: 'gpt-5.4', images: ['D:\\proj\\.crew\\a.png', 'D:\\proj\\.crew\\b.jpg'] },
    'D:\\proj',
  );
  const dashIdx = withImgs.lastIndexOf('-');
  assert.ok(dashIdx > 0);
  assert.deepEqual(withImgs.slice(dashIdx - 4, dashIdx + 1), [
    '-i', 'D:\\proj\\.crew\\a.png',
    '-i', 'D:\\proj\\.crew\\b.jpg',
    '-',
  ]);
});

test('Attachment validation identifies the affected file', () => {
  assert.throws(() => normalizeAttachmentInputs(['readme.md', ' ']), /file path for attachment 2/);
  assert.throws(() => normalizeAttachmentInputs([{}]), /local file path or file contents for attachment 1/);
});

test('attachments 工具函数：同名去重、外部路径拷贝、安全 MIME 降级与提示词渲染', async () => {
  const cwd = await mkdtemp(path.join(area, 'unit-proj-'));
  const { docPath, imgPath, htmlPath } = await createExternalFiles('unit');

  const normalized = normalizeAttachmentInputs([
    docPath,
    { path: docPath },
    { name: 'mock.png', mime: 'image/png', dataBase64: TINY_PNG_BASE64 },
    { path: htmlPath },
    imgPath,
  ]);
  assert.equal(normalized.length, 5);

  const meetingBase = path.join(cwd, '.crew', 'meetings', 'm-1');
  await mkdir(meetingBase, { recursive: true });
  const records = await materializeAttachments({
    inputs: normalized,
    cwd,
    baseDir: meetingBase,
    relSubdir: 'rounds/r1/attachments',
  });
  assert.equal(records.length, 5);
  const paths = new Set(records.map(r => r.path));
  assert.equal(paths.size, 5);
  assert.equal(records[0].kind, 'file');
  assert.equal(records[2].kind, 'image');
  assert.equal(records[4].kind, 'image');

  // HTML/SVG must be downgraded to octet-stream when served locally
  assert.equal(safeServeMime('raw.html', 'text/html'), 'application/octet-stream');
  assert.equal(safeServeMime('icon.svg', 'image/svg+xml'), 'application/octet-stream');
  assert.equal(safeServeMime('architecture.png', 'image/png'), 'image/png');
  assert.equal(safeServeMime('tech-spec.md', 'text/markdown'), 'text/plain; charset=utf-8');

  const promptBlock = formatAttachmentsForPrompt(
    records,
    item => path.posix.join('.crew/meetings/m-1', item.path),
  );
  assert.match(promptBlock, /tech-spec\.md/);
  assert.match(promptBlock, /architecture\.png/);
  assert.match(promptBlock, /\[Image\]/);
  assert.match(promptBlock, /\[File\]/);
});

test('会审支持项目外本地文档与图片附件：自动拷贝、注入提示词、透传图片给 adapter、支持纯附件提问及二轮历史延续', async () => {
  const cwd = await createRepo('meeting-proj');
  const { docPath, imgPath } = await createExternalFiles('meeting');

  await withMockScript(cwd, {
    a: [
      { text: '已阅读 tech-spec.md 和架构图，同意采用 SQLite WAL。' },
      { text: '第一轮总结：两位参会者均已审查文档与架构图。' },
      { text: '第二轮补充：注意并发写入锁。' },
      { text: '第二轮总结：需要关注并发写入锁。' },
      { text: 'CLI 附件会审回答完成。' },
    ],
    b: [
      { text: '架构图清晰，建议为 WAL 增加定期 checkpoint。' },
      { text: '第二轮补充：同意检查 checkpoint 策略。' },
    ],
  }, async () => {
    // Round 1: empty question text + external MD + external PNG
    let createdId = null;
    const r1Code = await ask({
      cwd,
      question: '',
      withTools: 'mock:a,mock:b',
      attachments: [docPath, imgPath],
      onCreated: id => { createdId = id; },
      ...quiet,
    });
    assert.equal(r1Code, 0);
    assert.ok(createdId);
    const loaded1 = await loadMeeting(cwd, createdId);
    assert.equal(loaded1.state.rounds[0].status, 'done');
    assert.equal(loaded1.state.rounds[0].attachments.length, 2);

    const meetingDir = loaded1.dir;
    const q1 = await readFile(path.join(meetingDir, 'rounds', 'r1', 'question.md'), 'utf8');
    assert.match(q1, /Review the attached files/);

    // Check participant prompt & meta.json
    const promptA = await readFile(path.join(meetingDir, 'rounds', 'r1', 'mock-a', 'prompt.md'), 'utf8');
    assert.match(promptA, /## Attachments/);
    assert.match(promptA, /tech-spec\.md/);
    assert.match(promptA, /architecture\.png/);
    const metaA = JSON.parse(await readFile(path.join(meetingDir, 'rounds', 'r1', 'mock-a', 'meta.json'), 'utf8'));
    assert.equal(metaA.images.length, 1);
    assert.ok(metaA.images[0].endsWith('architecture.png'));
    await access(metaA.images[0]);

    // Check summarizer prompt also saw attachments
    const sumPrompt = await readFile(path.join(meetingDir, 'rounds', 'r1', 'summary', 'prompt.md'), 'utf8');
    assert.match(sumPrompt, /## Attachments/);
    assert.match(sumPrompt, /tech-spec\.md/);

    // Round 2 follow-up without new attachments still sees Round 1 attachment list in history
    const r2Code = await ask({
      cwd,
      meetingId: createdId,
      question: '再对比下刚才架构图的风险点',
      ...quiet,
    });
    assert.equal(r2Code, 0);
    const promptA2 = await readFile(path.join(meetingDir, 'rounds', 'r2', 'mock-a', 'prompt.md'), 'utf8');
    assert.match(promptA2, /### Round 1\nQuestion\n[\s\S]+\nAttachments\n/);
    assert.match(promptA2, /tech-spec\.md/);
    assert.match(promptA2, /architecture\.png/);

    // CLI `crew ask --attach` smoke test
    const logs = [];
    const code = await cliMain(
      ['ask', 'CLI 附件会审测试', '--cwd', cwd, '--with', 'mock:a', '--no-summary', '--attach', docPath, '--attach', imgPath],
      { log: msg => logs.push(msg), err: msg => logs.push(msg) },
    );
    assert.equal(code, 0, logs.join('\n'));
  });
});

test('代码接力（独立 worktree）支持外部文档与上传图片：自动镜像进隔离工作树、不污染 Git 提交、透传图片给模型', async () => {
  const cwd = await createRepo('relay-attach');
  const { docPath, imgPath } = await createExternalFiles('relay');

  const taskPath = path.join(cwd, '.crew', 'tasks', 'with-spec.yaml');
  await writeFile(taskPath, stringify({
    goal: '严格按照附件中的技术规范和架构图实现功能。',
    attachments: [docPath],
    roles: {
      designer: { tool: 'mock', model: 'designer' },
      builder: { tool: 'mock', model: 'builder' },
      reviewer: { tool: 'mock', model: 'reviewer' },
    },
    flow: ['design', { loop: ['build', 'check', 'review'] }],
    human_review: false,
    stop_when: { max_rounds: 2 },
  }), 'utf8');

  await withMockScript(cwd, {
    designer: [{ text: '# 设计方案\n已参考 tech-spec.md 和两张图片，新增 spec-impl.txt。' }],
    builder: [{ text: '按附件实现完成', files: { 'spec-impl.txt': 'wal-enabled\n' } }],
    reviewer: [{ text: '### 必须修改\n无\n### 结论\nVERDICT: APPROVED' }],
  }, async () => {
    const { state, runDir } = await runTask({
      cwd,
      taskName: 'with-spec',
      taskPath,
      attachments: [{ name: 'ui-ref.png', mime: 'image/png', dataBase64: TINY_PNG_BASE64 }, imgPath],
      ...quiet,
    });

    assert.equal(state.status, 'approved');
    assert.equal(state.attachments.length, 3);

    // Designer, builder, and reviewer prompts all contain ## Attachments
    const stepNames = (await readdir(path.join(runDir, 'steps'))).sort();
    const designDir = stepNames.find(n => n.includes('design'));
    const buildDir = stepNames.find(n => n.includes('build'));
    const reviewDir = stepNames.find(n => n.includes('review'));
    assert.ok(designDir && buildDir && reviewDir, `unexpected steps: ${stepNames.join(', ')}`);
    const designPrompt = await readFile(path.join(runDir, 'steps', designDir, 'prompt.md'), 'utf8');
    const buildPrompt = await readFile(path.join(runDir, 'steps', buildDir, 'prompt.md'), 'utf8');
    const reviewPrompt = await readFile(path.join(runDir, 'steps', reviewDir, 'prompt.md'), 'utf8');
    for (const p of [designPrompt, buildPrompt, reviewPrompt]) {
      assert.match(p, /## Attachments/);
      assert.match(p, /tech-spec\.md/);
      assert.match(p, /ui-ref\.png/);
      assert.match(p, /architecture\.png/);
    }

    // Adapter meta.json received the two image paths (mirrored inside the isolated worktree!)
    const designMeta = JSON.parse(await readFile(path.join(runDir, 'steps', designDir, 'meta.json'), 'utf8'));
    assert.equal(designMeta.images.length, 2);
    assert.ok(designMeta.images.every(p => p.includes('.crew') && p.includes('worktrees')));

    // Committed files on relay branch MUST NOT include any .crew/runs/ attachments
    const committedFiles = await git(cwd, ['ls-tree', '-r', '--name-only', state.branch]);
    assert.doesNotMatch(committedFiles, /\.crew\/runs\//);
    assert.doesNotMatch(committedFiles, /tech-spec\.md/);
    assert.doesNotMatch(committedFiles, /ui-ref\.png/);
  });
});

test('UI 服务端 + crew ctl ask --attach 端到端闭环：上传/本地路径/安全下载/路径穿越防护/dryRun 预览', async () => {
  const cwd = await createRepo('ui-attach');
  const stateDir = await mkdtemp(path.join(area, 'ui-state-'));
  const { docPath, imgPath, htmlPath } = await createExternalFiles('ui');

  await withMockScript(cwd, {
    a: [
      { text: 'A：已审阅 Google Drive 下载的文档和架构图。' },
      { text: '总结：文档和架构图已评审完毕。' },
      { text: 'A：已收到粘贴的截图和 HTML 文件。' },
      { text: '第二轮总结：附件审查完成。' },
    ],
    b: [
      { text: 'B：同意文档里的 SQLite WAL 方案。' },
      { text: 'B：截图清晰。' },
    ],
    builder: [{ text: '实现完成', files: { 'ui-att-ok.txt': 'ok\n' } }],
    reviewer: [{ text: '### 必须修改\n无\n### 结论\nVERDICT: APPROVED' }],
  }, async () => {
    const server = await startUiServer({
      cwd,
      port: 0,
      stateDir,
      runtimeOverrides: quiet,
    });

    try {
      const origin = new URL(server.url).origin;
      const authHeaders = {
        Authorization: `Bearer ${server.token}`,
        'Content-Type': 'application/json',
      };

      const store = createStateStore(stateDir);
      await store.writeInstance({
        pid: process.pid,
        port: server.port,
        url: server.url,
        startedAt: new Date().toISOString(),
      });

      // 1. Simulate Gemini downloading Google Drive docs and invoking `crew ctl ask --attach`
      const ctlLogs = [];
      const ctlExit = await ctlMain(
        [
          'ask',
          '帮我评审这份刚从 Google Drive 下载的文档和架构图',
          '--with', 'mock:a,mock:b',
          '--attach', docPath,
          '--attach', imgPath,
          '--wait',
          '--json',
        ],
        { stateDir, cwd, log: msg => ctlLogs.push(msg) },
      );
      assert.equal(ctlExit, 0, ctlLogs.join('\n'));
      const ctlOut = JSON.parse(ctlLogs.join('\n'));
      assert.equal(ctlOut.status, 'done');
      assert.ok(ctlOut.meetingId);

      // Fetch meeting detail and verify attachments are returned + downloadable via GET /attachment
      const detailRes = await fetch(`${origin}/api/meetings/${encodeURIComponent(ctlOut.meetingId)}`, {
        headers: { Authorization: `Bearer ${server.token}` },
      });
      assert.equal(detailRes.status, 200);
      const detail = await detailRes.json();
      const atts = detail.meeting.rounds[0].attachments;
      assert.equal(atts.length, 2);

      const pngAtt = atts.find(a => a.kind === 'image');
      const mdAtt = atts.find(a => a.kind === 'file');
      const pngRes = await fetch(
        `${origin}/api/meetings/${encodeURIComponent(ctlOut.meetingId)}/attachment?path=${encodeURIComponent(pngAtt.path)}`,
        { headers: { Authorization: `Bearer ${server.token}` } },
      );
      assert.equal(pngRes.status, 200);
      assert.equal(pngRes.headers.get('content-type'), 'image/png');
      assert.equal(pngRes.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await pngRes.arrayBuffer()), TINY_PNG_BUF);

      const mdRes = await fetch(
        `${origin}/api/meetings/${encodeURIComponent(ctlOut.meetingId)}/attachment?path=${encodeURIComponent(mdAtt.path)}`,
        { headers: { Authorization: `Bearer ${server.token}` } },
      );
      assert.equal(mdRes.status, 200);
      assert.match(await mdRes.text(), /SQLite WAL/);

      // Path traversal must be rejected
      const badRes = await fetch(
        `${origin}/api/meetings/${encodeURIComponent(ctlOut.meetingId)}/attachment?path=${encodeURIComponent('../../../package.json')}`,
        { headers: { Authorization: `Bearer ${server.token}` } },
      );
      assert.equal(badRes.status, 400);

      // 2. Follow-up with base64 upload + HTML file (and empty question text)
      const followRes = await fetch(`${origin}/api/meetings/${encodeURIComponent(ctlOut.meetingId)}/ask`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          question: '',
          attachments: [
            { name: 'paste.png', mime: 'image/png', dataBase64: TINY_PNG_BASE64 },
            { path: htmlPath },
          ],
        }),
      });
      assert.equal(followRes.status, 202);
      let checkedHtml = false;
      for (let i = 0; i < 60; i += 1) {
        const check = await (await fetch(`${origin}/api/meetings/${encodeURIComponent(ctlOut.meetingId)}`, {
          headers: { Authorization: `Bearer ${server.token}` },
        })).json();
        if (check.meeting.rounds.length >= 2 && check.meeting.rounds[1].status === 'done' && !check.activeJobId) {
          const htmlAtt = check.meeting.rounds[1].attachments.find(a => a.name === 'raw.html');
          assert.ok(htmlAtt);
          const htmlDownload = await fetch(
            `${origin}/api/meetings/${encodeURIComponent(ctlOut.meetingId)}/attachment?path=${encodeURIComponent(htmlAtt.path)}`,
            { headers: { Authorization: `Bearer ${server.token}` } },
          );
          assert.equal(htmlDownload.status, 200);
          assert.equal(htmlDownload.headers.get('content-type'), 'application/octet-stream');
          checkedHtml = true;
          break;
        }
        await delay(100);
      }
      assert.ok(checkedHtml, 'follow-up round with attachments should finish');

      // 3. Dry-run relay preview with attachments shows ## Attachments
      const dryRes = await fetch(`${origin}/api/runs`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          dryRun: true,
          sheetDraft: {
            name: 'preview-att',
            goal: '按附件实现',
            includeDesign: true,
            designer: 'mock:designer',
            builder: 'mock:builder',
            reviewer: 'mock:reviewer',
          },
          attachments: [{ path: docPath }],
        }),
      });
      assert.equal(dryRes.status, 200);
      const dryJson = await dryRes.json();
      assert.match(dryJson.prompt, /## Attachments/);
      assert.match(dryJson.prompt, /tech-spec\.md/);

      // 4. Real relay via POST /api/runs with attachments + GET /api/runs/:id/attachment
      await fetch(`${origin}/api/tasks`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'ui-relay-att',
          goal: '根据附件完成修改',
          includeDesign: false,
          approveDesign: false,
          humanReview: false,
          maxRounds: 2,
          builder: 'mock:builder',
          reviewer: 'mock:reviewer',
          overwrite: true,
        }),
      });
      const runStart = await fetch(`${origin}/api/runs`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          taskName: 'ui-relay-att',
          attachments: [{ name: 'spec.png', mime: 'image/png', dataBase64: TINY_PNG_BASE64 }],
        }),
      });
      assert.equal(runStart.status, 202);
      const { runId } = await runStart.json();

      let runDetail = null;
      for (let i = 0; i < 60; i += 1) {
        const r = await (await fetch(`${origin}/api/runs/${encodeURIComponent(runId)}`, {
          headers: { Authorization: `Bearer ${server.token}` },
        })).json();
        if (r.state?.status === 'approved' && !r.activeJobId) {
          runDetail = r;
          break;
        }
        await delay(100);
      }
      assert.ok(runDetail, 'run should complete');
      assert.equal(runDetail.state.attachments.length, 1);

      const runAttRes = await fetch(
        `${origin}/api/runs/${encodeURIComponent(runId)}/attachment?path=${encodeURIComponent(runDetail.state.attachments[0].path)}`,
        { headers: { Authorization: `Bearer ${server.token}` } },
      );
      assert.equal(runAttRes.status, 200);
      assert.equal(runAttRes.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await runAttRes.arrayBuffer()), TINY_PNG_BUF);

      const badRunAtt = await fetch(
        `${origin}/api/runs/${encodeURIComponent(runId)}/attachment?path=${encodeURIComponent('../state.json')}`,
        { headers: { Authorization: `Bearer ${server.token}` } },
      );
      assert.equal(badRunAtt.status, 400);
    } finally {
      await server.close();
    }
  });
});

test.after(async () => {
  await rm(area, { recursive: true, force: true }).catch(() => {});
});
