import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createStateStore } from './ui/state-store.js';
import { roundProgress } from './meeting-log.js';

function parseInstanceConnection(info) {
  if (!info || typeof info.url !== 'string') return null;
  let parsed;
  try { parsed = new URL(info.url); } catch { return null; }
  const token = parsed.searchParams.get('token');
  if (!token) return null;
  return {
    pid: info.pid,
    port: info.port,
    origin: `${parsed.protocol}//${parsed.host}`,
    url: info.url,
    token,
    startedAt: info.startedAt ?? null,
  };
}

async function connectUiServer(stateDir) {
  const store = createStateStore(stateDir);
  const info = await store.readInstance();
  const conn = parseInstanceConnection(info);
  if (!conn) {
    throw new Error('The local Crew workbench is offline. Open the Crew desktop shortcut or run crew ui --launcher.');
  }
  try {
    const res = await fetch(`${conn.origin}/api/health`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch {
    throw new Error(`The local Crew workbench on port ${conn.port} is not responding. Restart Crew.`);
  }
  return conn;
}

async function apiRequest(conn, pathname, { method = 'GET', body } = {}) {
  const res = await fetch(`${conn.origin}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${conn.token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const msg = data?.error || `Request failed (HTTP ${res.status})`;
    const err = new Error(msg);
    err.code = data?.code || `HTTP_${res.status}`;
    err.status = res.status;
    throw err;
  }
  return data;
}

function formatSpec(worker) {
  if (!worker?.tool) return '';
  return worker.model ? `${worker.tool}:${worker.model}` : worker.tool;
}

async function ensureTargetProject(conn, targetCwd) {
  const meta = await apiRequest(conn, '/api/meta');
  const resolved = path.resolve(targetCwd);
  const same = meta.cwd && (
    process.platform === 'win32'
      ? path.resolve(meta.cwd).toLowerCase() === resolved.toLowerCase()
      : path.resolve(meta.cwd) === resolved
  );
  if (same) return meta;
  return await apiRequest(conn, '/api/project/select', {
    method: 'POST',
    body: { path: resolved, allowNonGit: true },
  });
}

async function waitForMeetingRound(conn, meetingId, targetRound, { jobId = null, timeoutMs = 15 * 60_000, signal } = {}) {
  const deadline = Date.now() + timeoutMs;
  if (jobId) {
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error('Stopped waiting for the meeting results.');
      let job = null;
      try {
        const res = await apiRequest(conn, `/api/jobs/${encodeURIComponent(jobId)}`);
        job = res?.job ?? null;
      } catch (err) {
        if (err.status === 404) break;
        throw err;
      }
      if (!job || job.status !== 'running') break;
      await delay(500, undefined, { signal }).catch(() => {});
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for meeting ${meetingId}. Check its progress in the workbench.`);
    }
  }
  const roundQuery = Number.isInteger(targetRound) && targetRound > 0 ? `?round=${targetRound}` : '';
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('Stopped waiting for the meeting results.');
    const detail = await apiRequest(conn, `/api/meetings/${encodeURIComponent(meetingId)}${roundQuery}`);
    const round = targetRound
      ? detail.meeting.rounds.find(r => r.n === targetRound)
      : detail.meeting.rounds.at(-1);
    if (round && round.status !== 'running' && !detail.activeJobId) {
      return { detail, round };
    }
    await delay(1000, undefined, { signal }).catch(() => {});
  }
  throw new Error(`Timed out waiting for meeting ${meetingId}. Check its progress in the workbench.`);
}

