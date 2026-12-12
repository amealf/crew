import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { getAdapter } from './adapters/index.js';
import { detectAuthMode } from './adapters/agy.js';
import { detectProxyEnvWarnings, execute } from './adapters/process.js';
import { detectCliDefaultModels } from './cli-defaults.js';
import { configMain } from './config-cli.js';
import { ctlMain } from './ctl-cli.js';
import { projectPath } from './paths.js';
import { loadTaskSheet } from './tasksheet.js';
import { loadRun } from './runlog.js';
import { runTask, resumeRun, promptContext, duration } from './engine.js';
import { renderPrompt } from './prompts.js';
import { meetingExample } from './meeting-config.js';
import { meetingCommands, meetingMain } from './meeting-cli.js';
import {
  RECOMMENDED_RELAY_MAX_ROUNDS,
  resolveRecommendedMeetingParticipants,
  resolveRecommendedRelayRoles,
} from './role-defaults.js';
import { uiMain } from './ui/server.js';
import { getAutoStartStatus, setAutoStartEnabled } from './ui/service.js';

const require = createRequire(import.meta.url);
const help = `Crew command line

Use --cwd <folder> with any command to choose a project.

Setup
  crew doctor [--json]                Check installed tools, versions and local model defaults
  crew doctor --live [--json]         Send a test prompt to each installed core CLI. This uses model quota.
  crew ui [--port 4173] [--no-open]   Start the local web workspace
  crew ctl <command>                  Control a running workspace and sync changes to the browser
  crew config [set ...] [--json]      View or change meeting and relay defaults
  crew service [status|install|uninstall] [--json]   Manage automatic startup on Windows

Meetings work in ordinary folders and Git repositories
  crew ask ["question"] [--file <path>] [--attach <path>]... [--with <tool:model,...>] [--no-summary]
  crew ask "follow-up" [--meeting <meeting-id>] [--to <participant>]
  crew ask --retry [meeting-id]       Retry failed or unfinished responses in the latest round
  crew summarize [meeting-id] [--by <tool:model>]   Summarize the latest round again
  crew decide [meeting-id] (--adopt <participant|summary> | --text "decision") [--title "title"] [--yes]
  crew meetings [--json]              List meetings
  crew meeting [meeting-id] [--json]  Show questions, answers, summaries and decisions

Code relays run at the root of a Git repository
  crew init                           Create task folders and sample configuration files
  crew validate <task>                Check and display a task file
  crew run <task> [--attach <path>]... [--dry-run]   Start a relay or preview its steps and first prompt
  crew status [run-id]                Show a specific run or the latest one
  crew approve [run-id]               Approve the design or accept the review and continue
  crew revise [run-id] --note "feedback"   Request another round of changes
  crew resume [run-id] [--extend-hours 12]   Continue a stopped or interrupted run`;

const example = `# Replace the example goal and checks with your project requirements.
goal: |
  Implement a small feature using existing project conventions. Add the tests it needs.
roles:
  designer: { tool: claude, model: claude-opus-5-5 }
  builder: { tool: codex, model: gpt-6.2-astra }
  reviewer: { tool: codex, model: gpt-6.2-sol }
flow:
  - design
  - approve
  - loop: [build, check, review]
# Pause for human approval after each review.
human_review: true
checks:
  commands: ["node --test"]
  # screenshots:
  #   - { url: "index.html", width: 1280 }
  #   - { url: "index.html", width: 390 }
review_checklist:
  - The feature meets its goal and the required tests pass.
stop_when:
  max_hours: 2
  max_rounds: 2
  step_timeout_minutes: 60
  stall_rounds: 2
`;

