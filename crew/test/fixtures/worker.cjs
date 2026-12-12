const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const tool = process.argv[2];
const args = process.argv.slice(3);
if (args.includes('--version')) {
  console.log(`${tool} test/1`);
  process.exit(0);
}
const behavior = JSON.parse(process.env.CREW_TEST_BEHAVIOR || '{}');

function writeConcurrencyEvent(event, extra = {}) {
  if (!behavior.concurrencyLog) return;
  const line = JSON.stringify({ pid: process.pid, args, event, at: Date.now(), ...extra });
  fs.appendFileSync(behavior.concurrencyLog, `${line}\n`, 'utf8');
}

if (tool === 'agy' && args[0] === 'acp') {
  writeConcurrencyEvent('start');
  const record = {
    args,
    input: '',
    authMethod: null,
    model: null,
    methods: [],
    permissions: [],
    canceled: false,
  };
  const flushRecord = () => {
    try {
      fs.writeFileSync(path.join(process.cwd(), 'agy-input.json'), JSON.stringify(record), 'utf8');
    } catch { /* ignore */ }
  };

  if (behavior.stderr) process.stderr.write(behavior.stderr);
  if (behavior.authLink) {
    console.log('Open the following link to authenticate the ACP server: https://example.invalid/auth');
    flushRecord();
    // Stay open briefly so the client observes authLink and terminates cleanly.
    const stay = setTimeout(() => process.exit(0), 2000);
    stay.unref?.();
    return;
  }
  if (behavior.invalid) {
    console.log('invalid json');
    flushRecord();
    process.exit(behavior.exitCode ?? 0);
  }
  if (behavior.exitCode && behavior.exitCode !== 0 && !behavior.failAtPrompt) {
    flushRecord();
    process.exit(behavior.exitCode);
  }

  let promptReqId = null;
  let pendingPermId = null;
  let finishingPrompt = false;

  const completePrompt = () => {
    if (finishingPrompt || promptReqId === null) return;
    finishingPrompt = true;
    const reqId = promptReqId;
    promptReqId = null;

    const emitAndFinish = () => {
      if (behavior.exitCode && behavior.exitCode !== 0) {
        flushRecord();
        process.exit(behavior.exitCode);
      }
      if (behavior.toolError) {
        console.log(JSON.stringify({
          jsonrpc: '2.0',
          id: reqId,
          error: {
            code: behavior.errorCode ?? -32000,
            message: behavior.text ?? 'agy ACP error',
          },
        }));
      } else {
        if (!behavior.empty) {
          const text = behavior.text ?? 'CREW_OK UTF-8 ✓';
          console.log(JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'sess-mock-1',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text },
              },
            },
          }));
        }
        console.log(JSON.stringify({
          jsonrpc: '2.0',
          id: reqId,
          result: { stopReason: 'end_turn' },
        }));
      }
      writeConcurrencyEvent('end', { model: record.model });
      flushRecord();
      if (!behavior.stayAlive) {
        setTimeout(() => process.exit(0), 10);
      }
    };

    const delayMs = Number(behavior.delayMs || 0);
    if (delayMs > 0) {
      setTimeout(emitAndFinish, delayMs);
    } else {
      emitAndFinish();
    }
  };

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', line => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }

    if (msg.method) {
      record.methods.push(msg.method);
    }

    if (msg.method === 'initialize') {
      console.log(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { protocolVersion: 2, authMethods: [{ id: 'oauth-personal' }] },
      }));
      return;
    }

    if (msg.method === 'authenticate') {
      record.authMethod = msg.params?.methodId ?? null;
      flushRecord();
      if (behavior.authRpcError) {
        console.log(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32001, message: behavior.authRpcError },
        }));
        return;
      }
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { authenticated: true } }));
      return;
    }

    if (msg.method === 'session/new') {
      console.log(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessionId: 'sess-mock-1',
          configOptions: behavior.useSetModel
            ? []
            : [{ configId: 'model', name: 'Model', currentValue: 'gemini-default' }],
        },
      }));
      return;
    }

    if (msg.method === 'session/set_config_option') {
      record.model = msg.params?.value ?? null;
      flushRecord();
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }));
      return;
    }

    if (msg.method === 'session/set_model') {
      record.model = msg.params?.modelId ?? null;
      flushRecord();
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }));
      return;
    }

    if (msg.method === 'session/prompt') {
      const blocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : [];
      record.input = blocks.filter(b => b.type === 'text').map(b => b.text).join('');
      flushRecord();
      promptReqId = msg.id;

      if (behavior.hang) {
        return;
      }

      const perms = Array.isArray(behavior.requestPermissions)
        ? behavior.requestPermissions
        : behavior.requestPermission
          ? [behavior.requestPermission]
          : [];
      if (perms.length > 0) {
        behavior._permQueue = [...perms];
        const nextPerm = behavior._permQueue.shift();
        pendingPermId = `perm-${record.permissions.length + 1}`;
        console.log(JSON.stringify({
          jsonrpc: '2.0',
          id: pendingPermId,
          method: 'session/request_permission',
          params: {
            sessionId: 'sess-mock-1',
            toolCall: {
              toolCallId: nextPerm.toolCallId ?? 'call-1',
              kind: nextPerm.kind ?? 'edit',
              title: nextPerm.title ?? 'write_file',
            },
            options: [
              { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'deny', name: 'Reject once', kind: 'reject_once' },
            ],
          },
        }));
        return;
      }
      completePrompt();
      return;
    }

    if (msg.method === 'session/cancel') {
      record.canceled = true;
      flushRecord();
      return;
    }

    if (msg.id && msg.id === pendingPermId && !msg.method) {
      record.permissions.push(msg.result);
      pendingPermId = null;
      flushRecord();
      if (Array.isArray(behavior._permQueue) && behavior._permQueue.length > 0) {
        const nextPerm = behavior._permQueue.shift();
        pendingPermId = `perm-${record.permissions.length + 1}`;
        console.log(JSON.stringify({
          jsonrpc: '2.0',
          id: pendingPermId,
          method: 'session/request_permission',
          params: {
            sessionId: 'sess-mock-1',
            toolCall: {
              toolCallId: nextPerm.toolCallId ?? 'call-next',
              kind: nextPerm.kind ?? 'read',
              title: nextPerm.title ?? 'read_file',
            },
            options: [
              { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'deny', name: 'Reject once', kind: 'reject_once' },
            ],
          },
        }));
      } else {
        completePrompt();
      }
    }
  });

  rl.on('close', () => {
    flushRecord();
    if (!behavior.stayAlive && !behavior.hang && !behavior.authLink && !finishingPrompt) {
      process.exit(behavior.exitCode ?? 0);
    }
  });
} else {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', () => {
    fs.writeFileSync(path.join(process.cwd(), `${tool}-input.json`), JSON.stringify({
      input,
      args,
      registeredCore: process.env.CODEX_WINDOWS_REGISTERED_CORE ?? null,
      sandboxPackage: process.env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY ?? null,
    }), 'utf8');
    if (behavior.stderr) process.stderr.write(behavior.stderr);
    if (behavior.empty) { process.exitCode = behavior.exitCode || 0; return; }
    if (behavior.invalid) { console.log('invalid json'); return; }
    const text = behavior.text ?? 'CREW_OK UTF-8 ✓';
    if (tool === 'claude') console.log(JSON.stringify({ result: text, is_error: behavior.toolError ?? false }));
    if (tool === 'grok') {
      if (behavior.prefixLine) console.log(behavior.prefixLine);
      if (behavior.toolError) {
        console.log(JSON.stringify({ type: 'error', message: text }));
      } else {
        console.log(JSON.stringify({ text, sessionId: 'grok-sess-1', stopReason: 'end_turn', modelUsage: { 'grok-4.6': { input_tokens: 10, output_tokens: 5 } } }));
      }
    }
    if (tool === 'codex') {
      console.log('process log: this is not the final answer');
      fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], text, 'utf8');
    }
    if (tool === 'agy') {
      console.log(JSON.stringify({ event: 'step_update', step_update: { text_delta: 'thinking' } }));
      console.log(JSON.stringify({ event: 'result', result: {
        status: behavior.toolError ? 'ERROR' : 'SUCCESS',
        response: text,
        error: behavior.toolError ? text : undefined,
      } }));
    }
    process.exitCode = behavior.exitCode ?? 0;
  });
}
