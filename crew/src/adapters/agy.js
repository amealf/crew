import { performance } from 'node:perf_hooks';
import spawn from 'cross-spawn';
import {
  authBlockedPattern,
  authRequiredPattern,
  killTree,
  outcome,
  prepareStep,
  probeCommand,
  quotaPattern,
  saveResult,
} from './process.js';

const AUTH_LINK_MARKER = 'Open the following link to authenticate';

export function isValidAgyModel(model) {
  if (model === undefined || model === null) return true;
  const trimmed = String(model).trim();
  if (!trimmed) return true;
  return /^gemini-/i.test(trimmed);
}

export function detectAuthMode(env = process.env) {
  if (env?.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim()) {
    return 'gemini-api-key';
  }
  if (
    (env?.GOOGLE_GENAI_USE_VERTEXAI && String(env.GOOGLE_GENAI_USE_VERTEXAI).trim())
    || (env?.GOOGLE_CLOUD_PROJECT && String(env.GOOGLE_CLOUD_PROJECT).trim()
      && env?.GOOGLE_CLOUD_LOCATION && String(env.GOOGLE_CLOUD_LOCATION).trim())
  ) {
    return 'oauth-business';
  }
  return 'oauth-personal';
}

export function invocation() {
  // Always use the official sandboxed ACP server and inherit the user's logged-in agy profile.
  return ['acp', '--sandbox'];
}

export function decideAcpPermission(params, mode = 'read', options = {}) {
  const allowWeb = options.webSearch !== false;
  const toolCallId = String(params?.toolCall?.toolCallId ?? '');
  const kind = String(params?.toolCall?.kind ?? '').toLowerCase();
  const title = String(params?.toolCall?.title ?? '').toLowerCase();
  const permOptions = Array.isArray(params?.options) ? params.options : [];

  const selectKind = preferredKinds => {
    for (const preferred of preferredKinds) {
      const match = permOptions.find(opt => opt && opt.kind === preferred && typeof opt.optionId === 'string');
      if (match) return { outcome: { outcome: 'selected', optionId: match.optionId } };
    }
    return { outcome: { outcome: 'cancelled' } };
  };

  // Non-interactive workers cannot pause for interactive user prompts.
  if (toolCallId.startsWith('interaction_')) {
    return { outcome: { outcome: 'cancelled' } };
  }

  const writeOrExecHint = /write|edit|delete|remove|shell|command|execute|terminal|bash|powershell|mcp/i
    .test(`${kind} ${title}`);
  const webHint = /web|fetch|download|http|search_web|read_url|google_search/i.test(`${kind} ${title}`);
  const explicitWebRead = /\b(search_web|web_search|web_fetch|read_url_content|fetch_url|google_search)\b/i
    .test(title);

  if (mode === 'read') {
    const readOnlyKind = kind === 'read' || kind === 'search' || (allowWeb && (kind === 'fetch' || explicitWebRead));
    if (readOnlyKind && !writeOrExecHint && (allowWeb || !webHint)) {
      return selectKind(['allow_once', 'allow_always']);
    }
    return selectKind(['reject_once', 'reject_always']);
  }

  if (!allowWeb && (kind === 'fetch' || explicitWebRead || (kind === 'search' && /web|http|url/i.test(title)))) {
    return selectKind(['reject_once', 'reject_always']);
  }

  return selectKind(['allow_once', 'allow_always']);
}

function extractAgentText(update) {
  if (!update || typeof update !== 'object') return '';
  if (update.sessionUpdate === 'agent_message_chunk') {
    const content = update.content;
    if (content && content.type === 'text' && typeof content.text === 'string') {
      return content.text;
    }
    if (typeof content === 'string') return content;
    return '';
  }
  if (update.sessionUpdate === 'agent_message') {
    const content = update.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .filter(item => item && item.type === 'text' && typeof item.text === 'string')
        .map(item => item.text)
        .join('');
    }
    if (content && typeof content.text === 'string') return content.text;
  }
  return '';
}

