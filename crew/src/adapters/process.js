import spawn from 'cross-spawn';
import { performance } from 'node:perf_hooks';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { projectPath } from '../paths.js';

// Codex may print telemetry event names such as codex_usage_limit_banner_shown
// in diagnostics. Match actual messages/error codes, not those event names.
export const quotaPattern = /\brate[\s-]+limit(?:ed|ing)?\b|\bquota\b|\busage[\s-]+limit\b|\b(?:rate_limit_exceeded|insufficient_quota|quota_exceeded|usage_limit_reached)\b/i;

// Match real HTTP 403 / Google Cloud / OAuth policy-block signals so callers can
// trip a zero-retry circuit breaker without false-triggering on arbitrary numbers.
export const authBlockedPattern = /\b(?:HTTP\s*403|403\s+Forbidden|PERMISSION_DENIED|VALIDATION_REQUIRED|ACCOUNT_SUSPENDED|TERMS_OF_SERVICE|TOS_VIOLATION)\b|(?:status(?:\s*code)?|error)\s*[:=]\s*403\b|violat(?:ed|ing)\s+(?:the\s+)?terms\s+of\s+service|service\s+(?:has\s+been\s+)?disabled|access\s+(?:to\s+this\s+service\s+)?(?:has\s+been\s+)?(?:restricted|suspended|revoked)/i;

export const authRequiredPattern = /not logged in|authentication required|please (?:run|use) \/login|agy acp --login|Open the following link to authenticate/i;

export const proxyEnvVarNames = [
  'GOOGLE_GEMINI_BASE_URL',
  'GEMINI_API_BASE_URL',
  'ANTHROPIC_BASE_URL',
  'OPENAI_BASE_URL',
];

export function detectProxyEnvWarnings(env = process.env) {
  if (!env || typeof env !== 'object') return [];
  return proxyEnvVarNames.filter(name => typeof env[name] === 'string' && env[name].trim().length > 0);
}

export async function killTree(child) {
  if (!child.pid) return null;
  if (process.platform === 'win32') {
    return new Promise(resolve => {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '', errorText = '';
      killer.stdout.setEncoding('utf8');
      killer.stderr.setEncoding('utf8');
      killer.stdout.on('data', chunk => { output += chunk; });
      killer.stderr.on('data', chunk => { errorText += chunk; });
      killer.once('error', error => { errorText = error.message; child.kill(); });
      killer.once('close', code => {
        const pids = [...new Set([child.pid, ...output.split(/\r?\n/).map(line => Number(line.match(/\bPID\s+(\d+)/i)?.[1])).filter(Boolean)])];
        const remainingPids = pids.filter(pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; } });
        resolve({ exitCode: code, pids, remainingPids, error: errorText || null });
      });
    });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); }
    catch (error) { if (error.code !== 'ESRCH') child.kill('SIGKILL'); }
    return { exitCode: 0, pids: [child.pid] };
  }
}

function trimTailBytes(text, maxBytes) {
  if (!maxBytes || Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  // Slice from tail safely at UTF-8 character boundary
  const buf = Buffer.from(text, 'utf8');
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0b1100_0000) === 0b1000_0000) start += 1;
  return buf.subarray(start).toString('utf8');
}

