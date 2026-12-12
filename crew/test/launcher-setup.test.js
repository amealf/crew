import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { copyFile, mkdir, mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createStateStore } from '../src/ui/state-store.js';
import { createSseHub } from '../src/ui/sse.js';

test('a new task tab catches a controller meeting started during page load', t => {
  const hub = createSseHub();
  t.after(() => hub.closeAll());
  const openedAt = Date.now() - 10;
  hub.broadcast('meeting.updated', { reason: 'created', fromController: true, meetingId: 'sample' });
  hub.broadcast('meeting.updated', { reason: 'progress', meetingId: 'sample' });
  function connect(query) {
    const frames = [];
    const req = Object.assign(new EventEmitter(), { url: '/api/events' + query });
    const res = Object.assign(new EventEmitter(), {
      writeHead() {}, write: value => frames.push(value), end() {},
    });
    hub.addClient(req, res);
    return frames.join('');
  }
  assert.match(connect('?handoffSince=' + openedAt), /"meetingId":"sample"/);
  assert.doesNotMatch(connect(''), /meeting.updated/);
  assert.doesNotMatch(connect('?handoffSince=' + (Date.now() + 10)), /meeting.updated/);
});

test('agent setup uses the verified local port and exposes only the selected route and installed tool names', async t => {
  // An isolated launcher without a crew binary cannot fall back to starting a real workbench.
  const root = await mkdtemp(path.join(tmpdir(), 'crew launcher-'));
  for (const file of ['package.json', 'launcher/launch-ui.mjs', 'src/ui/state-store.js']) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(new URL(`../${file}`, import.meta.url), target);
  }
  const stateDir = path.join(root, 'state');
  const requests = [];
  let tools = [
    { tool: 'codex', installed: true, connection: { private: 'example-private-data' } },
    { tool: 'claude', installed: false },
    { tool: 'example-private-data', installed: true },
  ];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/api/health') return res.end(JSON.stringify({ ok: true, app: 'crew-ui', pid: process.pid }));
    if (req.headers.authorization !== 'Bearer example-secret' || !tools) {
      res.writeHead(401);
      return res.end('example-private-data');
    }
    res.end(JSON.stringify({ tools, cwd: 'example-private-data' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}/`;
  await createStateStore(stateDir).writeInstance({ pid: process.pid, port, url: origin + '?token=example-secret' });
  const launch = (...args) => promisify(execFile)(process.execPath, ['launcher/launch-ui.mjs', ...args], {
    cwd: root, windowsHide: true, env: { ...process.env, CREW_UI_STATE_DIR: stateDir, CREW_LAUNCHER_NO_OPEN: '1' },
  });
  const expected = { pid: process.pid, port, reused: true, signIn: 'unverified' };
  const ready = await launch('--new-task');
  assert.deepEqual(JSON.parse(ready.stdout), { ...expected, installed: ['codex'], url: origin + '?new=meeting' });
  assert.equal(ready.stderr, '');
  assert.deepEqual(requests, ['/api/health', '/api/env?refresh=1']);
  tools = [];
  const setup = await launch('--new-task', '--no-open');
  assert.deepEqual(JSON.parse(setup.stdout), { ...expected, installed: [], url: origin + '?setup=agents' });
  tools = null;
  await assert.rejects(launch('--new-task'), err => {
    assert.match(err.stderr, /could not check installed tools/);
    assert.doesNotMatch(err.stderr + err.stdout, /example-secret|example-private-data/);
    return true;
  });
  assert.deepEqual(JSON.parse((await launch('--no-open')).stdout), { reused: true, pid: process.pid, port, url: origin });
  assert.equal((await launch('--service')).stdout, '');
});
