import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { mkdir, mkdtemp, writeFile, readFile, readdir, access } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import { main } from '../src/cli.js';
import { loadRun } from '../src/runlog.js';
import { execute } from '../src/adapters/process.js';

const root = fileURLToPath(new URL('..', import.meta.url));
await mkdir(path.join(root, '.local', 'tests'), { recursive: true });
const area = await mkdtemp(path.join(root, '.local', 'tests', 'meeting-'));
const answer = (text, extra = {}) => ({ text, ...extra });
const summary = text => answer(`### 一致\n参会者同意先验证。\n### 分歧\n无\n### 推荐\n${text}\n### 决议草稿\n标题：会审建议\n${text}`);

async function git(cwd, args) {
  const result = await execute('git', args, { cwd, timeoutMs: 20_000 });
  assert.equal(result.exitCode, 0, `git ${args.join(' ')}\n${result.stderr}`);
  return result.stdout.trim();
}

async function fixture(script, options, fn) {
  const cwd = await mkdtemp(path.join(area, 'project-'));
  await mkdir(path.join(cwd, '.local'), { recursive: true });
  await mkdir(path.join(cwd, '.crew', 'tasks'), { recursive: true });
  await writeFile(path.join(cwd, '.gitignore'), '.local/\n.crew/runs/\n.crew/meetings/\n', 'utf8');
  const config = {
    participants: [{ tool: 'mock', model: 'a' }, { tool: 'mock', model: 'b' }, { tool: 'mock', model: 'c' }],
    summarizer: { tool: 'mock', model: 's' }, timeout_minutes: 15, ...options.config,
  };
  await writeFile(path.join(cwd, '.crew', 'meeting.yaml'), stringify(config), 'utf8');
  await writeFile(path.join(cwd, '.crew', 'tasks', 'task.yaml'), stringify({
    goal: '会审进行时仍可运行一个独立接力任务。',
    roles: { builder: { tool: 'mock', model: 'builder' }, reviewer: { tool: 'mock', model: 'reviewer' } },
    flow: [{ loop: ['build', 'review'] }],
  }), 'utf8');
  if (options.decisions !== undefined) await writeFile(path.join(cwd, 'DECISIONS.md'), options.decisions, 'utf8');
  const scriptFile = path.join(cwd, '.local', 'mock.json');
  await writeFile(scriptFile, JSON.stringify(script), 'utf8');
  await git(cwd, ['init', '-b', 'main']);
  await git(cwd, ['config', 'user.name', 'Crew Meeting Test']);
  await git(cwd, ['config', 'user.email', 'crew-meeting-test@example.invalid']);
  await git(cwd, ['config', 'core.autocrlf', 'false']);
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', 'initial']);
  const initialCommit = await git(cwd, ['rev-parse', 'HEAD']);
  const original = process.env.CREW_MOCK_SCRIPT;
  process.env.CREW_MOCK_SCRIPT = scriptFile;
  const cli = async (args, overrides = {}) => {
    const logs = [];
    const code = await main(args, { cwd, log: value => logs.push(String(value)), notifyFn: async () => ({ ok: true }), retryDelayMs: 0, ...overrides });
    return { code, logs, output: logs.join('\n') };
  };
  const cursors = async () => JSON.parse(await readFile(`${scriptFile}.cursor.json`, 'utf8')).indices;
  const meetings = async () => {
    const base = path.join(cwd, '.crew', 'meetings');
    const entries = await readdir(base, { withFileTypes: true });
    const found = [];
    for (const item of entries) {
      if (!item.isDirectory()) continue;
      const directory = path.join(base, item.name);
      const file = path.join(directory, 'meeting.json');
      found.push({ directory, file, state: JSON.parse(await readFile(file, 'utf8')) });
    }
    return found.sort((a, b) => b.state.updatedAt.localeCompare(a.state.updatedAt) || b.state.meetingId.localeCompare(a.state.meetingId));
  };
  const latest = async () => (await meetings())[0];
  try { await fn({ cwd, cli, cursors, meetings, latest, initialCommit }); }
  finally {
    if (original === undefined) delete process.env.CREW_MOCK_SCRIPT;
    else process.env.CREW_MOCK_SCRIPT = original;
  }
}

async function roundFile(meeting, relative) {
  assert.equal(typeof relative, 'string');
  assert.equal(path.isAbsolute(relative), false);
  assert.equal(relative.includes('\\'), false);
  return readFile(path.join(meeting.directory, relative), 'utf8');
}
const outputFile = (meeting, n, participant) => meeting.state.rounds[n - 1].answers[participant].output;
const promptFile = (meeting, n, participant) => path.join(meeting.directory, path.dirname(outputFile(meeting, n, participant)), 'prompt.md');
async function waitUntil(fn, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
    await delay(20);
  }
  throw new Error('等待会审中间状态超时。');
}