export function createTailCollector(maxLines, maxBytes = 512 * 1024) {
  const lines = [];
  let partial = '';
  let pendingCR = false;
  let endedWithNewline = false;
  let hasAny = false;

  const pushLine = line => {
    lines.push(trimTailBytes(line, maxBytes));
    if (lines.length > maxLines) {
      lines.splice(0, lines.length - maxLines);
    }
  };

  return {
    push(chunk) {
      if (!chunk) return;
      hasAny = true;
      let text = pendingCR ? `\r${chunk}` : chunk;
      pendingCR = false;
      if (text.endsWith('\r')) {
        pendingCR = true;
        text = text.slice(0, -1);
      }
      text = text.replace(/\r\n/g, '\n');
      const parts = text.split('\n');
      if (parts.length === 1) {
        partial = trimTailBytes(partial + parts[0], maxBytes);
        endedWithNewline = false;
        return;
      }
      pushLine(partial + parts[0]);
      for (let i = 1; i < parts.length - 1; i += 1) {
        pushLine(parts[i]);
      }
      partial = trimTailBytes(parts[parts.length - 1], maxBytes);
      endedWithNewline = partial === '';
    },
    finish() {
      if (!hasAny) return '';
      if (pendingCR) {
        partial = trimTailBytes(`${partial}\r`, maxBytes);
        pendingCR = false;
      }
      const out = lines.slice();
      if (partial.length > 0) out.push(partial);
      const sliced = out.length > maxLines ? out.slice(-maxLines) : out;
      if (maxBytes) {
        const bounded = [];
        let usedBytes = 0;
        for (let i = sliced.length - 1; i >= 0; i -= 1) {
          const line = sliced[i];
          const bytes = Buffer.byteLength(line, 'utf8') + (bounded.length > 0 ? 1 : 0);
          if (usedBytes + bytes > maxBytes) {
            if (bounded.length === 0) bounded.push(trimTailBytes(line, maxBytes));
            break;
          }
          bounded.push(line);
          usedBytes += bytes;
        }
        bounded.reverse();
        const body = bounded.join('\n');
        return endedWithNewline ? `${body}\n` : body;
      }
      const body = sliced.join('\n');
      return endedWithNewline ? `${body}\n` : body;
    },
  };
}

export async function execute(command, args, { cwd, prompt = '', timeoutMs = 60_000, signal, env = process.env, tailLines = null, tailMaxBytes = 512 * 1024 } = {}) {
  const start = performance.now();
  if (signal?.aborted) return { stdout: '', stderr: '', exitCode: null, timedOut: false, interrupted: true, durationMs: 0, error: 'Run interrupted.' };
  return new Promise(resolve => {
    const child = spawn(command, args, {
      cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
    });
    const useTail = Number.isInteger(tailLines) && tailLines > 0;
    const stdoutTail = useTail ? createTailCollector(tailLines, tailMaxBytes) : null;
    const stderrTail = useTail ? createTailCollector(tailLines, tailMaxBytes) : null;
    let stdout = '', stderr = '', timedOut = false, interrupted = false, failure = null;
    let termination = Promise.resolve();
    let terminating = false;
    const terminate = () => {
      if (terminating) return;
      terminating = true;
      termination = killTree(child);
    };
    const abort = () => { interrupted = true; terminate(); };
    const timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (stdoutTail) stdoutTail.push(chunk);
      else stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      if (stderrTail) stderrTail.push(chunk);
      else stderr += chunk;
    });
    child.once('error', error => { failure = error.code === 'ENOENT' ? `Could not find ${command}. Install it and add it to PATH.` : error.message; });
    child.stdin.on('error', error => { if (error.code !== 'EPIPE' && error.code !== 'EOF') failure = error.message; });
    child.stdin.end(prompt, 'utf8');
    child.once('close', async code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      const treeKill = await termination;
      resolve({
        stdout: stdoutTail ? stdoutTail.finish() : stdout,
        stderr: stderrTail ? stderrTail.finish() : stderr,
        exitCode: code, timedOut, interrupted,
        durationMs: Math.round(performance.now() - start), error: failure, pid: child.pid, treeKill,
      });
    });
  });
}

export async function prepareStep({ cwd, repoRoot, stepDir, mode, prompt, timeoutMs }) {
  if (!['read', 'write'].includes(mode)) throw new Error('mode must be read or write.');
  if (typeof prompt !== 'string') throw new Error('prompt must be a string.');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('timeoutMs must be a positive number.');
  const artifactRoot = repoRoot ?? cwd;
  const directory = await projectPath(artifactRoot, stepDir);
  await mkdir(directory, { recursive: true });
  for (const name of ['prompt.md', 'raw.log', 'stderr.log', 'output.md', 'meta.json', 'last-message.txt']) {
    await projectPath(artifactRoot, path.join(directory, name));
  }
  await writeFile(path.join(directory, 'prompt.md'), prompt, 'utf8');
  return directory;
}

