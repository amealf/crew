import os from 'node:os';
import path from 'node:path';
import { access, readFile } from 'node:fs/promises';
import { detectAuthMode as detectAgyAuthMode } from './adapters/agy.js';

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonSafe(filePath) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function readTextSafe(filePath) {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

function nonEmpty(val) {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

function parseTomlTopLevelKey(text, keyName) {
  if (typeof text !== 'string' || !text) return null;
  const escaped = keyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^#\\s]+))`);
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) break;
    const m = re.exec(line);
    if (m) {
      const value = (m[1] ?? m[2] ?? m[3] ?? '').trim();
      if (value) return value;
    }
  }
  return null;
}

function parseTomlSectionKey(text, sectionName, keyName) {
  if (typeof text !== 'string' || !text) return null;
  const escaped = keyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^#\\s]+))`);
  let inSection = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      inSection = line === `[${sectionName}]`;
      continue;
    }
    if (!inSection) continue;
    const m = re.exec(line);
    if (m) {
      const value = (m[1] ?? m[2] ?? m[3] ?? '').trim();
      if (value) return value;
    }
  }
  return null;
}

function sanitizeEndpoint(urlText) {
  const value = nonEmpty(urlText);
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return value.slice(0, 80);
  }
}

async function detectClaudeConnection({ cwd, homeDir, env }) {
  const userSettings = homeDir ? await readJsonSafe(path.join(homeDir, '.claude', 'settings.json')) : null;
  const projectSettings = cwd
    ? (await readJsonSafe(path.join(cwd, '.claude', 'settings.local.json')))
      ?? (await readJsonSafe(path.join(cwd, '.claude', 'settings.json')))
    : null;
  const settingsEnv = {
    ...(userSettings?.env && typeof userSettings.env === 'object' ? userSettings.env : {}),
    ...(projectSettings?.env && typeof projectSettings.env === 'object' ? projectSettings.env : {}),
  };

  const proxyEnvVars = [];
  if (nonEmpty(env?.ANTHROPIC_BASE_URL)) proxyEnvVars.push('ANTHROPIC_BASE_URL');
  const endpoint = sanitizeEndpoint(env?.ANTHROPIC_BASE_URL ?? settingsEnv.ANTHROPIC_BASE_URL);

  let authMode = 'cli-session';
  let authLabel = 'CLI Login';
  let credentialSource = 'claude login';

  if (nonEmpty(env?.CLAUDE_CODE_USE_BEDROCK) === '1' || nonEmpty(settingsEnv.CLAUDE_CODE_USE_BEDROCK) === '1') {
    authMode = 'bedrock';
    authLabel = 'AWS Bedrock';
    credentialSource = 'env: CLAUDE_CODE_USE_BEDROCK';
  } else if (nonEmpty(env?.CLAUDE_CODE_USE_VERTEX) === '1' || nonEmpty(settingsEnv.CLAUDE_CODE_USE_VERTEX) === '1') {
    authMode = 'vertex';
    authLabel = 'Vertex AI';
    credentialSource = 'env: CLAUDE_CODE_USE_VERTEX';
  } else if (nonEmpty(env?.ANTHROPIC_API_KEY)) {
    authMode = 'api-key';
    authLabel = 'API Key';
    credentialSource = 'env: ANTHROPIC_API_KEY';
  } else if (nonEmpty(env?.ANTHROPIC_AUTH_TOKEN)) {
    authMode = 'api-key';
    authLabel = 'API Token';
    credentialSource = 'env: ANTHROPIC_AUTH_TOKEN';
  } else if (nonEmpty(settingsEnv.ANTHROPIC_API_KEY) || nonEmpty(settingsEnv.ANTHROPIC_AUTH_TOKEN)) {
    authMode = 'api-key';
    authLabel = 'API Key';
    credentialSource = '~/.claude/settings.json';
  } else if (homeDir) {
    const creds = await readJsonSafe(path.join(homeDir, '.claude', '.credentials.json'));
    if (creds && typeof creds === 'object' && creds.claudeAiOauth) {
      authMode = 'oauth';
      authLabel = 'Claude OAuth';
      credentialSource = '~/.claude/.credentials.json';
    }
  }

  const shortAuth =
    authMode === 'oauth'
      ? 'OAuth'
      : authMode === 'bedrock'
        ? 'Bedrock'
        : authMode === 'vertex'
          ? 'Vertex'
          : authMode === 'cli-session'
            ? 'Login'
            : authLabel;

  return {
    transport: 'cli-json',
    transportLabel: 'CLI (-p JSON)',
    authMode,
    authLabel,
    shortMethod: `CLI · ${shortAuth}`,
    command: 'claude -p --output-format json --no-session-persistence --strict-mcp-config',
    credentialSource,
    sandboxRead: 'dontAsk (Read, Grep, Glob + optional WebSearch/WebFetch)',
    sandboxWrite: 'acceptEdits (Read/Edit/Write + test Bash + optional Web)',
    endpoint,
    proxyEnvVars,
    officialDocs: [
      { kind: 'headless', url: 'https://code.claude.com/docs/en/headless' },
      { kind: 'policy', url: 'https://code.claude.com/docs/en/legal-and-compliance' },
      { kind: 'permissions', url: 'https://code.claude.com/docs/en/permissions' },
    ],
  };
}