test('5a-1 三位只读参会者并行回答，问题、回答和总结记录完整', async () => {
  await fixture({ a: [answer('A 的独立建议', { delayMs: 1000 })], b: [answer('B 的独立建议', { delayMs: 1000 })], c: [answer('C 的独立建议', { delayMs: 1000 })], s: [summary('先完成验证')] }, {}, async ({ cwd, cli, latest, cursors, initialCommit }) => {
    await writeFile(path.join(cwd, 'dirty.txt'), '会审允许未提交的工作区。', 'utf8');
    const question = '中文会审问题\n第二行仍应保留。';
    const started = performance.now();
    const result = await cli(['ask', question, '--with', 'mock:a,mock:b,mock:c']);
    const elapsedMs = performance.now() - started;
    assert.equal(result.code, 0, result.output);
    assert.ok(elapsedMs < 2750, `三位各等待 1000ms 的参会者应并行，实际总耗时 ${Math.round(elapsedMs)}ms。`);
    const meeting = await latest();
    assert.equal(meeting.state.rounds.length, 1);
    const round = meeting.state.rounds[0];
    assert.equal(round.status, 'done');
    assert.equal(await roundFile(meeting, round.question), question);
    for (const id of ['mock-a', 'mock-b', 'mock-c']) {
      assert.equal(round.answers[id].status, 'ok');
      await roundFile(meeting, round.answers[id].output);
      const step = path.dirname(path.join(meeting.directory, round.answers[id].output));
      for (const filename of ['prompt.md', 'output.md', 'raw.log', 'stderr.log', 'meta.json']) await access(path.join(step, filename));
      assert.equal(JSON.parse(await readFile(path.join(step, 'meta.json'), 'utf8')).mode, 'read');
    }
    assert.equal(round.summary.status, 'ok');
    assert.match(await roundFile(meeting, round.summary.output), /一致[\s\S]*分歧[\s\S]*推荐[\s\S]*决议草稿/);
    await access(path.join(meeting.directory, 'events.log'));
    assert.deepEqual(await cursors(), { a: 1, b: 1, c: 1, s: 1 });
    assert.equal(await git(cwd, ['branch', '--show-current']), 'main');
    assert.equal(await git(cwd, ['rev-parse', 'HEAD']), initialCommit);
  });
});

test('会审即时显示开始、等待、完成和总结，正文仍按参会顺序打印', async () => {
  const intervalMs = 120;
  await fixture({
    a: [answer('A 的完整回答', { delayMs: 1_000 })],
    b: [answer('B 的完整回答', { delayMs: 60 })],
    c: [answer('C 的完整回答', { delayMs: 250 })],
    s: [{ ...summary('总结正文'), delayMs: 400 }],
  }, {}, async ({ cli }) => {
    const lines = [];
    const result = await cli(['ask', '检查即时进度'], {
      progressIntervalMs: intervalMs,
      log: line => lines.push({ line, time: performance.now() }),
    });
    assert.equal(result.code, 0);
    const start = lines.filter(({ line }) => line.endsWith('is responding…'));
    assert.deepEqual(start.map(({ line }) => line), ['· mock-a is responding…', '· mock-b is responding…', '· mock-c is responding…']);
    const find = pattern => {
      const index = lines.findIndex(({ line }) => pattern.test(line));
      assert.notEqual(index, -1, String(pattern));
      return index;
    };
    const finishedB = find(/^✓ mock-b answered \(\d+s\)$/);
    const finishedA = find(/^✓ mock-a answered \(\d+s\)$/);
    const finishedC = find(/^✓ mock-c answered \(\d+s\)$/);
    const summaryStart = find(/^· mock is writing the summary…$/);
    const bodyA = find(/^\nmock-a \(ok\)\nA 的完整回答$/);
    const bodyB = find(/^\nmock-b \(ok\)\nB 的完整回答$/);
    const bodyC = find(/^\nmock-c \(ok\)\nC 的完整回答$/);
    const summaryBody = find(/^\nSummary\n[\s\S]*总结正文/);
    assert.ok(lines.indexOf(start.at(-1)) < finishedB && finishedB < finishedA);
    assert.ok(Math.max(finishedA, finishedC) < summaryStart && summaryStart < bodyA);
    assert.ok(bodyA < bodyB && bodyB < bodyC && bodyC < summaryBody);
    const waiting = lines.slice(finishedB + 1, finishedA).filter(({ line }) => line.startsWith('Waiting for '));
    assert.ok(waiting.length >= 2, '等待较慢参会者时应持续提示');
    for (const [i, entry] of waiting.entries()) {
      assert.match(entry.line, /^Waiting for mock-a(?:, mock-c)? \(\d+s elapsed\)$/);
      if (i > 0) assert.ok(entry.time - waiting[i - 1].time >= intervalMs - 10);
    }
    assert.ok(lines.slice(summaryStart + 1, bodyA).some(({ line }) => /^Waiting for mock to summarize/.test(line)));
  });
});