export async function saveResult(directory, result, raw, metadata) {
  await Promise.all([
    writeFile(path.join(directory, 'raw.log'), `[stdout]\n${raw.stdout}\n[stderr]\n${raw.stderr}`, 'utf8'),
    writeFile(path.join(directory, 'stderr.log'), raw.stderr, 'utf8'),
    writeFile(path.join(directory, 'output.md'), result.text, 'utf8'),
    writeFile(path.join(directory, 'meta.json'), JSON.stringify({ ...metadata, ...result, text: undefined,
      ...(raw.pid ? { pid: raw.pid } : {}), ...(raw.treeKill ? { treeKill: raw.treeKill } : {}) }, null, 2), 'utf8'),
  ]);
  return result;
}

export function outcome(raw, text = '', parseError = null, extraQuota = false, toolError = false, extraAuthBlocked = false, extraAuthRequired = false) {
  const stderr = raw.stderr ?? '';
  const quotaHit = quotaPattern.test(stderr) || Boolean(extraQuota);
  const failedRun = raw.exitCode !== 0 || Boolean(toolError);
  const authBlocked = Boolean(extraAuthBlocked)
    || authBlockedPattern.test(stderr)
    || (failedRun && authBlockedPattern.test(text));
  const authRequired = Boolean(extraAuthRequired)
    || authRequiredPattern.test(stderr)
    || (failedRun && authRequiredPattern.test(text))
    || /^\s*(?:not logged in|authentication required|please (?:run|use) \/login|open the following link to authenticate)/i.test(text);
  const error = raw.error || parseError || (raw.timedOut ? 'This step timed out. Check the logs and retry.'
    : raw.interrupted ? 'Run interrupted.'
    : authBlocked ? 'The provider blocked this request (403, PERMISSION_DENIED or VALIDATION_REQUIRED). Automatic retries stopped. Check your account permissions or use an official API key.'
    : authRequired ? 'Sign in again from your terminal, then retry. Use agy acp --login for Antigravity or grok login for Grok.'
    : quotaHit ? 'The tool reached its quota or rate limit. Resume later.'
    : failedRun ? 'The tool failed. Check stderr.log and raw.log.'
    : !text.trim() ? 'The tool returned an empty response. Check raw.log.' : null);
  return {
    ok: !error,
    text,
    exitCode: raw.exitCode,
    durationMs: raw.durationMs,
    timedOut: raw.timedOut,
    quotaHit,
    authBlocked,
    authRequired,
    error,
    ...(raw.interrupted ? { interrupted: true } : {}),
  };
}

export async function probeCommand(command) {
  const raw = await execute(command, ['--version'], { timeoutMs: 10_000 });
  return { installed: raw.exitCode === 0 && !raw.timedOut, version: raw.exitCode === 0 ? (raw.stdout || raw.stderr).trim() : null };
}

export function parseJsonResult(stdout) {
  // Do not scrape a result out of arbitrary process logs; invalid JSON is a failure.
  const data = JSON.parse(stdout.trim());
  if (typeof data.result !== 'string') throw new Error('Expected a result string in the JSON response. Check your CLI version.');
  const serialized = data.is_error ? JSON.stringify(data) : '';
  const resolvedModel = typeof data.model === 'string' && data.model.trim()
    ? data.model.trim()
    : (data.modelUsage && typeof data.modelUsage === 'object'
      ? (Object.keys(data.modelUsage).find(Boolean) ?? null)
      : null);
  return {
    text: data.result,
    resolvedModel,
    quotaHit: Boolean(data.is_error && quotaPattern.test(serialized)),
    authBlocked: Boolean(data.is_error && authBlockedPattern.test(serialized)),
    authRequired: Boolean(data.is_error && authRequiredPattern.test(serialized)),
    toolError: Boolean(data.is_error),
  };
}
