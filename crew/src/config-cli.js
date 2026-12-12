import path from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { getAdapter } from './adapters/index.js';
import { detectCliDefaultModels } from './cli-defaults.js';
import { assertMeetingDir } from './gitops.js';
import { loadMeetingConfig, parseWorker, saveMeetingConfig } from './meeting-config.js';
import { projectPath } from './paths.js';
import {
  RECOMMENDED_RELAY_MAX_ROUNDS,
  resolveRecommendedMeetingParticipants,
  resolveRecommendedRelayRoles,
} from './role-defaults.js';
import { atomicJson } from './runlog.js';

function formatSpec(worker) {
  if (!worker?.tool) return '';
  return worker.model ? `${worker.tool}:${worker.model}` : worker.tool;
}

async function readRelayDefaultsFile(cwd) {
  const file = await projectPath(cwd, path.join('.crew', 'defaults.json'));
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'));
    if (raw && typeof raw === 'object' && raw.relayRoles && typeof raw.relayRoles === 'object') {
      return raw.relayRoles;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return null;
}

async function probeInstalledTools() {
  const tools = [];
  for (const tool of ['claude', 'codex', 'agy', 'grok']) {
    try {
      const probe = await getAdapter(tool).probe();
      tools.push({ tool, ...probe });
    } catch (error) {
      tools.push({ tool, installed: false, version: null, error: error.message });
    }
  }
  return tools;
}

function parseConfigArgs(args) {
  let action = 'show';
  let rest = [...args];
  if (rest[0] === 'show' || rest[0] === 'get' || rest[0] === 'set') {
    action = rest.shift() === 'set' ? 'set' : 'show';
  }
  const opts = {
    json: false,
    useRecommended: false,
    useCliDefaults: false,
    meeting: undefined,
    summarizer: undefined,
    designer: undefined,
    builder: undefined,
    reviewer: undefined,
    timeoutMinutes: undefined,
  };
  const valueFlags = {
    '--meeting': 'meeting',
    '--summarizer': 'summarizer',
    '--designer': 'designer',
    '--builder': 'builder',
    '--reviewer': 'reviewer',
    '--timeout': 'timeoutMinutes',
  };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--use-recommended') opts.useRecommended = true;
    else if (arg === '--use-cli-defaults') opts.useCliDefaults = true;
    else if (Object.hasOwn(valueFlags, arg)) {
      const val = rest[++i];
      if (!val || !val.trim() || val.startsWith('--')) {
        throw new Error(`${arg} requires a nonempty value.`);
      }
      opts[valueFlags[arg]] = val.trim();
    } else {
      throw new Error(`Invalid argument "${arg}". Use crew config [set] [--meeting ...] [--summarizer ...] [--timeout <minutes>] [--designer ...] [--builder ...] [--reviewer ...] [--use-recommended | --use-cli-defaults] [--json]`);
    }
  }
  if (opts.useRecommended && opts.useCliDefaults) {
    throw new Error('Choose either --use-recommended or --use-cli-defaults.');
  }
  const hasMutations = Boolean(
    opts.useRecommended ||
    opts.useCliDefaults ||
    opts.meeting !== undefined ||
    opts.summarizer !== undefined ||
    opts.designer !== undefined ||
    opts.builder !== undefined ||
    opts.reviewer !== undefined ||
    opts.timeoutMinutes !== undefined,
  );
  if (hasMutations) action = 'set';
  return { action, opts };
}

function resolveCliDefaultPreset(installed) {
  const coreInstalled = installed.filter(t => t !== 'grok');
  const tools = coreInstalled.length > 0
    ? coreInstalled
    : installed.length > 0
      ? installed
      : ['claude', 'agy', 'codex'];
  const pick = preferred => preferred.find(t => tools.includes(t)) ?? tools[0];
  return {
    participants: tools.map(tool => ({ tool, model: null })),
    relayRoles: {
      designer: { tool: pick(['claude', 'agy', 'codex']), model: null },
      builder: { tool: pick(['codex', 'claude', 'agy']), model: null },
      reviewer: { tool: pick(['codex', 'claude', 'agy']), model: null },
    },
  };
}

