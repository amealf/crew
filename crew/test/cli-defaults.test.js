import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { detectCliDefaultModels, parseTomlTopLevelModel } from '../src/cli-defaults.js';

test('parseTomlTopLevelModel reads top-level model and ignores profile sections', () => {
  const sample = [
    '# comment',
    'model_reasoning_effort = "medium"',
    'model = "gpt-6.2-sol" # active default',
    '',
    '[profiles.fast]',
    'model = "gpt-5.4-mini"',
  ].join('\n');
  assert.equal(parseTomlTopLevelModel(sample), 'gpt-6.2-sol');

  const onlyInProfile = '[profiles.fast]\nmodel = "gpt-5.4-mini"\n';
  assert.equal(parseTomlTopLevelModel(onlyInProfile), null);
});

test('detectCliDefaultModels inspects local CLI config files and unpinned Claude logs safely', async () => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'crew-cli-defaults-home-'));
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'crew-cli-defaults-cwd-'));
  try {
    await mkdir(path.join(homeDir, '.claude'), { recursive: true });
    await mkdir(path.join(homeDir, '.codex'), { recursive: true });
    await mkdir(path.join(homeDir, '.gemini', 'antigravity-cli'), { recursive: true });

    // Duplicate case keys in .claude/settings.json (no explicit model set yet)
    await writeFile(
      path.join(homeDir, '.claude', 'settings.json'),
      '{"env":{"HTTP_PROXY":"http://127.0.0.1:7897","http_proxy":"http://127.0.0.1:7897"},"theme":"dark"}',
      'utf8',
    );

    // Unpinned Claude run log in .crew/meetings
    const stepDir = path.join(cwd, '.crew', 'meetings', 'ask-1', 'rounds', 'r1', 'claude');
    await mkdir(stepDir, { recursive: true });
    await writeFile(
      path.join(stepDir, 'meta.json'),
      JSON.stringify({ tool: 'claude', model: null, ok: true }),
      'utf8',
    );
    await writeFile(
      path.join(stepDir, 'raw.log'),
      '[stdout]\n{"type":"result","result":"ok","modelUsage":{"claude-sonnet-4-6":{"inputTokens":10}}}\n[stderr]\n',
      'utf8',
    );

    // Codex config.toml
    await writeFile(
      path.join(homeDir, '.codex', 'config.toml'),
      'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "medium"\n',
      'utf8',
    );

    // Antigravity settings.json
    await writeFile(
      path.join(homeDir, '.gemini', 'antigravity-cli', 'settings.json'),
      JSON.stringify({ model: 'Gemini 4 Argon (High)' }),
      'utf8',
    );

    const detected = await detectCliDefaultModels({ cwd, homeDir, env: {} });
    assert.deepEqual(detected, {
      claude: { model: 'claude-sonnet-4-6', source: 'recent-run' },
      codex: { model: 'gpt-6.2-sol', source: 'config' },
      agy: { model: 'Gemini 4 Argon (High)', source: 'config' },
      grok: { model: null, source: null },
    });

    await mkdir(path.join(homeDir, '.grok'), { recursive: true });
    await writeFile(
      path.join(homeDir, '.grok', 'config.toml'),
      '[cli]\ndefault_model = "grok-4.6"\n',
      'utf8',
    );
    const grokDetected = await detectCliDefaultModels({ cwd, homeDir, env: {} });
    assert.deepEqual(grokDetected.grok, { model: 'grok-4.6', source: 'config' });

    // Codex models_cache.json fallback (skipping visibility: hide) & explicit Claude config override
    await rm(path.join(homeDir, '.codex', 'config.toml'));
    await writeFile(
      path.join(homeDir, '.codex', 'models_cache.json'),
      JSON.stringify({
        models: [
          { slug: 'gpt-reserve', priority: 1, visibility: 'hide' },
          { slug: 'gpt-6.2-astra', priority: 2, visibility: 'list' },
        ],
      }),
      'utf8',
    );
    await writeFile(
      path.join(homeDir, '.claude', 'settings.json'),
      JSON.stringify({ model: 'claude-opus-5-5' }),
      'utf8',
    );

    const fallbackDetected = await detectCliDefaultModels({ cwd, homeDir, env: {} });
    assert.deepEqual(fallbackDetected.claude, { model: 'claude-opus-5-5', source: 'config' });
    assert.deepEqual(fallbackDetected.codex, { model: 'gpt-6.2-astra', source: 'cache' });
  } finally {
    await rm(homeDir, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  }
});