async function detectCodexConnection({ cwd, homeDir, env }) {
  const codexHome = nonEmpty(env?.CODEX_HOME) || (homeDir ? path.join(homeDir, '.codex') : null);
  const authJson = codexHome ? await readJsonSafe(path.join(codexHome, 'auth.json')) : null;
  const userToml = codexHome ? await readTextSafe(path.join(codexHome, 'config.toml')) : null;
  const projToml = cwd ? await readTextSafe(path.join(cwd, '.codex', 'config.toml')) : null;

  const proxyEnvVars = [];
  if (nonEmpty(env?.OPENAI_BASE_URL)) proxyEnvVars.push('OPENAI_BASE_URL');
  const configBaseUrl = parseTomlTopLevelKey(projToml, 'openai_base_url')
    ?? parseTomlTopLevelKey(userToml, 'openai_base_url')
    ?? parseTomlTopLevelKey(projToml, 'base_url')
    ?? parseTomlTopLevelKey(userToml, 'base_url');
  const endpoint = sanitizeEndpoint(env?.OPENAI_BASE_URL ?? configBaseUrl);

  let authMode = 'cli-session';
  let authLabel = 'CLI Login';
  let credentialSource = 'codex login';

  if (nonEmpty(env?.OPENAI_API_KEY)) {
    authMode = 'api-key';
    authLabel = 'API Key';
    credentialSource = 'env: OPENAI_API_KEY';
  } else if (authJson && typeof authJson === 'object') {
    const modeStr = typeof authJson.auth_mode === 'string' ? authJson.auth_mode.trim().toLowerCase() : '';
    if (modeStr === 'chatgpt' || (authJson.tokens && typeof authJson.tokens === 'object')) {
      authMode = 'chatgpt-oauth';
      authLabel = 'ChatGPT OAuth';
      credentialSource = '~/.codex/auth.json';
    } else if (nonEmpty(authJson.OPENAI_API_KEY)) {
      authMode = 'api-key';
      authLabel = 'API Key';
      credentialSource = '~/.codex/auth.json';
    }
  }

  const shortAuth =
    authMode === 'chatgpt-oauth'
      ? 'ChatGPT'
      : authMode === 'cli-session'
        ? 'Login'
        : authLabel;

  return {
    transport: 'cli-exec',
    transportLabel: 'CLI (codex exec)',
    authMode,
    authLabel,
    shortMethod: `CLI · ${shortAuth}`,
    command: 'codex exec -s read-only --ephemeral',
    writeCommand: 'codex exec -s workspace-write --ephemeral',
    credentialSource,
    sandboxRead: 'sandbox: read-only (optional web_search=live)',
    sandboxWrite: 'sandbox: workspace-write (optional web_search=live)',
    endpoint,
    proxyEnvVars,
    officialDocs: [
      { kind: 'headless', url: 'https://developers.openai.com/codex/noninteractive' },
      { kind: 'auth', url: 'https://developers.openai.com/codex/auth' },
      { kind: 'sandbox', url: 'https://developers.openai.com/codex/security' },
    ],
  };
}

async function detectAgyConnection({ env }) {
  const agyAuth = detectAgyAuthMode(env);
  const proxyEnvVars = ['GOOGLE_GEMINI_BASE_URL', 'GEMINI_API_BASE_URL'].filter(name => nonEmpty(env?.[name]));
  const endpoint = sanitizeEndpoint(env?.GOOGLE_GEMINI_BASE_URL ?? env?.GEMINI_API_BASE_URL);

  let authMode = 'google-oauth';
  let authLabel = 'Google OAuth';
  let shortAuth = 'OAuth';
  let credentialSource = 'agy local OAuth profile';

  if (agyAuth === 'gemini-api-key') {
    authMode = 'api-key';
    authLabel = 'GEMINI_API_KEY';
    shortAuth = 'API Key';
    credentialSource = 'env: GEMINI_API_KEY';
  } else if (agyAuth === 'oauth-business') {
    authMode = 'vertex';
    authLabel = 'Vertex AI';
    shortAuth = 'Vertex';
    credentialSource = nonEmpty(env?.GOOGLE_GENAI_USE_VERTEXAI)
      ? 'env: GOOGLE_GENAI_USE_VERTEXAI'
      : 'env: GOOGLE_CLOUD_PROJECT';
  }

  return {
    transport: 'acp-stdio',
    transportLabel: 'ACP (stdio JSON-RPC)',
    authMode,
    authLabel,
    shortMethod: `ACP · ${shortAuth}`,
    command: 'agy acp --sandbox',
    credentialSource,
    sandboxRead: 'ACP --sandbox (read / search / optional fetch, gemini-*)',
    sandboxWrite: 'ACP --sandbox (workspace edits, gemini-*)',
    endpoint,
    proxyEnvVars,
    officialDocs: [
      { kind: 'policy', url: 'https://antigravity.google/terms' },
      { kind: 'acp', url: 'https://antigravity.google/docs/cli/acp' },
      { kind: 'sandbox', url: 'https://antigravity.google/docs/sandbox' },
    ],
  };
}