export async function configMain(args, options = {}) {
  const { action, opts } = parseConfigArgs(args);
  const log = options.log ?? console.log;
  const { cwd, isGitRepo } = await assertMeetingDir(options.cwd ?? process.cwd());

  const [tools, defaultModels] = await Promise.all([
    probeInstalledTools(),
    detectCliDefaultModels({ cwd }),
  ]);
  const installed = tools.filter(item => item.installed).map(item => item.tool);
  const recommendedPreset = {
    participants: resolveRecommendedMeetingParticipants(installed),
    relayRoles: resolveRecommendedRelayRoles(installed),
    maxRounds: RECOMMENDED_RELAY_MAX_ROUNDS,
  };

  if (action === 'set') {
    const existingRelay = await readRelayDefaultsFile(cwd);

    let nextParticipants = null;
    let nextSummarizer;
    let nextTimeout;
    let nextRelay = null;

    if (opts.useRecommended) {
      nextParticipants = recommendedPreset.participants.map(({ tool, model }) => ({ tool, model: model ?? null }));
      nextRelay = {
        designer: { tool: recommendedPreset.relayRoles.designer.tool, model: recommendedPreset.relayRoles.designer.model ?? null },
        builder: { tool: recommendedPreset.relayRoles.builder.tool, model: recommendedPreset.relayRoles.builder.model ?? null },
        reviewer: { tool: recommendedPreset.relayRoles.reviewer.tool, model: recommendedPreset.relayRoles.reviewer.model ?? null },
      };
    } else if (opts.useCliDefaults) {
      const cliPreset = resolveCliDefaultPreset(installed);
      nextParticipants = cliPreset.participants;
      nextRelay = cliPreset.relayRoles;
    }

    if (opts.meeting !== undefined) {
      const specs = opts.meeting.split(',').map(s => s.trim()).filter(Boolean);
      if (!specs.length) throw new Error('Specify at least one model with --meeting, for example --meeting claude,agy,codex.');
      nextParticipants = specs.map((spec, idx) => parseWorker(spec, `--meeting[${idx}]`));
    }
    if (opts.summarizer !== undefined) {
      nextSummarizer = parseWorker(opts.summarizer, '--summarizer');
    }
    if (opts.timeoutMinutes !== undefined) {
      const num = Number(opts.timeoutMinutes);
      if (!Number.isFinite(num) || num <= 0) throw new Error('Set --timeout to a positive number of minutes.');
      nextTimeout = num;
    }

    let finalRelay;
    const relayFlagGiven = opts.designer !== undefined || opts.builder !== undefined || opts.reviewer !== undefined;
    if (nextRelay || relayFlagGiven) {
      const baseRelay = nextRelay ?? existingRelay ?? recommendedPreset.relayRoles;
      const normalizeRole = (raw, fallback, field) => {
        if (raw !== undefined) {
          const parsed = parseWorker(raw, field);
          return parsed.model ? { tool: parsed.tool, model: parsed.model } : { tool: parsed.tool };
        }
        return { ...fallback, model: fallback.model ?? undefined };
      };
      finalRelay = {
        designer: normalizeRole(opts.designer, baseRelay.designer, '--designer'),
        builder: normalizeRole(opts.builder, baseRelay.builder, '--builder'),
        reviewer: normalizeRole(opts.reviewer, baseRelay.reviewer, '--reviewer'),
      };
    }
    if (nextParticipants || nextSummarizer || nextTimeout !== undefined) {
      await saveMeetingConfig(cwd, {
        participants: nextParticipants ?? undefined,
        summarizer: nextSummarizer,
        timeoutMinutes: nextTimeout,
      });
    }
    if (finalRelay) {
      await mkdir(await projectPath(cwd, '.crew'), { recursive: true });
      const defaultsFile = await projectPath(cwd, path.join('.crew', 'defaults.json'));
      await atomicJson(defaultsFile, { relayRoles: finalRelay, updatedAt: new Date().toISOString() });
    }
  }

  const meetingConfig = await loadMeetingConfig(cwd, undefined, () => {});
  const savedRelay = await readRelayDefaultsFile(cwd);
  const relayRoles = savedRelay ?? recommendedPreset.relayRoles;
  const payload = {
    ok: true,
    cwd,
    isGitRepo,
    meeting: {
      participants: meetingConfig.participants,
      summarizer: meetingConfig.summarizer,
      timeoutMinutes: meetingConfig.timeoutMinutes,
    },
    relayRoles,
    defaultModels,
    recommendedPreset,
  };

  if (opts.json) {
    log(JSON.stringify(payload, null, 2));
    return 0;
  }

  log(`Folder: ${cwd}${isGitRepo ? ' (Git repository)' : ' (non-Git folder, read-only meetings only)'}`);
  log(`Default meeting models: ${meetingConfig.participants.map(formatSpec).join(', ')}`);
  log(`Default relay roles: Designer ${formatSpec(relayRoles.designer)} · Builder ${formatSpec(relayRoles.builder)} · Reviewer ${formatSpec(relayRoles.reviewer)}`);
  if (action === 'set') {
    log('Project defaults updated.');
  }
  return 0;
}
