import { execute, prepareStep, saveResult, outcome, probeCommand, parseJsonResult } from './process.js';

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

export function invocation({ mode, model, webSearch = true }) {
  const allowWeb = webSearch !== false;
  const args = ['-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config'];
  if (model) args.push('--model', model);
  if (mode === 'read') {
    const readTools = allowWeb ? 'Read,Grep,Glob,WebSearch,WebFetch' : 'Read,Grep,Glob';
    args.push('--permission-mode', 'dontAsk', '--tools', readTools, '--allowedTools', readTools);
  } else {
    const writeTools = allowWeb ? 'Read,Grep,Glob,Edit,Write,Bash,WebSearch,WebFetch' : 'Read,Grep,Glob,Edit,Write,Bash';
    const writeAllowed = allowWeb ? `${WRITE_ALLOWED_TOOLS},WebSearch,WebFetch` : WRITE_ALLOWED_TOOLS;
    args.push('--permission-mode', 'acceptEdits', '--tools', writeTools, '--allowedTools', writeAllowed);
  }
  return args;
}

export async function run(options) {
  const settings = { timeoutMs: 3_600_000, ...options };
  const directory = await prepareStep(settings);
  const raw = await execute('claude', invocation(settings), settings);
  let parsed = { text: '' }, parseError = null;
  if (!raw.timedOut && !raw.interrupted && !raw.error && raw.stdout.trim()) {
    try { parsed = parseJsonResult(raw.stdout); } catch (error) { parseError = `Could not parse the Claude response. ${error.message}`; }
  }
  return saveResult(
    directory,
    outcome(raw, parsed.text, parseError, parsed.quotaHit, parsed.toolError, parsed.authBlocked, parsed.authRequired),
    raw,
    {
      tool: 'claude',
      model: settings.model ?? null,
      ...(parsed.resolvedModel ? { resolvedModel: parsed.resolvedModel } : {}),
      mode: settings.mode,
      webSearch: settings.webSearch !== false,
    },
  );
}

export const probe = () => probeCommand('claude');