export async function initProject(cwd, log = console.log, { seedMeeting = true } = {}) {
  for (const directory of ['.crew/tasks', '.crew/prompts']) {
    await mkdir(await projectPath(cwd, directory), { recursive: true });
  }
  const examplePath = await projectPath(cwd, '.crew/tasks/example.yaml');
  try { await writeFile(examplePath, example, { encoding: 'utf8', flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (seedMeeting) {
    const meetingPath = await projectPath(cwd, '.crew/meeting.yaml');
    try { await writeFile(meetingPath, meetingExample, { encoding: 'utf8', flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const ignorePath = await projectPath(cwd, '.gitignore');
  let ignore = '';
  try { ignore = await readFile(ignorePath, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const rules = ignore.split(/\r?\n/).map(line => line.trim().replace(/^\//, ''));
  const missing = ['.crew/runs/', '.crew/meetings/', '.crew/worktrees/'].filter(rule => !rules.includes(rule));
  if (missing.length) {
    await writeFile(ignorePath, `${ignore}${ignore && !ignore.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`, 'utf8');
  }
  log(`Example task: ${examplePath}. Edit the task and commit your changes before running crew run example.`);
}

async function taskFile(cwd, name) {
  if (!/^[\p{L}\p{N}_.-]+$/u.test(name ?? '') || ['.', '..'].includes(name)) throw new Error('Provide a task name without directories, for example crew run example.');
  return projectPath(cwd, path.join('.crew', 'tasks', `${name}.yaml`));
}

async function dryRun(cwd, name, log) {
  const taskPath = await taskFile(cwd, name);
  const sheet = await loadTaskSheet(taskPath, { warn: log });
  const steps = sheet.flow.map(step => typeof step === 'string' ? step : `Loop (${step.loop.join(' → ')})`).join(' → ');
  log(`Task: ${name}\nGoal: ${sheet.goal}\nSteps: ${steps} → report`);
  const first = sheet.flow.find(step => step !== 'approve');
  const role = first === 'design' ? 'designer' : 'builder';
  const state = { round: 1, rounds: [] };
  const runDir = await projectPath(cwd, '.crew/runs/<run-id>');
  const context = await promptContext({ cwd, sheet, state, runDir, role });
  log(`\nFirst role: ${role} (${sheet.roles[role].tool})\n\n${await renderPrompt(role, context)}`);
  if (context.decisions) log(`\nDECISIONS.md referenced in the prompt\n\n${await readFile(context.decisions, 'utf8')}`);
}

function runOptions(args, allowExtend) {
  let runId, extendHours = 0;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (allowExtend && arg === '--extend-hours' && !extendHours) {
      extendHours = Number(args[++i]);
      if (!Number.isFinite(extendHours) || extendHours <= 0) throw new Error('Use a positive number of hours, for example --extend-hours 12.');
    } else if (!arg.startsWith('-') && !runId) runId = arg;
    else throw new Error(`Invalid argument "${arg}". Run crew --help.`);
  }
  return { runId, extendHours };
}

function reviseOptions(args) {
  let runId, note;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--note' && note === undefined) {
      note = args[++index];
      if (typeof note !== 'string' || !note.trim()) throw new Error('Provide feedback, for example crew revise --note "Fix the timer after pausing."');
    } else if (!argument.startsWith('-') && !runId) runId = argument;
    else throw new Error(`Invalid argument "${argument}". Use crew revise [run-id] --note "feedback".`);
  }
  if (note === undefined) throw new Error('Include feedback, for example crew revise --note "Add edge case tests."');
  return { runId, revise: note };
}

export async function doctor({ live = false, json = false, cwd = process.cwd(), log = console.log, signal } = {}) {
  const emit = json ? () => {} : log;
  const nodeOk = Number(process.versions.node.split('.')[0]) >= 20;
  emit(`${nodeOk ? '✓' : '✗'} Node.js ${process.version}${nodeOk ? '' : ' · Install Node.js 20 or later.'}`);
  const git = await execute('git', ['--version'], { cwd, timeoutMs: 10_000, signal });
  const gitOk = git.exitCode === 0;
  const gitVersion = gitOk ? git.stdout.trim() : null;
  emit(`${gitOk ? '✓' : '✗'} ${gitVersion ?? 'Git not found. Install Git and add it to PATH.'}`);
  let playwright = false;
  try { require.resolve('playwright', { paths: [cwd, path.dirname(fileURLToPath(import.meta.url))] }); playwright = true; } catch { /* optional */ }
  emit(`${playwright ? '✓' : '○'} Playwright ${playwright ? 'available' : 'not installed. Install playwright in the project to enable screenshots.'}`);
  let failed = !nodeOk || !gitOk;
  const agyAuthMode = detectAuthMode(process.env);
  const proxyEnvWarnings = detectProxyEnvWarnings(process.env);
  if (proxyEnvWarnings.length > 0) {
    emit(`! Custom proxy variables detected (values hidden): ${proxyEnvWarnings.join(', ')}. If you use a personal account, check whether you need them.`);
  }
  const defaultModels = await detectCliDefaultModels({ cwd });
  const tools = [];
  const runDir = path.join(cwd, '.crew', 'runs', `doctor-${Date.now()}`);
  const optionalTools = new Set(['grok']);
  for (const tool of ['claude', 'codex', 'agy', 'grok']) {
    if (signal?.aborted) break;
    const adapter = getAdapter(tool);
    const probe = await adapter.probe();
    const isOptional = optionalTools.has(tool);
    const extraInfo = tool === 'agy'
      ? { transport: 'acp', authMode: agyAuthMode }
      : isOptional
        ? { optional: true }
        : {};
    const detectedDefault = defaultModels?.[tool]?.model ?? null;
    const extraLabel = tool === 'agy' && probe.installed
      ? ` (ACP · ${agyAuthMode})`
      : isOptional
        ? ' (optional, disabled by default)'
        : '';
    const icon = probe.installed ? '✓' : isOptional ? '○' : '✗';
    emit(`${icon} ${tool} ${probe.version ?? (isOptional ? 'not found. Install Grok CLI and sign in to use it.' : 'not found. Install the CLI and add it to PATH.')}${extraLabel}`);
    if (!isOptional) failed ||= !probe.installed;
    let result;
    if (live && probe.installed && !isOptional && !signal?.aborted) {
      emit(`  Testing the ${tool} connection…`);
      result = await adapter.run({ prompt: 'Connection check. Do not use tools or modify files. Reply with exactly the following line.\nCREW_OK UTF-8 ✓', mode: 'read', cwd,
        timeoutMs: 120_000, stepDir: path.join(runDir, tool), signal });
      const valid = result.ok && result.text.includes('CREW_OK UTF-8 ✓');
      failed ||= !valid;
      emit(`  ${valid ? '✓' : '✗'} ${tool} · ${valid ? 'Received the expected UTF-8 reply' : result.error ?? 'The reply did not include the expected text'} · Logs: ${path.join(runDir, tool)}`);
    }
    tools.push({ tool, ...probe, ...extraInfo, defaultModel: detectedDefault, ...(result ? { result } : {}) });
  }
  const installed = tools.filter(item => item.installed).map(item => item.tool);
  const recommendedPreset = {
    participants: installed.length ? resolveRecommendedMeetingParticipants(installed) : [],
    relayRoles: resolveRecommendedRelayRoles(installed),
    maxRounds: RECOMMENDED_RELAY_MAX_ROUNDS,
  };
  const exitCode = failed || signal?.aborted ? 1 : 0;
  const summary = {
    ok: exitCode === 0,
    exitCode,
    node: { ok: nodeOk, version: process.version },
    git: { ok: gitOk, version: gitVersion },
    playwright,
    agyAuthMode,
    proxyEnvWarnings,
    tools,
    defaultModels,
    recommendedPreset,
  };
  if (json) {
    log(JSON.stringify(summary, null, 2));
  }
  return summary;
}

function extractGlobalCwd(rawArgs, fallbackCwd) {
  const cleaned = [];
  let cwd = fallbackCwd;
  let cwdExplicit = false;
  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (arg === '--cwd' || arg === '-C') {
      const value = rawArgs[++i];
      if (!value || !value.trim() || value.startsWith('--')) {
        throw new Error(`${arg} requires a folder path.`);
      }
      cwd = path.resolve(value.trim());
      cwdExplicit = true;
    } else if (arg.startsWith('--cwd=')) {
      const value = arg.slice(6).trim();
      if (!value) throw new Error('Provide a folder path after --cwd=.');
      cwd = path.resolve(value);
      cwdExplicit = true;
    } else {
      cleaned.push(arg);
    }
  }
  return { args: cleaned, cwd, cwdExplicit };
}

export async function main(rawArgs, options = {}) {
  const { args, cwd, cwdExplicit } = extractGlobalCwd(rawArgs, options.cwd ?? process.cwd());
  const log = options.log ?? console.log;
  if (!args.length || args[0] === '--help' || args[0] === '-h') { log(help); return 0; }
  const [command, ...rest] = args;
  if (command === 'init') {
    if (rest.length) throw new Error('Invalid arguments. Use crew init.');
    await initProject(cwd, log); return 0;
  }
  if (command === 'validate') {
    if (rest.length !== 1) throw new Error('Invalid arguments. Use crew validate <task>.');
    log(JSON.stringify(await loadTaskSheet(await taskFile(cwd, rest[0]), { warn: log }), null, 2)); return 0;
  }
  if (command === 'status') {
    if (rest.length > 1 || rest.some(arg => arg.startsWith('-'))) throw new Error('Invalid arguments. Use crew status [run-id].');
    const { state, runDir } = await loadRun(cwd, rest[0]);
    const worktreeLine = state.worktreePath
      ? `\nWorktree: ${state.worktreePath} (${state.worktreeStatus ?? 'active'})`
      : '';
    log(`Run: ${state.runId}\nStatus: ${state.status}${state.stopReason ? ` (${state.stopReason})` : ''}\nRound ${state.round} · Next step: ${state.nextStep}\nElapsed: ${duration(state.elapsedMs)}\nBranch: ${state.branch}${worktreeLine}\nLogs: ${runDir}`);
    const approvalStage = state.approvalStage ?? (state.status === 'waiting_approval' ? 'design' : null);
    log(`Approval stage: ${approvalStage ?? 'none'}`);
    if (state.status === 'waiting_approval') {
      if (approvalStage === 'review') log(`Waiting for review approval. Run crew approve ${state.runId} to accept the verdict and continue, or crew revise ${state.runId} --note "feedback" to request changes.`);
      else log(`Waiting for design approval. Read design.md, then run crew approve ${state.runId} to continue.`);
    }
    for (const round of state.rounds) log(`Round ${round.n}: ${round.verdict ?? 'pending review'} · Files changed: ${round.changedFiles ?? 0} · Checks: ${round.checksPassed == null ? 'not run' : round.checksPassed ? 'passed' : 'failed'}`);
    return 0;
  }
  let runTaskArgs = null;
  if (command === 'run') {
    let taskName = null;
    let isDryRun = false;
    const attachments = [];
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === '--dry-run') isDryRun = true;
      else if (arg === '--attach') {
        const val = rest[++i];
        if (!val || !val.trim() || val.startsWith('--')) throw new Error('--attach requires a file path.');
        attachments.push(val.trim());
      } else if (!arg.startsWith('-') && !taskName) {
        taskName = arg;
      } else {
        throw new Error('Invalid arguments. Use crew run <task> [--attach <path>]... [--dry-run].');
      }
    }
    if (!taskName) throw new Error('Invalid arguments. Use crew run <task> [--attach <path>]... [--dry-run].');
    if (isDryRun) { await dryRun(cwd, taskName, log); return 0; }
    await taskFile(cwd, taskName);
    runTaskArgs = { taskName, ...(attachments.length ? { attachments } : {}) };
  } else if (command === 'doctor') {
    const allowed = new Set(['--live', '--json']);
    if (rest.some(arg => !allowed.has(arg)) || new Set(rest).size !== rest.length) {
      throw new Error('Invalid arguments. Use crew doctor [--live] [--json].');
    }
  } else if (!['ui', 'service', 'config', 'ctl', 'approve', 'revise', 'resume', ...meetingCommands].includes(command)) {
    throw new Error(`Unknown command "${command}". Run crew --help to see available commands.`);
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const shared = { ...options, cwd, cwdExplicit, log, signal: options.signal ?? controller.signal };
    if (command === 'ui') return await uiMain(rest, shared);
    if (command === 'service') {
      const sub = rest[0] || 'status';
      const json = rest.includes('--json');
      if (sub === 'status') {
        const info = await getAutoStartStatus();
        if (json) log(JSON.stringify(info, null, 2));
        else log(info.supported ? `Automatic startup: ${info.enabled ? 'enabled' : 'disabled'}` : 'Automatic startup is unavailable on this system.');
        return 0;
      }
      if (sub === 'install' || sub === 'enable') {
        const info = await setAutoStartEnabled(true);
        if (json) log(JSON.stringify({ ok: true, ...info }, null, 2));
        else log('Crew will start in the background when you sign in to Windows.');
        return 0;
      }
      if (sub === 'uninstall' || sub === 'disable') {
        const info = await setAutoStartEnabled(false);
        if (json) log(JSON.stringify({ ok: true, ...info }, null, 2));
        else log('Automatic startup on Windows is now disabled.');
        return 0;
      }
      throw new Error('Invalid arguments. Use crew service [status|install|uninstall] [--json].');
    }
    if (command === 'config') return await configMain(rest, shared);
    if (command === 'ctl') return await ctlMain(rest, shared);
    if (meetingCommands.includes(command)) return await meetingMain(command, rest, shared);
    if (command === 'doctor') {
      return (await doctor({ ...shared, live: rest.includes('--live'), json: rest.includes('--json') })).exitCode;
    }
    if (command === 'run') return (await runTask({ ...shared, ...runTaskArgs })).exitCode;
    if (command === 'revise') return (await resumeRun({ ...shared, ...reviseOptions(rest), approve: true })).exitCode;
    return (await resumeRun({ ...shared, ...runOptions(rest, command === 'resume'), approve: command === 'approve' })).exitCode;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