export async function ctlMain(args, options = {}) {
  const log = options.log ?? console.log;
  const sub = args[0];
  const rest = args.slice(1);
  if (!sub || sub === '--help' || sub === '-h') {
    log(`crew ctl — Control the running Crew workbench. Changes appear in the browser immediately.

Usage
  crew ctl status [--show-url] [--json]
  crew ctl open <folder> [--json]
  crew ctl config [--meeting ...] [--summarizer ...] [--designer ...] [--builder ...] [--reviewer ...] [--use-recommended | --use-cli-defaults] [--json]
  crew ctl ask "question" [--cwd <folder>] [--attach <path>]... [--with <models>] [--meeting <id>] [--to <participant>] [--no-summary] [--web-search | --no-web-search] [--wait] [--timeout <seconds>] [--json]
  crew ctl meetings [--json]
  crew ctl runs [--json]
  crew ctl decide <meeting-id> (--adopt <participant> | --text "decision") [--title "title"] [--round <number>] [--json]
  crew ctl approve [run-id] [--json]
  crew ctl revise [run-id] --note "feedback" [--json]

With --wait, a partial meeting returns the available answers and exits with code 1.`);
    return 0;
  }

  const conn = await connectUiServer(options.stateDir);

  if (sub === 'status') {
    let json = false;
    let showUrl = false;
    for (const arg of rest) {
      if (arg === '--json') json = true;
      else if (arg === '--show-url') showUrl = true;
      else throw new Error(`Invalid argument "${arg}".`);
    }
    const meta = await apiRequest(conn, '/api/meta');
    const payload = {
      ok: true,
      running: true,
      pid: conn.pid,
      port: conn.port,
      ...(showUrl ? { url: conn.url } : {}),
      project: meta.hasProject
        ? {
            cwd: meta.cwd,
            name: meta.projectName,
            isGitRepo: Boolean(meta.isGitRepo),
            branch: meta.branch,
            hasCrewDir: meta.hasCrewDir,
          }
        : null,
      activeJobs: meta.activeJobs ?? [],
    };
    if (json) {
      log(JSON.stringify(payload, null, 2));
      return 0;
    }
    log(`Crew is running on port ${conn.port} (PID ${conn.pid}).`);
    if (showUrl) log(`URL: ${conn.url}`);
    if (payload.project) {
      log(`Folder: ${payload.project.cwd}${payload.project.branch ? ` (branch ${payload.project.branch})` : ' (non-Git folder, read-only meetings only)'}`);
    } else {
      log('No folder selected.');
    }
    log(`Active jobs: ${payload.activeJobs.length}`);
    return 0;
  }

  if (sub === 'open') {
    let targetPath = null;
    let json = false;
    for (const arg of rest) {
      if (arg === '--json') json = true;
      else if (!arg.startsWith('-') && !targetPath) targetPath = arg;
      else throw new Error(`Invalid argument "${arg}". Use crew ctl open <folder> [--json]`);
    }
    if (!targetPath) throw new Error('Specify a folder to open, for example crew ctl open "D:\\my-project".');
    const meta = await apiRequest(conn, '/api/project/select', {
      method: 'POST',
      body: { path: path.resolve(targetPath), allowNonGit: true },
    });
    if (json) {
      log(JSON.stringify({ ok: true, meta }, null, 2));
      return 0;
    }
    log(`Opened ${meta.cwd}${meta.isGitRepo === false ? ' (non-Git folder, read-only meetings only)' : meta.branch ? ` (branch ${meta.branch})` : ''}`);
    return 0;
  }

  if (sub === 'config') {
    let json = false;
    let useRecommended = false;
    let useCliDefaults = false;
    let meeting;
    let summarizer;
    let designer;
    let builder;
    let reviewer;
    const valueMap = {
      '--meeting': v => { meeting = v; },
      '--summarizer': v => { summarizer = v; },
      '--designer': v => { designer = v; },
      '--builder': v => { builder = v; },
      '--reviewer': v => { reviewer = v; },
    };
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === '--json') json = true;
      else if (arg === '--use-recommended') useRecommended = true;
      else if (arg === '--use-cli-defaults') useCliDefaults = true;
      else if (Object.hasOwn(valueMap, arg)) {
        const val = rest[++i];
        if (!val || !val.trim() || val.startsWith('--')) throw new Error(`${arg} requires a nonempty value.`);
        valueMap[arg](val.trim());
      } else {
        throw new Error(`Invalid argument "${arg}".`);
      }
    }
    if (useRecommended && useCliDefaults) {
      throw new Error('Choose either --use-recommended or --use-cli-defaults.');
    }
    if (options.cwdExplicit) {
      await ensureTargetProject(conn, options.cwd);
    }
    const current = await apiRequest(conn, '/api/config/defaults');
    const hasChanges = Boolean(
      useRecommended || useCliDefaults || meeting || summarizer || designer || builder || reviewer,
    );
    let result = current;
    if (hasChanges) {
      const body = {};
      if (useRecommended) {
        body.participants = (current.recommendedPreset?.participants ?? []).map(formatSpec);
        const rr = current.recommendedPreset?.relayRoles;
        if (rr) {
          body.relayRoles = {
            designer: formatSpec(rr.designer),
            builder: formatSpec(rr.builder),
            reviewer: formatSpec(rr.reviewer),
          };
        }
      } else if (useCliDefaults) {
        const installed = (current.tools ?? []).filter(t => t.installed).map(t => t.tool);
        const coreInstalled = installed.filter(t => t !== 'grok');
        const list = coreInstalled.length
          ? coreInstalled
          : installed.length
            ? installed
            : ['claude', 'agy', 'codex'];
        const pick = pref => pref.find(t => list.includes(t)) ?? list[0];
        body.participants = list;
        body.relayRoles = {
          designer: pick(['claude', 'agy', 'codex']),
          builder: pick(['codex', 'claude', 'agy']),
          reviewer: pick(['codex', 'claude', 'agy']),
        };
      }
      if (meeting) {
        body.participants = meeting.split(',').map(s => s.trim()).filter(Boolean);
      }
      if (summarizer) body.summarizer = summarizer;
      if (designer || builder || reviewer) {
        const base = body.relayRoles ?? {
          designer: formatSpec(current.relayRoles?.designer ?? current.recommendedPreset?.relayRoles?.designer),
          builder: formatSpec(current.relayRoles?.builder ?? current.recommendedPreset?.relayRoles?.builder),
          reviewer: formatSpec(current.relayRoles?.reviewer ?? current.recommendedPreset?.relayRoles?.reviewer),
        };
        body.relayRoles = {
          designer: designer ?? base.designer,
          builder: builder ?? base.builder,
          reviewer: reviewer ?? base.reviewer,
        };
      }
      result = await apiRequest(conn, '/api/config/defaults', { method: 'POST', body });
    }
    if (json) {
      log(JSON.stringify(result, null, 2));
      return 0;
    }
    const members = result.meetingConfig?.participants ?? [];
    const rr = result.relayRoles;
    log(`Default meeting models: ${members.map(formatSpec).join(', ') || '(none)'}`);
    if (rr) {
      log(`Default relay roles: Designer ${formatSpec(rr.designer)} · Builder ${formatSpec(rr.builder)} · Reviewer ${formatSpec(rr.reviewer)}`);
    }
    if (hasChanges) log('Project defaults updated in the workbench.');
    return 0;
  }

  if (sub === 'ask') {
    let question = null;
    let withTools;
    let meetingId;
    let to;
    let noSummary = false;
    let webSearch;
    let wait = false;
    let json = false;
    let timeoutSec = 900;
    const attachments = [];
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (!arg.startsWith('-') && question === null) { question = arg; continue; }
      if (arg === '--no-summary') noSummary = true;
      else if (arg === '--web-search') webSearch = true;
      else if (arg === '--no-web-search') webSearch = false;
      else if (arg === '--wait') wait = true;
      else if (arg === '--json') json = true;
      else if (arg === '--with') withTools = rest[++i];
      else if (arg === '--meeting') meetingId = rest[++i];
      else if (arg === '--to') to = rest[++i];
      else if (arg === '--attach') {
        const val = rest[++i];
        if (!val || !val.trim() || val.startsWith('--')) throw new Error('Specify a file path with --attach.');
        attachments.push({ path: path.resolve(val.trim()) });
      }
      else if (arg === '--timeout') timeoutSec = Number(rest[++i]);
      else throw new Error(`Invalid argument "${arg}".`);
    }
    if ((!question || !question.trim()) && attachments.length === 0) {
      throw new Error('Enter a question or attach a file with --attach.');
    }
    if (options.cwdExplicit) {
      await ensureTargetProject(conn, options.cwd);
    }
    let started;
    let expectedRound = 1;
    if (meetingId) {
      started = await apiRequest(conn, `/api/meetings/${encodeURIComponent(meetingId)}/ask`, {
        method: 'POST',
        body: {
          question: question ?? '',
          ...(to ? { to } : {}),
          ...(attachments.length ? { attachments } : {}),
          ...(typeof webSearch === 'boolean' ? { webSearch } : {}),
          noSummary,
        },
      });
      expectedRound = Number.isInteger(started.round) && started.round > 0 ? started.round : null;
    } else {
      let participants = withTools
        ? withTools.split(',').map(s => s.trim()).filter(Boolean)
        : undefined;
      if (!participants) {
        const defaults = await apiRequest(conn, '/api/config/defaults');
        if (defaults.meetingConfigError) throw new Error(defaults.meetingConfigError);
        if (defaults.projectConfigMtimes?.meetingYamlMs == null) {
          const installed = new Set(defaults.tools.filter(t => t.installed && t.tool !== 'mock').map(t => t.tool));
          participants = defaults.recommendedPreset.participants.map(p => p.tool).filter(tool => installed.has(tool));
          if (!participants.length) throw new Error('No local agent detected. Open Setup Wizard or specify --with.');
        }
      }
      started = await apiRequest(conn, '/api/meetings', {
        method: 'POST',
        body: {
          question: question ?? '',
          fromController: true,
          ...(participants ? { participants } : {}),
          ...(attachments.length ? { attachments } : {}),
          ...(typeof webSearch === 'boolean' ? { webSearch } : {}),
          noSummary,
        },
      });
      expectedRound = Number.isInteger(started.round) && started.round > 0 ? started.round : 1;
    }
    if (!wait) {
      if (json) log(JSON.stringify({ ok: true, ...started }, null, 2));
      else log(`Started meeting ${started.meetingId} (job ${started.jobId}). Follow responses in the workbench.`);
      return 0;
    }
    const { detail, round } = await waitForMeetingRound(conn, started.meetingId, expectedRound, {
      jobId: started.jobId ?? null,
      timeoutMs: (Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec : 900) * 1000,
      signal: options.signal,
    });
    const progress = roundProgress(round);
    const payload = {
      ...progress,
      ok: round.status === 'done' && !progress.partial,
      meetingId: started.meetingId,
      round: round.n,
      status: progress.partial ? 'partial' : round.status,
      question: detail.roundQuestions?.[round.n] ?? question,
      answers: detail.roundAnswers?.[round.n] ?? {},
      answerStates: round.answers ?? {},
      summary: detail.roundSummaries?.[round.n] ?? null,
    };
    if (json) {
      log(JSON.stringify(payload, null, 2));
      return payload.ok ? 0 : 1;
    }
    log(`Meeting ${payload.meetingId} · Round ${payload.round} · ${payload.status}`);
    if (progress.partial) {
      log(`${progress.answeredCount} of ${progress.participantCount} participants answered.`);
      if (!round.noSummary && progress.summaryStatus !== 'ok') log('The requested summary is unavailable.');
    }
    for (const [id, text] of Object.entries(payload.answers)) {
      const st = payload.answerStates[id]?.status ?? 'unknown';
      log(`\n[${id} · ${st}]\n${text ?? payload.answerStates[id]?.error ?? '(no response)'}`);
    }
    if (payload.summary) log(`\n[Summary]\n${payload.summary}`);
    return payload.ok ? 0 : 1;
  }

  if (sub === 'meetings' || sub === 'runs') {
    const json = rest.includes('--json');
    if (rest.some(a => a !== '--json')) throw new Error(`Invalid argument. Use crew ctl ${sub} [--json].`);
    if (options.cwdExplicit) await ensureTargetProject(conn, options.cwd);
    const data = await apiRequest(conn, `/api/${sub}`);
    if (json) {
      log(JSON.stringify(data, null, 2));
      return 0;
    }
    const list = data[sub] ?? [];
    if (!list.length) {
      log(sub === 'meetings' ? 'No meetings in this folder.' : 'No relay runs in this folder.');
      return 0;
    }
    for (const item of list) {
      if (sub === 'meetings') log(`${item.meetingId} · ${item.title} · Rounds: ${item.roundCount} · ${item.partial ? 'partial' : item.status}`);
      else log(`${item.runId} · ${item.title || item.task} · ${item.status} · Round ${item.round}`);
    }
    return 0;
  }

  if (sub === 'decide') {
    let meetingId = null;
    let adopt;
    let text;
    let title;
    let round;
    let json = false;
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (!arg.startsWith('-') && !meetingId) { meetingId = arg; continue; }
      if (arg === '--json') json = true;
      else if (arg === '--adopt') adopt = rest[++i];
      else if (arg === '--text') text = rest[++i];
      else if (arg === '--title') title = rest[++i];
      else if (arg === '--round') round = Number(rest[++i]);
      else throw new Error(`Invalid argument "${arg}".`);
    }
    if (!meetingId) throw new Error('Specify a meeting ID.');
    if (Boolean(adopt) === Boolean(text)) throw new Error('Choose either --adopt or --text.');
    if (options.cwdExplicit) await ensureTargetProject(conn, options.cwd);
    const res = await apiRequest(conn, `/api/meetings/${encodeURIComponent(meetingId)}/decide`, {
      method: 'POST',
      body: {
        ...(adopt ? { adopt } : {}),
        ...(text ? { text } : {}),
        ...(title ? { title } : {}),
        ...(Number.isInteger(round) ? { round } : {}),
      },
    });
    if (json) log(JSON.stringify(res, null, 2));
    else log(`Saved decision ${res.id} (${res.title}) to DECISIONS.md.`);
    return 0;
  }

  if (sub === 'approve' || sub === 'revise') {
    let runId = null;
    let note;
    let json = false;
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (!arg.startsWith('-') && !runId) { runId = arg; continue; }
      if (arg === '--json') json = true;
      else if (sub === 'revise' && arg === '--note') note = rest[++i];
      else throw new Error(`Invalid argument "${arg}".`);
    }
    if (sub === 'revise' && (!note || !note.trim())) throw new Error('Provide feedback with crew ctl revise --note "feedback".');
    if (options.cwdExplicit) await ensureTargetProject(conn, options.cwd);
    if (!runId) {
      const runsRes = await apiRequest(conn, '/api/runs');
      runId = runsRes.runs?.[0]?.runId;
      if (!runId) throw new Error('No relay runs in this project.');
    }
    const res = await apiRequest(conn, `/api/runs/${encodeURIComponent(runId)}/${sub}`, {
      method: 'POST',
      body: sub === 'revise' ? { note: note.trim() } : {},
    });
    if (json) log(JSON.stringify({ ok: true, ...res }, null, 2));
    else log(sub === 'approve' ? `Approved and resumed relay ${runId}.` : `Sent relay ${runId} back for revision with your feedback.`);
    return 0;
  }

  throw new Error(`Unknown subcommand "${sub}". Run crew ctl --help for usage.`);
}