async function detectGrokConnection({ cwd, homeDir, env }) {
  const projToml = cwd ? await readTextSafe(path.join(cwd, '.grok', 'config.toml')) : null;
  const userToml = homeDir ? await readTextSafe(path.join(homeDir, '.grok', 'config.toml')) : null;
  const hasAuthJson = homeDir ? await fileExists(path.join(homeDir, '.grok', 'auth.json')) : false;

  const proxyEnvVars = [];
  if (nonEmpty(env?.XAI_BASE_URL)) proxyEnvVars.push('XAI_BASE_URL');
  const topBaseUrl = parseTomlTopLevelKey(projToml, 'base_url')
    ?? parseTomlTopLevelKey(userToml, 'base_url')
    ?? parseTomlSectionKey(projToml, 'cli', 'base_url')
    ?? parseTomlSectionKey(userToml, 'cli', 'base_url');
  const endpoint = sanitizeEndpoint(env?.XAI_BASE_URL ?? topBaseUrl);

  const topApiKey = parseTomlTopLevelKey(projToml, 'api_key')
    ?? parseTomlTopLevelKey(userToml, 'api_key')
    ?? parseTomlSectionKey(projToml, 'cli', 'api_key')
    ?? parseTomlSectionKey(userToml, 'cli', 'api_key')
    ?? parseTomlSectionKey(userToml, 'auth', 'api_key');

  let authMode = 'cli-session';
  let authLabel = 'CLI Login';
  let credentialSource = 'grok login';

  if (nonEmpty(env?.XAI_API_KEY)) {
    authMode = 'api-key';
    authLabel = 'API Key';
    credentialSource = 'env: XAI_API_KEY';
  } else if (nonEmpty(env?.GROK_API_KEY)) {
    authMode = 'api-key';
    authLabel = 'API Key';
    credentialSource = 'env: GROK_API_KEY';
  } else if (hasAuthJson) {
    authMode = 'oauth';
    authLabel = 'xAI OAuth';
    credentialSource = '~/.grok/auth.json';
  } else if (topApiKey) {
    authMode = 'api-key';
    authLabel = 'API Key';
    credentialSource = '~/.grok/config.toml';
  } else if (userToml && /\[\s*model\.[^\]]+\]/.test(userToml)) {
    authMode = 'cli-session';
    authLabel = 'CLI Config';
    credentialSource = '~/.grok/config.toml';
  }

  const shortAuth =
    authMode === 'oauth'
      ? 'OAuth'
      : authLabel === 'CLI Config'
        ? 'Config'
        : authMode === 'cli-session'
          ? 'Login'
          : authLabel;

  return {
    transport: 'cli-json',
    transportLabel: 'CLI (-p JSON)',
    authMode,
    authLabel,
    shortMethod: `CLI · ${shortAuth}`,
    command: 'grok -p --output-format json --no-memory --no-subagents',
    credentialSource,
    sandboxRead: 'dontAsk (Read, Grep, Glob, --disable-web-search)',
    sandboxWrite: 'acceptEdits (Read/Edit/Write + test Bash)',
    endpoint,
    proxyEnvVars,
    officialDocs: [
      { kind: 'headless', url: 'https://docs.grok.com/build/cli/headless-scripting' },
      { kind: 'permissions', url: 'https://docs.grok.com/build/features/permissions' },
      { kind: 'reference', url: 'https://docs.grok.com/build/cli/reference' },
    ],
  };
}

export async function detectToolConnections({
  cwd = null,
  homeDir = os.homedir(),
  env = process.env,
} = {}) {
  const [claude, codex, agy, grok] = await Promise.all([
    detectClaudeConnection({ cwd, homeDir, env }),
    detectCodexConnection({ cwd, homeDir, env }),
    detectAgyConnection({ env }),
    detectGrokConnection({ cwd, homeDir, env }),
  ]);
  return { claude, codex, agy, grok };
}
