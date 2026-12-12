import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { detectToolConnections } from '../src/cli-connections.js';

let area;

test.before(async () => {
  area = await mkdtemp(path.join(os.tmpdir(), 'crew-cli-conn-'));
});

test.after(async () => {
  if (area) await rm(area, { recursive: true, force: true });
});

test('detectToolConnections 识别四个代理的协议、认证方式与自定义地址且不泄露密钥值', async () => {
  const homeDir = path.join(area, 'home');
  await mkdir(path.join(homeDir, '.claude'), { recursive: true });
  await mkdir(path.join(homeDir, '.codex'), { recursive: true });
  await mkdir(path.join(homeDir, '.grok'), { recursive: true });

  await writeFile(
    path.join(homeDir, '.claude', '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'secret-token-never-expose' } }),
    'utf8',
  );
  await writeFile(
    path.join(homeDir, '.codex', 'auth.json'),
    JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'secret-codex' } }),
    'utf8',
  );
  await writeFile(
    path.join(homeDir, '.grok', 'config.toml'),
    '[cli]\ninstaller = "internal"\n[model.demo]\nmodel = "grok-4.5"\n',
    'utf8',
  );

  const res = await detectToolConnections({ homeDir, env: {} });
  assert.equal(res.claude.shortMethod, 'CLI · OAuth');
  assert.equal(res.claude.credentialSource, '~/.claude/.credentials.json');
  assert.equal(res.codex.shortMethod, 'CLI · ChatGPT');
  assert.equal(res.codex.command, 'codex exec -s read-only --ephemeral');
  assert.equal(res.codex.writeCommand, 'codex exec -s workspace-write --ephemeral');
  assert.equal(res.codex.credentialSource, '~/.codex/auth.json');
  assert.equal(res.agy.shortMethod, 'ACP · OAuth');
  assert.equal(res.agy.command, 'agy acp --sandbox');
  assert.equal(res.grok.shortMethod, 'CLI · Config');
  assert.ok(res.agy.officialDocs.some(d => d.url === 'https://antigravity.google/terms'));
  assert.ok(res.agy.officialDocs.some(d => d.url === 'https://antigravity.google/docs/cli/acp'));
  assert.ok(res.claude.officialDocs.some(d => d.url === 'https://code.claude.com/docs/en/headless'));
  assert.ok(res.codex.officialDocs.some(d => d.url === 'https://developers.openai.com/codex/noninteractive'));
  assert.ok(res.grok.officialDocs.some(d => d.url === 'https://docs.grok.com/build/cli/headless-scripting'));

  const serialized = JSON.stringify(res);
  assert.ok(!serialized.includes('secret-token-never-expose'));
  assert.ok(!serialized.includes('secret-codex'));

  // API key & custom endpoint overrides
  const envRes = await detectToolConnections({
    homeDir,
    env: {
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      ANTHROPIC_BASE_URL: 'https://proxy.example.com/v1',
      OPENAI_API_KEY: 'sk-openai-secret',
      GEMINI_API_KEY: 'gem-secret',
      XAI_API_KEY: 'xai-secret',
    },
  });
  assert.equal(envRes.claude.shortMethod, 'CLI · API Key');
  assert.equal(envRes.claude.endpoint, 'https://proxy.example.com/v1');
  assert.deepEqual(envRes.claude.proxyEnvVars, ['ANTHROPIC_BASE_URL']);
  assert.equal(envRes.codex.shortMethod, 'CLI · API Key');
  assert.equal(envRes.agy.shortMethod, 'ACP · API Key');
  assert.equal(envRes.grok.shortMethod, 'CLI · API Key');
  const envSerialized = JSON.stringify(envRes);
  assert.ok(!envSerialized.includes('sk-ant-secret'));
  assert.ok(!envSerialized.includes('gem-secret'));
});