test('5a-2 超时与额度失败不影响成功回答，总结列出失败状态且额度不重试', async () => {
  await fixture({
    a: [answer('超时', { timedOut: true }), answer('再次超时', { timedOut: true })],
    b: [answer('额度不足', { quotaHit: true })], c: [answer('SUCCESS_C_ONLY')], s: [summary('保留 C 的建议')],
  }, {}, async ({ cli, latest, cursors }) => {
    const result = await cli(['ask', '比较可行方案']);
    assert.equal(result.code, 0, result.output);
    const meeting = await latest();
    const round = meeting.state.rounds[0];
    assert.equal(round.status, 'done');
    assert.equal(round.answers['mock-a'].status, 'timeout');
    assert.equal(round.answers['mock-b'].status, 'quota');
    assert.equal(round.answers['mock-c'].status, 'ok');
    assert.match(result.output, /Round 1 \(partial\)/);
    assert.equal(result.logs.filter(line => /^✗ mock-a timed out \(\d+s\) · Retrying now$/.test(line)).length, 1);
    assert.equal(result.logs.filter(line => /^✗ mock-a timed out \(\d+s\)$/.test(line)).length, 1);
    assert.equal(result.logs.filter(line => /^✗ mock-b reached the usage limit \(\d+s\)$/.test(line)).length, 1);
    assert.equal(await roundFile(meeting, round.answers['mock-c'].output), 'SUCCESS_C_ONLY');
    const summaryPrompt = await readFile(path.join(meeting.directory, 'rounds', 'r1', 'summary', 'prompt.md'), 'utf8');
    assert.ok(summaryPrompt.includes(round.answers['mock-c'].output) || summaryPrompt.includes(path.basename(path.dirname(round.answers['mock-c'].output))));
    assert.match(summaryPrompt, /mock-a[^\n]*(timeout|超时)/);
    assert.match(summaryPrompt, /mock-b[^\n]*(quota|额度)/);
    assert.doesNotMatch(summaryPrompt, /mock-a[^\n]*output\.md|mock-b[^\n]*output\.md/);
    assert.deepEqual(await cursors(), { a: 2, b: 1, c: 1, s: 1 });
  });
});

test('5a-3 全部失败时状态 failed、退出 2、跳过总结', async () => {
  await fixture({ a: [answer('额度不足', { quotaHit: true })], b: [answer('额度不足', { quotaHit: true })], c: [answer('额度不足', { quotaHit: true })], s: [summary('不应执行')] }, {}, async ({ cli, latest, cursors }) => {
    const result = await cli(['ask', '全部失败问题']);
    assert.equal(result.code, 2);
    const meeting = await latest();
    const round = meeting.state.rounds[0];
    assert.equal(round.status, 'failed');
    assert.ok(!round.summary?.output);
    assert.equal((await cursors()).s, undefined);
    await assert.rejects(access(path.join(meeting.directory, 'rounds', 'r1', 'summary.md')), { code: 'ENOENT' });
  });
});

test('5a-4 --to 可使用最近会审，只追问目标且各人历史互不混入', async () => {
  await fixture({ a: [answer('A_PRIVATE_R1'), answer('A_PRIVATE_R2'), answer('A_PRIVATE_R3')], b: [answer('B_PRIVATE_R1'), answer('B_PRIVATE_R3')], c: [answer('C_PRIVATE_R1'), answer('C_PRIVATE_R3')], s: [summary('初轮总结')] }, {}, async ({ cli, latest, cursors }) => {
    assert.equal((await cli(['ask', 'FIRST_SHARED_QUESTION'])).code, 0);
    const first = await latest();
    assert.equal((await cli(['ask', 'ONLY_A_FOLLOWUP', '--to', 'mock-a', '--no-summary'])).code, 0);
    const second = await latest();
    assert.equal(second.state.meetingId, first.state.meetingId);
    assert.deepEqual(second.state.rounds[1].to, ['mock-a']);
    assert.deepEqual(await cursors(), { a: 2, b: 1, c: 1, s: 1 });
    const prompt = await readFile(promptFile(second, 2, 'mock-a'), 'utf8');
    assert.match(prompt, /FIRST_SHARED_QUESTION/);
    assert.match(prompt, /A_PRIVATE_R1/);
    assert.doesNotMatch(prompt, /B_PRIVATE_R1|C_PRIVATE_R1/);
    assert.equal((await cli(['ask', 'THIRD_SHARED_QUESTION', '--meeting', first.state.meetingId, '--no-summary'])).code, 0);
    const third = await latest();
    for (const id of ['mock-b', 'mock-c']) {
      const otherPrompt = await readFile(promptFile(third, 3, id), 'utf8');
      assert.doesNotMatch(otherPrompt, /ONLY_A_FOLLOWUP|A_PRIVATE_R2/);
      assert.match(otherPrompt, /FIRST_SHARED_QUESTION/);
    }
  });
});

test('5a-5 超过 60000 字符时保留首轮和最近完整回答，中间回答改为问题与记录路径', async () => {
  const firstAnswer = `FIRST_COMPLETE_${'A'.repeat(22000)}`;
  const middleAnswer = `MIDDLE_MUST_BE_OMITTED_${'B'.repeat(25000)}`;
  const recentAnswer = `RECENT_COMPLETE_${'C'.repeat(25000)}`;
  await fixture({ a: [answer(firstAnswer), answer(middleAnswer), answer(recentAnswer), answer('第四轮答案')] }, { config: { participants: [{ tool: 'mock', model: 'a' }] } }, async ({ cli, latest }) => {
    assert.equal((await cli(['ask', 'FIRST_QUESTION', '--no-summary'])).code, 0);
    const meetingId = (await latest()).state.meetingId;
    for (const question of ['MIDDLE_QUESTION', 'RECENT_QUESTION', 'FOURTH_QUESTION']) {
      assert.equal((await cli(['ask', question, '--meeting', meetingId, '--no-summary'])).code, 0);
    }
    const meeting = await latest();
    const prompt = await readFile(promptFile(meeting, 4, 'mock'), 'utf8');
    assert.ok(prompt.includes(firstAnswer));
    assert.ok(prompt.includes(recentAnswer));
    assert.match(prompt, /MIDDLE_QUESTION/);
    assert.doesNotMatch(prompt, /MIDDLE_MUST_BE_OMITTED/);
    assert.match(prompt, /were omitted/);
    assert.ok(prompt.includes(meetingId));
    assert.match(prompt, /full record/);
    assert.ok(prompt.length < 61000, `省略后的提示词长度为 ${prompt.length}`);
  });
});

