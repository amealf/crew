import {
  execute,
  prepareStep,
  saveResult,
  outcome,
  probeCommand,
  quotaPattern,
  authBlockedPattern,
  authRequiredPattern,
} from './process.js';

const WRITE_ALLOWED_TOOLS = [
  'Read',
  'Grep',
  'Glob',
  'Edit',
  'Write',
  'Bash(node --test*)',
  'Bash(npm test*)',
  'Bash(npm run test*)',
  'Bash(npm run build*)',
  'Bash(npm run lint*)',
  'Bash(npm run typecheck*)',
  'Bash(npx tsc*)',
  'Bash(npx vitest*)',
  'Bash(npx jest*)',
  'Bash(pytest*)',
  'Bash(python -m pytest*)',
  'Bash(python -m unittest*)',
  'Bash(cargo test*)',
  'Bash(go test*)',
].join(',');

const grokAuthRequiredPattern = /unauthorized\s*\(401\)|invalid or expired credentials|no auth context|upstream=unauthenticated|grok login/i;

export function invocation({ mode, model, webSearch = true }) {
  const allowWeb = webSearch !== false;
  const args = ['-p', '--output-format', 'json', '--no-memory', '--no-subagents'];
  if (model) args.push('--model', model);
  if (mode === 'read') {
    const readTools = allowWeb ? 'Read,Grep,Glob,WebSearch,WebFetch' : 'Read,Grep,Glob';
    args.push(
      '--permission-mode',
      'dontAsk',
      '--tools',
      readTools,
      '--allowedTools',
      readTools,
      ...(allowWeb ? [] : ['--disable-web-search']),
    );
  } else {
    const writeTools = allowWeb ? 'Read,Grep,Glob,Edit,Write,Bash,WebSearch,WebFetch' : 'Read,Grep,Glob,Edit,Write,Bash';
    const writeAllowed = allowWeb ? `${WRITE_ALLOWED_TOOLS},WebSearch,WebFetch` : WRITE_ALLOWED_TOOLS;
    args.push(
      '--permission-mode',
      'acceptEdits',
      '--tools',
      writeTools,
      '--allowedTools',
      writeAllowed,
      ...(allowWeb ? [] : ['--disable-web-search']),
    );
  }
  return args;
}

function parseJsonPayload(stdout) {
  const trimmed = stdout.trim();
  try {
    return JSON.parse(trimmed);
  } catch (firstError) {
    // Grok CLI may print a diagnostic line before the final JSON payload (e.g. custom API key notice).
    const lines = trimmed.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
        try {
          return JSON.parse(lines[i]);
        } catch {
          // continue scanning backwards
        }
      }
    }
    throw firstError;
  }
}

export function parseGrokJsonResult(stdout) {
  const data = parseJsonPayload(stdout);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Expected a JSON object. Check your Grok CLI version.');
  }
  const isError = data.type === 'error' || Boolean(data.is_error);
  const errorMessage = typeof data.message === 'string'
    ? data.message
    : typeof data.error === 'string'
      ? data.error
      : '';
  const serialized = isError ? `${errorMessage}\n${JSON.stringify(data)}` : '';
  const resolvedModel = typeof data.model === 'string' && data.model.trim()
    ? data.model.trim()
    : (data.modelUsage && typeof data.modelUsage === 'object'
      ? (Object.keys(data.modelUsage).find(Boolean) ?? null)
      : null);

  if (isError) {
    return {
      text: '',
      resolvedModel,
      quotaHit: quotaPattern.test(serialized),
      authBlocked: authBlockedPattern.test(serialized),
      authRequired: authRequiredPattern.test(serialized) || grokAuthRequiredPattern.test(serialized),
      toolError: true,
    };
  }

  const text = typeof data.text === 'string'
    ? data.text
    : typeof data.result === 'string'
      ? data.result
      : null;
  if (text === null) {
    throw new Error('Expected a text or result field in the JSON response. Check your Grok CLI version.');
  }
  return {
    text,
    resolvedModel,
    quotaHit: false,
    authBlocked: false,
    authRequired: false,
    toolError: false,
  };
}

export async function run(options) {
  const settings = { timeoutMs: 3_600_000, ...options };
  const directory = await prepareStep(settings);
  const raw = await execute('grok', invocation(settings), settings);
  let parsed = { text: '' }, parseError = null;
  if (!raw.timedOut && !raw.interrupted && !raw.error && raw.stdout.trim()) {
    try {
      parsed = parseGrokJsonResult(raw.stdout);
    } catch (error) {
      parseError = `Could not parse the Grok response. ${error.message}`;
    }
  }
  const extraAuthRequired = Boolean(parsed.authRequired)
    || grokAuthRequiredPattern.test(raw.stderr ?? '')
    || grokAuthRequiredPattern.test(raw.stdout ?? '');
  return saveResult(
    directory,
    outcome(
      raw,
      parsed.text,
      parseError,
      parsed.quotaHit,
      parsed.toolError,
      parsed.authBlocked,
      extraAuthRequired,
    ),
    raw,
    {
      tool: 'grok',
      model: settings.model ?? null,
      ...(parsed.resolvedModel ? { resolvedModel: parsed.resolvedModel } : {}),
      mode: settings.mode,
      webSearch: settings.webSearch !== false,
    },
  );
}

export const probe = () => probeCommand('grok');
