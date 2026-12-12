import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { execute } from '../src/adapters/process.js';
import { removeWorktree } from '../src/gitops.js';
import { createMeeting, meetingLock, roundProgress, saveMeeting } from '../src/meeting-log.js';
import { acquireIpcLock, atomicJson } from '../src/runlog.js';
import { startUiServer } from '../src/ui/server.js';

const folder = async () => realpath(await mkdtemp(path.join(os.tmpdir(), 'crew-review-')));
const environment = async () => ({ tools: [{ tool: 'codex', installed: true }], defaultModels: {} });

async function fixture(t, cwd, overrides = {}) {
  const ui = await startUiServer({
    cwd, allowEmptyProject: true, port: 0, stateDir: await folder(),
    runtimeOverrides: {
      collectEnvironment: environment, detectCliDefaultModels: async () => ({}),
      notifyFn: async () => ({ ok: true }), retryDelayMs: 0, ...overrides,
    },
  });
  t.after(() => ui.close());
  assert.equal(ui.getCwd(), cwd);
  const api = async (route, body, status = 200, method = body ? 'POST' : 'GET') => {
    const response = await fetch(`${ui.cleanUrl}api/${route}`, {
      headers: { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' },
      method, body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    assert.equal(response.status, status, data.error);
    return data;
  };
  return { ui, api };
}

test('saving a roster keeps omitted project settings and rejects invalid updates before writing', async t => {
  const cwd = await folder();
  const { api } = await fixture(t, cwd);
  await mkdir(path.join(cwd, '.crew'));
  const yaml = path.join(cwd, '.crew', 'meeting.yaml');
  await writeFile(yaml, '# Custom\nweb_search: false\nsummarizer: { tool: mock, model: fixed }\ntimeout_minutes: 31\n');
  for (const route of ['config/meeting', 'config/defaults']) {
    const saved = await api(route, { participants: ['mock:one'] });
    const config = saved.config ?? saved.meetingConfig;
    assert.equal(config.webSearch, false);
    assert.equal(config.summarizer.model, 'fixed');
    assert.equal(config.timeoutMinutes, 31);
    const before = await readFile(yaml, 'utf8');
    assert.match(before, /# Custom/);
    await api(route, { participants: ['mock:a', 'mock:mock-a'] }, 400);
    await api('config/defaults', { participants: ['mock:two'], relayRoles: {} }, 400);
    assert.equal(await readFile(yaml, 'utf8'), before);
  }
  const { meetingConfig } = await api('config/defaults', { summarizer: 'mock:another' });
  assert.equal(meetingConfig.summarizer.model, 'another');
  assert.equal(meetingConfig.participants[0].model, 'one');
  assert.equal(meetingConfig.timeoutMinutes, 31);
});

test('read views recognize lost workers without writing to the project or interrupting a CLI owner', async t => {
  const cwd = await folder();
  const { api } = await fixture(t, cwd);
  const meeting = await createMeeting(cwd, 'Question', { participants: [], summarizer: { tool: 'mock' } });
  const id = meeting.state.meetingId;
  const round = { n: 1, to: ['one', 'two'], answers: { one: { status: 'ok' }, two: { status: 'timeout' } }, noSummary: true, status: 'running' };
  meeting.state.rounds.push(round);
  await saveMeeting(meeting);
  assert.equal((await api('meta')).hasCrewDir, true);
  assert.equal((await api('runs/missing', null, 404)).code, 'RUN_NOT_FOUND');
  const run = path.join(cwd, '.crew', 'runs', 'stale');
  await mkdir(run, { recursive: true });
  await atomicJson(path.join(run, 'state.json'), { runId: 'stale', status: 'running', rounds: [] });
  const releaseMeeting = await meetingLock(cwd, id);
  const releaseRun = await acquireIpcLock(cwd, '', 'busy');
  try {
    assert.equal((await api('meetings')).meetings[0].status, 'running');
    assert.equal((await api('runs')).runs[0].status, 'running');
  } finally {
    await releaseMeeting();
    await releaseRun();
  }
  assert.equal((await api(`meetings/${id}`)).meeting.rounds[0].status, 'interrupted');
  assert.equal((await api('runs/stale')).state.stopReason, 'interrupted');
  for (const file of [path.join(meeting.dir, 'meeting.json'), path.join(run, 'state.json')]) {
    assert.match(await readFile(file, 'utf8'), /"status": "running"/);
  }
  round.status = 'done';
  await saveMeeting(meeting);
  const snapshot = await api(`agent/snapshot?meetingId=${id}`);
  assert.equal(snapshot.status, 'partial');
  assert.match(snapshot.statusDetail, /1 of 2 answered/);
  assert.equal((await api('meetings')).meetings[0].partial, true);
  round.answers.two.status = 'ok';
  assert.equal(roundProgress(round).partial, false);
  assert.equal(roundProgress({ ...round, noSummary: false, summary: { status: 'failed' } }).partial, true);
});

test('environment and defaults share one probe and reject old project responses', async t => {
  const cwd = await folder();
  const next = await folder();
  let probes = 0, release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { started = resolve; });
  const { api } = await fixture(t, cwd, {
    collectEnvironment: async () => {
      probes += 1;
      if (probes === 3) { started(); await gate; }
      return environment();
    },
  });
  await Promise.all([api('env'), api('config/defaults')]);
  assert.equal(probes, 1);
  await api('config/defaults?refresh=1');
  assert.equal(probes, 2);
  const pending = api('env?refresh=1', null, 409);
  await ready;
  try {
    await api('project/select', { path: next, allowNonGit: true });
    assert.equal((await api('env')).cwd, next);
  } finally { release(); }
  assert.equal((await pending).code, 'PROJECT_CHANGED');
  assert.equal((await api('env')).cwd, next);
  assert.equal(probes, 4);
});

test('a draft relay keeps the preset and interrupted work, even when its history is moved', async t => {
  const cwd = await folder();
  const git = async args => {
    const result = await execute('git', args, { cwd, timeoutMs: 15000 });
    assert.equal(result.exitCode, 0, result.stderr);
  };
  await git(['init', '-b', 'main']);
  await git(['-c', 'user.name=Crew Test', '-c', 'user.email=crew@example.invalid', 'commit', '--allow-empty', '-m', 'fixture']);
  await mkdir(path.join(cwd, '.crew', 'tasks'), { recursive: true });
  const preset = path.join(cwd, '.crew', 'tasks', 'demo.yaml');
  await writeFile(preset, '# user preset');
  const script = path.join(cwd, 'mock.json');
  await writeFile(script, JSON.stringify({ builder: [{ quotaHit: true, files: { 'draft.txt': 'keep' } }] }));
  const trash = await folder();
  for (const [key, value] of Object.entries({ CREW_MOCK_SCRIPT: script, CREW_TRASH_DIR: trash })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const { ui, api } = await fixture(t, cwd);
  const sheetDraft = { name: 'demo', goal: 'Draft run', includeDesign: false, builder: 'mock:builder', reviewer: 'mock:reviewer' };
  const { runId } = await api('runs', { sheetDraft }, 202);
  await ui.jobs.getActiveByTarget(runId)?.promise;
  const detail = await api(`runs/${runId}`);
  assert.equal(detail.state.status, 'stopped');
  assert.equal(detail.taskSheet.goal, sheetDraft.goal);
  assert.equal(await readFile(preset, 'utf8'), '# user preset');
  const rel = detail.state.worktreePath;
  await assert.rejects(removeWorktree(cwd, rel, { runId }), { code: 'DIRTY_WORKTREE' });
  await api(`runs/${runId}`, null, 200, 'DELETE');
  assert.equal(await readFile(path.join(cwd, rel, 'draft.txt'), 'utf8'), 'keep');
  const unregistered = '.crew/worktrees/orphan';
  await mkdir(path.join(cwd, unregistered));
  await assert.rejects(removeWorktree(cwd, unregistered), { code: 'WORKTREE_MISMATCH' });
});