test('5a-6 中断保留已完成回答，--retry 只补跑未成功者并总结', async () => {
  await fixture({ a: [answer('A_ALREADY_FINISHED', { delayMs: 10 })], b: [answer('B_INTERRUPTED', { delayMs: 5000 }), answer('B_RETRIED')], c: [answer('C_INTERRUPTED', { delayMs: 5000 }), answer('C_RETRIED')], s: [summary('重试后的总结')] }, {}, async ({ cli, latest, cursors }) => {
    const controller = new AbortController();
    let settled = false;
    const running = cli(['ask', '中断恢复问题'], { signal: controller.signal }).finally(() => { settled = true; });
    running.catch(() => {});
    try {
      await waitUntil(async () => {
        let meeting;
        try { meeting = await latest(); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
        return meeting?.state.rounds[0]?.answers['mock-a']?.status === 'ok';
      });
      controller.abort();
      assert.equal((await running).code, 2);
      const interrupted = await latest();
      assert.equal(interrupted.state.rounds[0].status, 'interrupted');
      assert.equal(interrupted.state.rounds[0].answers['mock-a'].status, 'ok');
      assert.equal((await cli(['ask', '--retry'])).code, 0);
      const completed = await latest();
      assert.equal(completed.state.rounds.length, 1);
      assert.equal(completed.state.rounds[0].status, 'done');
      assert.equal(await roundFile(completed, outputFile(completed, 1, 'mock-a')), 'A_ALREADY_FINISHED');
      assert.equal(completed.state.rounds[0].summary.status, 'ok');
      assert.deepEqual(await cursors(), { a: 1, b: 2, c: 2, s: 1 });
    } finally {
      if (!settled) { controller.abort(); await running.catch(() => {}); }
    }
  });
});

test('5a-7 --with 校验报字段错误，追问名单固定，配置未知字段有警告', async () => {
  await fixture({ a: [answer('A')], b: [answer('B')], c: [answer('C')], s: [summary('总结')] }, { config: { unknown_option: 1 } }, async ({ cli, latest }) => {
    for (const withValue of ['unknown:a', 'mock:a,mock:a', 'mock:a_b,mock:a-b']) {
      await assert.rejects(cli(['ask', '坏参会者', '--with', withValue]), /with|participants|工具|编号|重复/);
    }
    const first = await cli(['ask', '合法参会者']);
    assert.equal(first.code, 0, first.output);
    assert.match(first.output, /unknown_option/);
    const meeting = await latest();
    await assert.rejects(cli(['ask', '追问', '--meeting', meeting.state.meetingId, '--with', 'mock:a']), /with|参会者|名单/);
  });
});

test('5a-8 决议先预览，确认后按最大编号追加，采纳最近一次成功回答', async () => {
  const existing = '# 项目决议\n\n## D-004 旧决定\n旧内容\n\n## D-012 最新编号\n保留且没有末尾换行';
  await fixture({ a: [answer('A_FIRST_SUCCESS'), answer('A_LATEST_SUCCESS'), answer('失败', { exitCode: 1 }), answer('再次失败', { exitCode: 1 })], b: [answer('B_FIRST_SUCCESS')] }, { decisions: existing, config: { participants: [{ tool: 'mock', model: 'a' }, { tool: 'mock', model: 'b' }] } }, async ({ cwd, cli, latest }) => {
    assert.equal((await cli(['ask', '初轮', '--no-summary'])).code, 0);
    const meetingId = (await latest()).state.meetingId;
    assert.equal((await cli(['ask', '成功追问', '--to', 'mock-a', '--no-summary'])).code, 0);
    assert.equal((await cli(['ask', '失败追问', '--to', 'mock-a', '--no-summary'])).code, 2);
    const preview = await cli(['decide', '--adopt', 'mock-a', '--title', '采纳 A']);
    assert.equal(preview.code, 0);
    assert.match(preview.output, /A_LATEST_SUCCESS/);
    assert.match(preview.output, /--yes/);
    assert.equal(await readFile(path.join(cwd, 'DECISIONS.md'), 'utf8'), existing);
    assert.equal((await latest()).state.decisions.length, 0);
    const written = await cli(['decide', meetingId, '--adopt', 'mock-a', '--title', '采纳 A', '--yes']);
    assert.equal(written.code, 0, written.output);
    const content = await readFile(path.join(cwd, 'DECISIONS.md'), 'utf8');
    assert.ok(content.startsWith(existing));
    assert.match(content, /\n\n## D-013 采纳 A/);
    const added = content.slice(existing.length);
    assert.match(added, /- Status: Active\n- Date: \d{4}-\d{2}-\d{2}\n- Source: Meeting ask-[\d-]+ · Round 2 · Adopted from mock-a\n/);
    assert.match(added, /Adopted from mock-a \(round 2\)/);
    assert.match(added, /A_LATEST_SUCCESS/);
    assert.doesNotMatch(added, /A_FIRST_SUCCESS|B_FIRST_SUCCESS/);
    const decision = (await latest()).state.decisions[0];
    assert.equal(decision.id, 'D-013');
    assert.equal(decision.adoptedFrom, 'mock-a');
    assert.equal(decision.round, 2);
    assert.match(written.output, /git add DECISIONS\.md.*git commit -m "Add decision D-013"/);
  });
  await fixture({ a: [answer('只有一位参会者')] }, { config: { participants: [{ tool: 'mock', model: 'a' }] } }, async ({ cwd, cli, latest }) => {
    assert.equal((await cli(['ask', '新项目决议', '--no-summary'])).code, 0);
    await assert.rejects(access(path.join(cwd, 'DECISIONS.md')), { code: 'ENOENT' });
    assert.equal((await cli(['decide', '--text', '由我直接决定采用简单方案', '--yes'])).code, 0);
    assert.match(await readFile(path.join(cwd, 'DECISIONS.md'), 'utf8'), /^## D-001 /);
    assert.equal((await latest()).state.decisions[0].id, 'D-001');
  });
});

test('5a-9 决议本已写而 JSON 失败时，下次补记且不重复追加', async () => {
  await fixture({ a: [answer('A')] }, { config: { participants: [{ tool: 'mock', model: 'a' }] } }, async ({ cwd, cli, latest }) => {
    assert.equal((await cli(['ask', '事务恢复', '--no-summary'])).code, 0);
    let writes = 0;
    const args = ['decide', '--text', '只追加一次的事务决议', '--title', '事务恢复', '--yes'];
    await assert.rejects(cli(args, { saveMeetingFn: async () => { writes += 1; throw new Error('INJECTED_MEETING_WRITE_FAILURE'); } }), /INJECTED_MEETING_WRITE_FAILURE/);
    assert.equal(writes, 1);
    const decisionsPath = path.join(cwd, 'DECISIONS.md');
    const once = await readFile(decisionsPath, 'utf8');
    assert.equal((once.match(/^## D-\d+/gm) ?? []).length, 1);
    assert.equal((await latest()).state.decisions.length, 0);
    assert.equal((await cli(args)).code, 0);
    assert.equal(await readFile(decisionsPath, 'utf8'), once);
    const records = (await latest()).state.decisions;
    assert.equal(records.length, 1);
    assert.equal(records[0].id, 'D-001');
  });
});

test('Mixed decision records recover a pending legacy adoption and append in English', async () => {
  const { readMeetingDecisions } = await import('../src/meeting-decisions.js');
  await fixture({ a: [answer('A')] }, { config: { participants: [{ tool: 'mock', model: 'a' }] } }, async ({ cwd, cli, latest }) => {
    assert.equal((await cli(['ask', 'Initial question', '--no-summary'])).code, 0);
    const { meetingId } = (await latest()).state;
    const file = path.join(cwd, 'DECISIONS.md');
    const legacy = [
      '## D-001 Earlier decision', '- 状态：Active', '- 日期：2026-01-02',
      '- 来源：会审 ' + meetingId + ' 第 1 轮，采纳自 mock', '', '采纳自 mock（第 1 轮）', '', 'A', '',
    ].join('\r\n');
    await writeFile(file, legacy, 'utf8');
    assert.equal((await cli(['decide', '--adopt', 'mock', '--title', 'Earlier decision', '--yes'])).code, 0);
    assert.equal(await readFile(file, 'utf8'), legacy);
    assert.equal((await cli(['decide', '--text', 'B', '--title', 'New decision', '--yes'])).code, 0);
    const ledger = await readFile(file, 'utf8');
    assert.ok(ledger.startsWith(legacy));
    assert.match(ledger, /## D-002 New decision\n- Status: Active/);
    const entries = await readMeetingDecisions(cwd);
    assert.deepEqual(entries.map(({ meetingId, record }) => [meetingId, record.id, record.round, record.adoptedFrom]), [
      [meetingId, 'D-001', 1, 'mock'], [meetingId, 'D-002', 1, null],
    ]);
    assert.equal(entries[0].block, legacy.trimEnd());
  });
});

test('决议草稿标题兼容普通冒号、加粗和列表，并清理首尾标记', async () => {
  const variants = [
    ['TITLE: Review queue', 'Review queue', 'Decision draft'],
    ['- **TITLE:** Resolve the conflict', 'Resolve the conflict', 'Decision Draft'],
    ['**标题：** 保留暂停状态', '保留暂停状态'],
    ['**标题**：调整计时规则', '调整计时规则'],
    ['- 标题：增加恢复测试', '增加恢复测试'],
    ['标题：  ***发布 * 暂停方案***  ', '发布 * 暂停方案'],
    ['标题:  ```  校对计时文档  ```  ', '校对计时文档'],
  ];
  const summaries = variants.map(([line, , heading = '决议草稿']) => answer(`### Recommendation\nTITLE: Ignore this line\n\n### ${heading}\n${line}\nDraft body`));
  await fixture({ a: [answer('这是回答正文，不是决议标题。')], s: summaries },
    { config: { participants: [{ tool: 'mock', model: 'a' }] } }, async ({ cli }) => {
      assert.equal((await cli(['ask', '怎样处理暂停？', '--no-summary'])).code, 0);
      for (const [line, title] of variants) {
        assert.equal((await cli(['summarize'])).code, 0);
        const preview = await cli(['decide', '--adopt', 'mock']);
        const heading = preview.output.split(/\r?\n/).find(value => value.startsWith('## D-001 '));
        assert.equal(heading, `## D-001 ${title}`, line);
      }
    });
});

test('Meeting routes distinguish missing records and busy locks by code', async () => {
  const { createMeetingRoutes } = await import('../src/ui/routes-meetings.js');
  const { createMeeting, meetingLock, saveMeeting } = await import('../src/meeting-log.js');
  const { acquireIpcLock } = await import('../src/runlog.js');
  const cwd = await mkdtemp(path.join(area, 'routes-'));
  const routes = createMeetingRoutes({ cwd, jobs: { getActiveByTarget: () => null } });
  const missing = { status: 404, code: 'MEETING_NOT_FOUND' };
  await assert.rejects(routes.getMeetingDetail('invalid'), missing);
  await assert.rejects(routes.getMeetingDetail('ask-20260101-120000'), missing);

  const meeting = await createMeeting(cwd, 'Example', { participants: [] });
  const id = meeting.state.meetingId;
  meeting.state.rounds.push({ n: 1, status: 'done' });
  await saveMeeting(meeting);
  const body = [Buffer.from(JSON.stringify({ title: 'New title', text: 'Decision' }))];
  const releaseMeeting = await meetingLock(cwd, id);
  try {
    const busy = { status: 409, code: 'MEETING_BUSY' };
    await assert.rejects(routes.handleUpdateMeeting(body, null, id), busy);
    await assert.rejects(routes.handleUpdateMeetingParticipants(body, null, id), busy);
    await assert.rejects(routes.handleDecideCommit(body, null, id), { status: 409, code: 'LOCK_CONFLICT' });
  } finally { await releaseMeeting(); }
  const releaseLedger = await acquireIpcLock(cwd, 'decision-book', 'Unrelated lock message');
  try {
    await assert.rejects(routes.handleDecideCommit(body, null, id), { status: 409, code: 'LOCK_CONFLICT' });
  } finally { await releaseLedger(); }
});

test('5a-10 同会审写锁互斥，会审进行时仍能取得 crew run 项目锁', async () => {
  await fixture({ a: [answer('初轮完成'), answer('长追问完成', { delayMs: 2000 })], builder: [answer('实现完成', { files: { 'value.txt': '同时运行成功\n' } })], reviewer: [answer('VERDICT: APPROVED')] }, { config: { participants: [{ tool: 'mock', model: 'a' }] } }, async ({ cwd, cli, latest }) => {
    assert.equal((await cli(['ask', '初轮', '--no-summary'])).code, 0);
    const meetingId = (await latest()).state.meetingId;
    const controller = new AbortController();
    let settled = false;
    const holding = cli(['ask', '持有写锁的追问', '--meeting', meetingId, '--no-summary'], { signal: controller.signal }).finally(() => { settled = true; });
    holding.catch(() => {});
    try {
      await waitUntil(async () => {
        const latestRound = (await latest()).state.rounds.at(-1);
        return latestRound.n === 2 && latestRound.status === 'running';
      });
      await assert.rejects(cli(['ask', '应被锁拒绝', '--meeting', meetingId, '--no-summary']), { code: 'EADDRINUSE' });
      const run = await cli(['run', 'task']);
      assert.equal(run.code, 0, run.output);
      const completedRun = await loadRun(cwd);
      assert.equal(completedRun.state.status, 'approved');
      await assert.rejects(() => access(path.join(cwd, 'value.txt')), { code: 'ENOENT' });
      assert.equal(await git(cwd, ['show', `${completedRun.state.branch}:value.txt`]), '同时运行成功');
      assert.equal((await holding).code, 0);
    } finally {
      if (!settled) { controller.abort(); await holding.catch(() => {}); }
    }
  });
});

test('5a-11 meeting --json 与磁盘一致，meetings 按更新时间倒序', async () => {
  await fixture({ a: [answer('第一次回答'), answer('第二次回答')] }, { config: { participants: [{ tool: 'mock', model: 'a' }] } }, async ({ cli, latest, meetings }) => {
    assert.equal((await cli(['ask', '第一个会审', '--no-summary'])).code, 0);
    const first = await latest();
    assert.equal((await cli(['ask', '第二个会审', '--no-summary'])).code, 0);
    const all = await meetings();
    const second = all.find(meeting => meeting.state.meetingId !== first.state.meetingId);
    assert.ok(second);
    first.state.updatedAt = '2050-01-01T00:00:00.000Z';
    second.state.updatedAt = '2000-01-01T00:00:00.000Z';
    await writeFile(first.file, JSON.stringify(first.state), 'utf8');
    await writeFile(second.file, JSON.stringify(second.state), 'utf8');
    const json = await cli(['meeting', first.state.meetingId, '--json']);
    assert.equal(json.code, 0);
    assert.deepEqual(JSON.parse(json.output), first.state);
    const list = await cli(['meetings']);
    assert.equal(list.code, 0);
    const firstIndex = list.output.indexOf(first.state.meetingId), secondIndex = list.output.indexOf(second.state.meetingId);
    assert.ok(firstIndex >= 0 && secondIndex >= 0);
    assert.ok(firstIndex < secondIndex);
  });
});

test('文件提问保留多行中文，可换总结模型，决议可在 dry-run 预览', async () => {
  await fixture({ a: [answer('保留暂停状态。')], s: [summary('恢复后核对计时。')] },
    { config: { participants: [{ tool: 'mock', model: 'a' }] } }, async ({ cwd, cli, latest, cursors }) => {
      const question = '暂停后如何恢复？\r\n请列出需要验证的文件与行为。\r\n';
      await writeFile(path.join(cwd, 'question.md'), question, 'utf8');
      assert.equal((await cli(['ask', '--file', 'question.md', '--no-summary'])).code, 0);
      const meeting = await latest();
      const [round] = meeting.state.rounds;
      assert.equal(await roundFile(meeting, round.question), question);
      const prompt = await readFile(promptFile(meeting, 1, 'mock'), 'utf8');
      assert.match(prompt, /暂停后如何恢复？\r?\n请列出需要验证的文件与行为。/);
      assert.deepEqual(await cursors(), { a: 1 });
      assert.equal((await cli(['summarize', '--by', 'mock:s'])).code, 0);
      assert.deepEqual((await latest()).state.rounds[0].summary.by, { tool: 'mock', model: 's' });
      assert.deepEqual(await cursors(), { a: 1, s: 1 });
      assert.equal((await cli(['decide', '--adopt', 'mock', '--yes'])).code, 0);
      const reading = await cli(['meeting']);
      assert.match(reading.output, /## D-001 会审建议[\s\S]*Adopted from mock \(round 1\)\n\n保留暂停状态。/);
      await writeFile(path.join(cwd, '.crew', 'tasks', 'design-preview.yaml'), stringify({
        goal: '预览决议',
        roles: { designer: { tool: 'mock' }, builder: { tool: 'mock' }, reviewer: { tool: 'mock', model: 'r' } },
        flow: ['design', { loop: ['build', 'review'] }],
      }), 'utf8');
      const preview = await cli(['run', 'design-preview', '--dry-run']);
      assert.match(preview.output, /First role: designer[\s\S]*DECISIONS\.md[\s\S]*## D-001 会审建议/);
      assert.deepEqual(await cursors(), { a: 1, s: 1 });
    });
});

test('会审拒绝 agy 指定非 Gemini 型号、403 风控拦截不重试，且同真实 CLI 串行执行', async () => {
  const { parseWorker } = await import('../src/meeting-config.js');
  assert.throws(() => parseWorker('agy:claude-sonnet-5-5', '--with'), /gemini-/i);

  // authBlocked must stop without retry (cursor stays at 1, retry skips auth_blocked)
  await fixture({ a: [answer('HTTP 403 PERMISSION_DENIED', { authBlocked: true }), answer('不应消费')] },
    { config: { participants: [{ tool: 'mock', model: 'a' }] } }, async ({ cli, latest, cursors }) => {
      const res = await cli(['ask', '测试风控熔断', '--no-summary']);
      assert.equal(res.code, 2);
      const state = (await latest()).state;
      assert.equal(state.rounds[0].answers.mock.status, 'auth_blocked');
      assert.deepEqual(await cursors(), { a: 1 });
      const retried = await cli(['ask', '--retry']);
      assert.equal(retried.code, 2);
      assert.deepEqual(await cursors(), { a: 1 });
    });

  // Two participants sharing real tool `agy` execute strictly sequentially (zero overlap)
  const fakeBin = path.join(area, 'fake-agy-bin');
  await mkdir(fakeBin, { recursive: true });
  const workerScript = fileURLToPath(new URL('fixtures/worker.cjs', import.meta.url));
  const launcher = process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "${workerScript}" agy %*\r\n`
    : `#!/usr/bin/env node\nprocess.argv.splice(2,0,"agy");await import(${JSON.stringify(new URL('fixtures/worker.cjs', import.meta.url).href)});\n`;
  await writeFile(path.join(fakeBin, 'agy' + (process.platform === 'win32' ? '.cmd' : '')), launcher, { encoding: 'utf8', mode: 0o755 });

  await fixture({}, {}, async ({ cwd, cli, latest }) => {
    const concurrencyLog = path.join(cwd, '.local', 'agy-concurrency.jsonl');
    const prevPath = process.env.PATH;
    const prevBehavior = process.env.CREW_TEST_BEHAVIOR;
    process.env.PATH = `${fakeBin}${path.delimiter}${prevPath}`;
    process.env.CREW_TEST_BEHAVIOR = JSON.stringify({ delayMs: 180, concurrencyLog });
    try {
      const res = await cli(['ask', '同工具串行测试', '--with', 'agy:gemini-a,agy:gemini-b', '--no-summary']);
      assert.equal(res.code, 0, res.output);
      const events = (await readFile(concurrencyLog, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line));
      assert.equal(events.filter(e => e.event === 'start').length, 2);
      assert.equal(events.filter(e => e.event === 'end').length, 2);
      // Order must be start -> end -> start -> end (never two concurrent active agy processes)
      assert.deepEqual(events.map(e => e.event), ['start', 'end', 'start', 'end']);
      const round = (await latest()).state.rounds[0];
      assert.equal(round.answers['agy-gemini-a'].status, 'ok');
      assert.equal(round.answers['agy-gemini-b'].status, 'ok');
    } finally {
      process.env.PATH = prevPath;
      if (prevBehavior === undefined) delete process.env.CREW_TEST_BEHAVIOR;
      else process.env.CREW_TEST_BEHAVIOR = prevBehavior;
    }
  });
});

test('demoteHeadings 降级正文标题且跳过代码块，支持 TITLE 解析、采纳总结与网页 clean adoptedFrom', async () => {
  const { demoteHeadings, previewDecision, decide } = await import('../src/meeting-decisions.js');
  const md = '# H1\n## 方案 A\n```md\n# Code Heading Stay\n## Code Sub\n```\n##### Deep';
  const demoted = demoteHeadings(md, 2);
  assert.equal(demoted, '### H1\n#### 方案 A\n```md\n# Code Heading Stay\n## Code Sub\n```\n###### Deep');

  await fixture(
    {
      a: [{ text: '## 方案 A\n建议使用 SQLite。' }],
      s: [{ text: '### 一致\n选 SQLite。\n### 分歧\n无\n### 推荐\nSQLite。\n### 决议草稿\nTITLE: Adopt SQLite Store\n建议采用 SQLite 存储。' }],
    },
    { config: { participants: [{ tool: 'mock', model: 'a' }] } },
    async ({ cwd, cli, latest }) => {
      assert.equal((await cli(['ask', '存储选型'])).code, 0);
      const meetingId = (await latest()).state.meetingId;

      const summaryPrev = await previewDecision({ cwd, meetingId, adopt: 'summary' });
      assert.equal(summaryPrev.adoptedFrom, 'summary');
      assert.equal(summaryPrev.title, 'Adopt SQLite Store');
      assert.match(summaryPrev.content, /^Adopted from summary \(round 1\)\n\n/);
      assert.doesNotMatch(summaryPrev.rawContent, /^Adopted from /);

      const ansPrev = await previewDecision({ cwd, meetingId, adopt: 'mock' });
      assert.equal(ansPrev.rawContent.trim(), '## 方案 A\n建议使用 SQLite。');

      await decide({
        cwd,
        meetingId,
        text: ansPrev.rawContent,
        title: ansPrev.title,
        adoptedFrom: 'mock',
        round: 1,
        yes: true,
        webMode: true,
        log: () => {},
      });
      const ledger = await readFile(path.join(cwd, 'DECISIONS.md'), 'utf8');
      assert.match(ledger, /- Source: Meeting ask-[\d-]+ · Round 1 · Adopted from mock\n/);
      assert.match(ledger, /\n#### 方案 A\n/);
      assert.doesNotMatch(ledger, /Adopted from mock \(round 1\)/);
    },
  );
});

test('resolveParticipantRoster 支持按具体模型独立分配 ID、同工具多模型、历史保留及过往轮次采纳', async () => {
  const { formatParticipantId, resolveParticipantRoster } = await import('../src/meeting-config.js');
  const { previewDecision } = await import('../src/meeting-decisions.js');

  assert.equal(formatParticipantId('claude', 'claude-opus-5-5'), 'claude-opus-5-5');
  assert.equal(formatParticipantId('mock', 'a'), 'mock-a');

  const initial = [
    { id: 'claude', tool: 'claude', model: 'claude-opus-5-5' },
    { id: 'mock-a', tool: 'mock', model: 'a' },
  ];
  const round1 = [{ n: 1, to: ['claude', 'mock-a'], answers: { claude: { status: 'ok' }, 'mock-a': { status: 'ok' } } }];
  const swapped = resolveParticipantRoster(
    initial,
    [],
    ['claude:claude-sonnet-5-5', 'mock:a', 'mock:c'],
    round1,
  );
  assert.deepEqual(
    swapped.participants.map(p => p.id),
    ['claude-sonnet-5-5', 'mock-a', 'mock-c'],
  );
  assert.deepEqual(swapped.participantHistory.map(p => p.id), ['claude']);
  assert.throws(
    () => resolveParticipantRoster(initial, [], ['mock:a', 'mock:a'], round1),
    err => err.code === 'DUPLICATE_PARTICIPANT',
  );

  await fixture(
    {
      a: [answer('A 第一轮回答')],
      b: [answer('B 第一轮回答'), answer('B 第二轮回答')],
      d: [answer('D 新替换模型的独立回答')],
    },
    { config: { participants: [{ tool: 'mock', model: 'a' }, { tool: 'mock', model: 'b' }] } },
    async ({ cwd, cli, latest }) => {
      assert.equal((await cli(['ask', '第一轮问题', '--no-summary'])).code, 0);
      const meeting = await latest();
      const { loadMeeting, saveMeeting } = await import('../src/meeting-log.js');
      const loaded = await loadMeeting(cwd, meeting.state.meetingId);
      const updatedRoster = resolveParticipantRoster(
        loaded.state.participants,
        loaded.state.participantHistory ?? [],
        ['mock:d', 'mock:b'],
        loaded.state.rounds,
      );
      loaded.state.participants = updatedRoster.participants;
      loaded.state.participantHistory = updatedRoster.participantHistory;
      await saveMeeting(loaded);

      assert.equal((await cli(['ask', '第二轮追问', '--meeting', meeting.state.meetingId, '--no-summary'])).code, 0);
      const after = await latest();
      assert.deepEqual(after.state.rounds[1].to, ['mock-d', 'mock-b']);
      assert.equal(after.state.rounds[1].answers['mock-d'].status, 'ok');
      assert.equal(await roundFile(after, after.state.rounds[1].answers['mock-d'].output), 'D 新替换模型的独立回答');

      // Round 1 historical participant remains adoptable
      const oldPrev = await previewDecision({ cwd, meetingId: meeting.state.meetingId, adopt: 'mock-a', round: 1 });
      assert.equal(oldPrev.adoptedFrom, 'mock-a');
      assert.match(oldPrev.rawContent, /A 第一轮回答/);
    },
  );
});