function waitMs(ms) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export async function run(options) {
  const settings = { timeoutMs: 3_600_000, env: process.env, ...options };
  const directory = await prepareStep(settings);
  const authMethod = detectAuthMode(settings.env);

  if (settings.model && !isValidAgyModel(settings.model)) {
    const raw = {
      stdout: '',
      stderr: '',
      exitCode: 1,
      timedOut: false,
      interrupted: false,
      durationMs: 0,
      error: null,
    };
    const result = outcome(
      raw,
      '',
      'agy supports only official Gemini models. Choose a model whose name starts with gemini-.',
    );
    return saveResult(directory, result, raw, {
      tool: 'agy',
      transport: 'acp',
      authMethod,
      model: settings.model ?? null,
      mode: settings.mode,
    });
  }

  if (settings.signal?.aborted) {
    const raw = {
      stdout: '',
      stderr: '',
      exitCode: null,
      timedOut: false,
      interrupted: true,
      durationMs: 0,
      error: null,
    };
    return saveResult(directory, outcome(raw, ''), raw, {
      tool: 'agy',
      transport: 'acp',
      authMethod,
      model: settings.model ?? null,
      mode: settings.mode,
    });
  }

  const start = performance.now();
  const child = spawn('agy', invocation(settings), {
    cwd: settings.cwd,
    env: settings.env,
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rpcLogs = [];
  const invalidJsonLines = [];
  const textChunks = [];
  let stderr = '';
  let stdoutBuffer = '';
  let stderrBuffer = '';
  let nextId = 1;
  let sessionId = null;
  let timedOut = false;
  let interrupted = false;
  let authLinkDetected = false;
  let spawnError = null;
  let rpcSucceeded = false;
  let rpcError = null;
  let closingRequested = false;
  let terminating = false;
  let terminationPromise = Promise.resolve();
  let closeCode = null;
  let processClosed = false;

  const pending = new Map();
  let resolveClosed;
  const closedPromise = new Promise(resolve => {
    resolveClosed = resolve;
  });

  const terminateTree = () => {
    if (terminating || processClosed) return terminationPromise;
    terminating = true;
    terminationPromise = killTree(child).catch(() => null);
    return terminationPromise;
  };

  const rejectAllPending = err => {
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
  };

  const sendMessage = payload => {
    if (closingRequested || child.stdin.destroyed || !child.stdin.writable) return false;
    const line = JSON.stringify(payload);
    rpcLogs.push(`[C->S] ${line}`);
    try {
      child.stdin.write(`${line}\n`, 'utf8');
      return true;
    } catch {
      return false;
    }
  };

  const sendRequest = (method, params) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { method, resolve, reject });
      const sent = sendMessage({
        jsonrpc: '2.0',
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      });
      if (!sent) {
        pending.delete(id);
        reject(new Error(`Could not send the ${method} request to agy ACP.`));
      }
    });
  };

  const handleStdoutLine = rawLine => {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim()) return;
    rpcLogs.push(`[S->C] ${line}`);
    if (line.includes(AUTH_LINK_MARKER)) {
      authLinkDetected = true;
      rejectAllPending(new Error('Sign in through your browser to authenticate agy ACP.'));
      terminateTree();
      return;
    }
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      invalidJsonLines.push(line);
      return;
    }

    if (msg && Object.hasOwn(msg, 'id') && !msg.method) {
      const inflight = pending.get(msg.id);
      if (!inflight) return;
      pending.delete(msg.id);
      if (msg.error) {
        const err = new Error(typeof msg.error.message === 'string' ? msg.error.message : 'ACP JSON-RPC error');
        err.code = msg.error.code;
        err.data = msg.error.data;
        inflight.reject(err);
      } else {
        inflight.resolve(msg.result);
      }
      return;
    }

    if (msg && msg.method === 'session/update') {
      const update = msg.params?.update;
      const piece = extractAgentText(update);
      if (piece) textChunks.push(piece);
      return;
    }

    if (msg && Object.hasOwn(msg, 'id') && msg.method === 'session/request_permission') {
      const decision = decideAcpPermission(msg.params, settings.mode, { webSearch: settings.webSearch !== false });
      sendMessage({ jsonrpc: '2.0', id: msg.id, result: decision });
      return;
    }

    if (msg && Object.hasOwn(msg, 'id') && msg.method) {
      sendMessage({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Unsupported client method: ${msg.method}` },
      });
    }
  };

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');

  child.stdout.on('data', chunk => {
    stdoutBuffer += chunk;
    let idx;
    while ((idx = stdoutBuffer.indexOf('\n')) !== -1) {
      const line = stdoutBuffer.slice(0, idx);
      stdoutBuffer = stdoutBuffer.slice(idx + 1);
      handleStdoutLine(line);
    }
  });

  child.stderr.on('data', chunk => {
    stderr += chunk;
    stderrBuffer += chunk;
    if (stderr.includes(AUTH_LINK_MARKER)) {
      authLinkDetected = true;
      rejectAllPending(new Error('Sign in through your browser to authenticate agy ACP.'));
      terminateTree();
    }
  });

  child.once('error', error => {
    spawnError = error.code === 'ENOENT'
      ? 'Could not find agy. Install it and add it to PATH.'
      : error.message;
    rejectAllPending(new Error(spawnError));
  });

  child.stdin.on('error', error => {
    if (error.code !== 'EPIPE' && error.code !== 'EOF' && error.code !== 'ERR_STREAM_DESTROYED') {
      spawnError ||= error.message;
    }
  });

  child.once('close', code => {
    processClosed = true;
    closeCode = code;
    if (stdoutBuffer.trim()) {
      handleStdoutLine(stdoutBuffer);
      stdoutBuffer = '';
    }
    if (pending.size > 0) {
      rejectAllPending(new Error(spawnError || `agy ACP exited early (code=${code ?? 'null'}).`));
    }
    resolveClosed(code);
  });

  const cancelRun = isTimeout => {
    if (closingRequested) return;
    closingRequested = true;
    if (isTimeout) timedOut = true;
    else interrupted = true;
    if (sessionId) {
      try {
        const line = JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
        rpcLogs.push(`[C->S] ${line}`);
        if (!child.stdin.destroyed && child.stdin.writable) {
          child.stdin.write(`${line}\n`, 'utf8');
        }
      } catch { /* ignore write failure on shutdown */ }
    }
    rejectAllPending(new Error(isTimeout ? 'ACP timed out' : 'ACP interrupted'));
    setTimeout(() => {
      terminateTree();
    }, 250).unref?.();
  };

  const onAbort = () => cancelRun(false);
  settings.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => cancelRun(true), settings.timeoutMs);
  timer.unref?.();

  let promptRes = null;
  try {
    await sendRequest('initialize', {
      protocolVersion: 2,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: 'crew', title: 'crew Workspace', version: '1.0.0' },
    });

    try {
      await sendRequest('authenticate', { methodId: authMethod });
    } catch (error) {
      if (error.code !== -32601) throw error;
    }

    const sessionRes = await sendRequest('session/new', {
      cwd: settings.cwd,
      mcpServers: [],
    });
    if (!sessionRes || typeof sessionRes.sessionId !== 'string' || !sessionRes.sessionId.trim()) {
      throw new Error('The agy ACP session/new response did not contain a valid sessionId.');
    }
    sessionId = sessionRes.sessionId;

    if (settings.model && String(settings.model).trim()) {
      const targetModel = String(settings.model).trim();
      const configOptions = Array.isArray(sessionRes.configOptions) ? sessionRes.configOptions : [];
      const modelOption = configOptions.find(opt => (opt?.configId ?? opt?.id) === 'model');
      if (modelOption) {
        await sendRequest('session/set_config_option', {
          sessionId,
          configId: modelOption.configId ?? modelOption.id,
          value: targetModel,
        });
      } else {
        await sendRequest('session/set_model', {
          sessionId,
          modelId: targetModel,
        });
      }
    }

    promptRes = await sendRequest('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: settings.prompt }],
    });
    rpcSucceeded = true;
  } catch (error) {
    if (!timedOut && !interrupted && !authLinkDetected && !spawnError) {
      rpcError = error;
    }
  } finally {
    clearTimeout(timer);
    settings.signal?.removeEventListener('abort', onAbort);
    closingRequested = true;
    if (!child.stdin.destroyed) {
      try { child.stdin.end(); } catch { /* ignore */ }
    }
    if (!processClosed) {
      await Promise.race([closedPromise, waitMs(400)]);
      if (!processClosed) {
        await terminateTree();
        await Promise.race([closedPromise, waitMs(2000)]);
      }
    }
  }

  const treeKill = await terminationPromise;
  const durationMs = Math.round(performance.now() - start);
  const text = textChunks.join('')
    || (typeof promptRes?.text === 'string' ? promptRes.text : '')
    || (typeof promptRes?.output === 'string' ? promptRes.output : '');

  let extraQuota = false;
  let extraAuthBlocked = false;
  let extraAuthRequired = authLinkDetected;
  let toolError = false;
  let parseError = null;

  if (rpcError) {
    const detail = `${rpcError.message ?? ''}\n${rpcError.data ? JSON.stringify(rpcError.data) : ''}`;
    if (quotaPattern.test(detail)) extraQuota = true;
    if (authBlockedPattern.test(detail)) extraAuthBlocked = true;
    if (authRequiredPattern.test(detail)) extraAuthRequired = true;
    const isJsonRpcMethodFailure = rpcError.code !== undefined || !invalidJsonLines.length;
    if (isJsonRpcMethodFailure) {
      toolError = true;
      if (rpcError.message && !stderr.includes(rpcError.message)) {
        stderr += `${stderr && !stderr.endsWith('\n') ? '\n' : ''}[acp-error] ${rpcError.message}\n`;
      }
    }
  }

  if (!rpcSucceeded && !spawnError && !timedOut && !interrupted && !authLinkDetected && invalidJsonLines.length > 0) {
    parseError = `Could not parse the agy ACP response. ${invalidJsonLines[0].slice(0, 120)}`;
  }

  // On Windows, PyInstaller binaries often stay alive after session/prompt finishes
  // until taskkill terminates them with code 1; treat verified RPC completion as exit 0.
  const effectiveExitCode = rpcSucceeded && !timedOut && !interrupted && !authLinkDetected && !rpcError && !spawnError
    ? 0
    : closeCode;

  const raw = {
    stdout: rpcLogs.join('\n'),
    stderr,
    exitCode: effectiveExitCode,
    timedOut,
    interrupted,
    durationMs,
    error: spawnError,
    pid: child.pid,
    treeKill,
  };

  const result = outcome(
    raw,
    text,
    parseError,
    extraQuota,
    toolError,
    extraAuthBlocked,
    extraAuthRequired,
  );

  return saveResult(directory, result, raw, {
    tool: 'agy',
    transport: 'acp',
    authMethod,
    model: settings.model ?? null,
    mode: settings.mode,
    webSearch: settings.webSearch !== false,
    ...(sessionId ? { sessionId } : {}),
    ...(closeCode !== null && closeCode !== undefined ? { processExitCode: closeCode } : {}),
  });
}

export const probe = () => probeCommand('agy');
