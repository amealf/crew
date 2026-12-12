import path from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import { ask, summarize } from '../meeting.js';
import { normalizeAttachmentInputs, safeServeMime } from '../attachments.js';
import { loadMeetingConfig, parseWorker, resolveParticipantRoster, saveMeetingConfig } from '../meeting-config.js';
import { listMeetings, loadMeeting, meetingEvent, meetingFile, meetingLock, roundProgress, saveMeeting, withMeeting } from '../meeting-log.js';
import { hasIpcOwner } from '../runlog.js';
import { decide, previewDecision, readMeetingDecisions } from '../meeting-decisions.js';
import { httpError, readJsonBody, sendJson } from './http-utils.js';
import { moveToTrash } from './trash.js';

const MAX_INLINE_TEXT_BYTES = 512 * 1024;

function isInsideDir(rootDir, targetFile) {
  const rel = path.relative(rootDir, targetFile);
  return Boolean(rel) && !rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel);
}

async function resolveSafeMeetingFile(meetingDir, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.trim() || path.isAbsolute(relativePath) || relativePath.includes('\0')) {
    throw httpError(400, 'Enter a valid file path.', 'INVALID_PATH');
  }
  const normalized = relativePath.replaceAll('\\', '/');
  if (normalized.split('/').some(seg => seg === '..')) {
    throw httpError(403, 'Choose a file inside the meeting folder.', 'PATH_FORBIDDEN');
  }
  const dirReal = await realpath(meetingDir);
  let resolved;
  try {
    resolved = await meetingFile(dirReal, normalized);
  } catch (error) {
    throw httpError(403, error.message, 'PATH_FORBIDDEN');
  }
  if (!isInsideDir(dirReal, resolved)) {
    throw httpError(403, 'Choose a file inside the meeting folder.', 'PATH_FORBIDDEN');
  }
  return resolved;
}

async function readOptionalText(meetingDir, relativePath) {
  if (!relativePath) return null;
  try {
    const file = await resolveSafeMeetingFile(meetingDir, relativePath);
    const content = await readFile(file, 'utf8');
    if (Buffer.byteLength(content, 'utf8') > MAX_INLINE_TEXT_BYTES) {
      return `${content.slice(0, 120_000)}\n\n[Preview truncated. Open the file for the full text.]`;
    }
    return content;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function throwMeetingHttpError(error) {
  if (error.status) throw error;
  if (error.code === 'MEETING_NOT_FOUND' || error.code === 'INVALID_MEETING_ID') {
    throw httpError(404, 'Meeting not found.', 'MEETING_NOT_FOUND');
  }
  if (error.code === 'EADDRINUSE') {
    throw httpError(409, 'The meeting is in use. Try again when it finishes.', 'MEETING_BUSY');
  }
  throw error;
}

function loadMeetingNotFoundAs404(cwd, id) {
  return loadMeeting(cwd, id).catch(throwMeetingHttpError);
}

export function createMeetingRoutes({ cwd, getCwd, getPreferences, jobs, sse, runtimeOverrides = {} }) {
  const askFn = runtimeOverrides.ask ?? ask;
  const summarizeFn = runtimeOverrides.summarize ?? summarize;
  const resolveCwd = typeof getCwd === 'function' ? getCwd : () => cwd;
  const resolveWebSearch = async (dir, explicit) => {
    if (typeof explicit === 'boolean') return explicit;
    const config = await loadMeetingConfig(dir, undefined, () => {});
    if (typeof config.webSearch === 'boolean') return config.webSearch;
    if (typeof getPreferences === 'function') {
      const prefs = await getPreferences();
      return prefs?.webSearch !== false;
    }
    return true;
  };

  function requireCwd() {
    const active = resolveCwd();
    if (!active) {
      throw httpError(400, 'Choose a folder to start a meeting. A Git repository is optional.', 'NO_PROJECT');
    }
    return active;
  }

  async function viewMeeting(dir, state) {
    const activeJob = dir === resolveCwd() ? jobs.getActiveByTarget(state.meetingId) : null;
    const latest = state.rounds.at(-1);
    if (!activeJob && latest?.status === 'running' && !await hasIpcOwner(dir, `meeting:${state.meetingId}`)) {
      // The CLI may have completed between reading the file and probing its lock.
      state = (await loadMeeting(dir, state.meetingId)).state;
      const round = state.rounds.at(-1);
      if (round?.status === 'running') round.status = 'interrupted';
    }
    return { state, activeJob };
  }

  async function toListItem(dir, item) {
    const { state, activeJob } = await viewMeeting(dir, item.state);
    const latestRound = state.rounds.at(-1);
    return {
      meetingId: state.meetingId,
      title: state.title,
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
      participants: state.participants,
      summarizer: state.summarizer,
      timeoutMinutes: state.timeoutMinutes ?? 15,
      roundCount: state.rounds.length,
      decisionCount: state.decisions.length,
      ...roundProgress(latestRound),
      status: activeJob ? 'running' : (latestRound?.status ?? 'idle'),
      activeJobId: activeJob?.jobId ?? null,
    };
  }

  async function listForDirDetailed(dir) {
    if (!dir) return { meetings: [], corruptMeetings: [] };
    const corruptMeetings = [];
    try {
      const meetings = await listMeetings(dir, {
        onCorrupt: item => corruptMeetings.push(item),
      });
      return { meetings: await Promise.all(meetings.map(item => toListItem(dir, item))), corruptMeetings };
    } catch {
      return { meetings: [], corruptMeetings };
    }
  }

  async function listForDir(dir) {
    return (await listForDirDetailed(dir)).meetings;
  }

  async function handleGetMeetings(_req, res) {
    const activeCwd = resolveCwd();
    if (!activeCwd) return sendJson(res, 200, { meetings: [], corruptMeetings: [] });
    const { meetings, corruptMeetings } = await listForDirDetailed(activeCwd);
    sendJson(res, 200, { meetings, corruptMeetings });
  }

  async function getMeetingDetail(id, query = null) {
    const activeCwd = requireCwd();
    const meeting = await loadMeetingNotFoundAs404(activeCwd, id);
    const { dir } = meeting;
    const { state, activeJob } = await viewMeeting(activeCwd, meeting.state);
    const rawRound = query?.get('round');
    const rawSinceRound = query?.get('sinceRound');
    const exactRound = rawRound && /^\d+$/.test(rawRound) ? Number(rawRound) : null;
    const sinceRound = rawSinceRound && /^\d+$/.test(rawSinceRound) ? Number(rawSinceRound) : null;
    const roundsToLoad = exactRound !== null
      ? state.rounds.filter(round => round.n === exactRound)
      : sinceRound !== null
        ? state.rounds.filter(round => round.n >= sinceRound)
        : state.rounds;
    const roundQuestions = {};
    const roundAnswers = {};
    const roundSummaries = {};
    for (const round of roundsToLoad) {
      roundQuestions[round.n] = (await readOptionalText(dir, round.question)) ?? '';
      roundAnswers[round.n] = {};
      for (const participantId of round.to) {
        const answer = round.answers?.[participantId];
        roundAnswers[round.n][participantId] = answer?.output
          ? await readOptionalText(dir, answer.output)
          : null;
      }
      roundSummaries[round.n] = round.summary?.output
        ? await readOptionalText(dir, round.summary.output)
        : null;
    }
    const entries = state.decisions.length ? await readMeetingDecisions(activeCwd) : [];
    const decisionBlocks = entries.filter(entry => entry.meetingId === state.meetingId);
    return {
      meeting: state,
      roundQuestions,
      roundAnswers,
      roundSummaries,
      decisionBlocks,
      activeJobId: activeJob?.jobId ?? null,
    };
  }

  async function handleGetMeeting(_req, res, id, query = null) {
    sendJson(res, 200, await getMeetingDetail(id, query));
  }

  async function handleGetMeetingFile(_req, res, id, query) {
    const activeCwd = requireCwd();
    const rel = query.get('path');
    const meeting = await loadMeetingNotFoundAs404(activeCwd, id);
    const resolved = await resolveSafeMeetingFile(meeting.dir, rel);
    let content;
    try { content = await readFile(resolved, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') throw httpError(404, `File not found: ${rel}`, 'FILE_NOT_FOUND');
      throw error;
    }
    sendJson(res, 200, { path: rel, content });
  }

  async function handleGetMeetingAttachment(_req, res, id, query) {
    const activeCwd = requireCwd();
    const rel = query.get('path');
    if (typeof rel !== 'string' || !/^rounds\/r\d+\/attachments\/[^/\\]+$/.test(rel.replaceAll('\\', '/'))) {
      throw httpError(400, 'Invalid attachment path.', 'INVALID_PATH');
    }
    const meeting = await loadMeetingNotFoundAs404(activeCwd, id);
    const resolved = await resolveSafeMeetingFile(meeting.dir, rel);
    let buffer;
    try { buffer = await readFile(resolved); }
    catch (error) {
      if (error.code === 'ENOENT') throw httpError(404, `Attachment not found: ${rel}`, 'FILE_NOT_FOUND');
      throw error;
    }
    const mime = safeServeMime(resolved);
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': 'private, max-age=60',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
  }

  async function handleCreateMeeting(req, res) {
    const activeCwd = requireCwd();
    const body = await readJsonBody(req, 40 * 1024 * 1024);
    const question = typeof body.question === 'string' ? body.question : '';
    let attachments = [];
    try { attachments = normalizeAttachmentInputs(body.attachments); }
    catch (error) { throw httpError(400, error.message, 'INVALID_ATTACHMENTS'); }
    if (!question.trim() && !attachments.length) {
      throw httpError(400, 'Enter a question or attach a file.', 'INVALID_QUESTION');
    }
    let withTools;
    if (Array.isArray(body.participants)) {
      if (!body.participants.length) throw httpError(400, 'Choose at least one participant.', 'INVALID_PARTICIPANTS');
      withTools = body.participants.map(item => String(item).trim()).filter(Boolean).join(',');
    } else if (typeof body.withTools === 'string' && body.withTools.trim()) {
      withTools = body.withTools.trim();
    }
    const noSummary = Boolean(body.noSummary);
    const webSearch = await resolveWebSearch(activeCwd, body.webSearch);

    let resolveCreated, rejectCreated;
    const createdPromise = new Promise((resolve, reject) => {
      resolveCreated = resolve;
      rejectCreated = reject;
    });

    let settledBeforeCreate = false;
    const job = jobs.start({
      kind: 'meeting-create',
      lockKey: `meeting-create:${Date.now()}:${Math.random()}`,
      targetId: null,
      runner: async ({ signal, log, setTargetId, setLockKey }) => {
        try {
          return await askFn({
            cwd: activeCwd,
            question,
            ...(attachments.length ? { attachments } : {}),
            withTools,
            noSummary,
            webSearch,
            webMode: true,
            onLogEvent: entry => log(entry),
            signal,
            log,
            notifyFn: runtimeOverrides.notifyFn,
            retryDelayMs: runtimeOverrides.retryDelayMs,
            progressIntervalMs: runtimeOverrides.progressIntervalMs,
            onCreated: meetingId => {
              settledBeforeCreate = true;
              setTargetId(meetingId);
              setLockKey(`meeting:${meetingId}`);
              sse.broadcast('meeting.updated', {
                meetingId, reason: 'created',
                ...(body.fromController === true ? { fromController: true, cwd: activeCwd } : {}),
              });
              resolveCreated(meetingId);
            },
            onUpdate: meetingId => {
              sse.broadcast('meeting.updated', { meetingId, reason: 'progress' });
            },
          });
        } catch (error) {
          if (!settledBeforeCreate) rejectCreated(error);
          throw error;
        } finally {
          if (!settledBeforeCreate) rejectCreated(new Error('Crew could not create the meeting record.'));
        }
      },
    });

    const meetingId = await createdPromise.catch(error => {
      throw httpError(400, error.message, error.code || 'MEETING_CREATE_FAILED', error.details ?? null);
    });
    sendJson(res, 202, { jobId: job.jobId, meetingId, round: 1 });
  }

  async function handleAskFollowUp(req, res, id) {
    const activeCwd = requireCwd();
    const meeting = await loadMeetingNotFoundAs404(activeCwd, id);
    const body = await readJsonBody(req, 40 * 1024 * 1024);
    const question = typeof body.question === 'string' ? body.question : '';
    let attachments = [];
    try { attachments = normalizeAttachmentInputs(body.attachments); }
    catch (error) { throw httpError(400, error.message, 'INVALID_ATTACHMENTS'); }
    if (!question.trim() && !attachments.length) {
      throw httpError(400, 'Enter a follow-up question or attach a file.', 'INVALID_QUESTION');
    }
    const to = typeof body.to === 'string' && body.to.trim() ? body.to.trim() : undefined;
    if (to && !meeting.state.participants.some(member => member.id === to)) {
      throw httpError(400, `Participant ${to} is unavailable.`, 'INVALID_RECIPIENT');
    }
    const previous = meeting.state.rounds.at(-1);
    if (['running', 'interrupted'].includes(previous?.status)) {
      throw httpError(409, 'Retry unfinished answers before asking another question.', 'ROUND_NOT_FINISHED');
    }
    const noSummary = Boolean(body.noSummary);
    const webSearch = await resolveWebSearch(activeCwd, body.webSearch);
    const job = jobs.start({
      kind: 'meeting-ask',
      lockKey: `meeting:${id}`,
      targetId: id,
      busyMessage: 'Wait for this round to finish before asking a follow-up.',
      runner: ({ signal, log }) => askFn({
        cwd: activeCwd,
        meetingId: id,
        question,
        ...(attachments.length ? { attachments } : {}),
        to,
        noSummary,
        webSearch,
        webMode: true,
        onLogEvent: entry => log(entry),
        signal,
        log,
        notifyFn: runtimeOverrides.notifyFn,
        retryDelayMs: runtimeOverrides.retryDelayMs,
        progressIntervalMs: runtimeOverrides.progressIntervalMs,
        onUpdate: meetingId => {
          sse.broadcast('meeting.updated', { meetingId, reason: 'progress' });
        },
      }),
    });
    sendJson(res, 202, { jobId: job.jobId, meetingId: id, round: (previous?.n ?? 0) + 1 });
  }

  async function handleRetryMeeting(_req, res, id) {
    const activeCwd = requireCwd();
    const meeting = await loadMeetingNotFoundAs404(activeCwd, id);
    if (!meeting.state.rounds.length) {
      throw httpError(400, 'There are no rounds to retry.', 'NO_ROUNDS');
    }
    const webSearch = await resolveWebSearch(activeCwd);
    const job = jobs.start({
      kind: 'meeting-retry',
      lockKey: `meeting:${id}`,
      targetId: id,
      busyMessage: 'Wait for this round to finish before retrying.',
      runner: ({ signal, log }) => askFn({
        cwd: activeCwd,
        meetingId: id,
        retry: true,
        webSearch,
        webMode: true,
        onLogEvent: entry => log(entry),
        signal,
        log,
        notifyFn: runtimeOverrides.notifyFn,
        retryDelayMs: runtimeOverrides.retryDelayMs,
        progressIntervalMs: runtimeOverrides.progressIntervalMs,
        onUpdate: meetingId => {
          sse.broadcast('meeting.updated', { meetingId, reason: 'retry' });
        },
      }),
    });
    sendJson(res, 202, { jobId: job.jobId, meetingId: id });
  }

  async function handleSummarizeMeeting(req, res, id) {
    const activeCwd = requireCwd();
    const meeting = await loadMeetingNotFoundAs404(activeCwd, id);
    const body = await readJsonBody(req);
    let by;
    if (typeof body.by === 'string' && body.by.trim()) {
      try { by = parseWorker(body.by.trim(), 'by'); }
      catch (error) { throw httpError(400, error.message, 'INVALID_SUMMARIZER'); }
    }
    const round = meeting.state.rounds.at(-1);
    if (!round?.to.some(memberId => round.answers[memberId]?.status === 'ok')) {
      throw httpError(400, 'The latest round has no answers to summarize.', 'NO_ANSWERS_TO_SUMMARIZE');
    }
    if (round.status === 'running' || round.status === 'interrupted') {
      throw httpError(409, 'Retry unfinished answers first.', 'ROUND_NOT_FINISHED');
    }
    const webSearch = await resolveWebSearch(activeCwd, body.webSearch);
    const job = jobs.start({
      kind: 'meeting-summarize',
      lockKey: `meeting:${id}`,
      targetId: id,
      busyMessage: 'Wait for this round to finish before summarizing.',
      runner: ({ signal, log }) => summarizeFn({
        cwd: activeCwd,
        meetingId: id,
        by,
        webSearch,
        webMode: true,
        onLogEvent: entry => log(entry),
        signal,
        log,
        retryDelayMs: runtimeOverrides.retryDelayMs,
        onUpdate: meetingId => {
          sse.broadcast('meeting.updated', { meetingId, reason: 'summarize' });
        },
      }),
    });
    sendJson(res, 202, { jobId: job.jobId, meetingId: id });
  }

  function parseDecideInput(body) {
    const adopt = typeof body.adopt === 'string' && body.adopt.trim() ? body.adopt.trim() : undefined;
    const text = typeof body.text === 'string' && body.text.trim() ? body.text : undefined;
    if (Boolean(adopt) === Boolean(text)) {
      throw httpError(400, 'Choose a participant response or write your own decision.', 'INVALID_DECIDE_INPUT');
    }
    let title;
    if (body.title !== undefined && body.title !== null) {
      if (typeof body.title !== 'string') throw httpError(400, 'Enter a decision title.', 'INVALID_TITLE');
      if (/[\r\n]/.test(body.title)) throw httpError(400, 'Keep the decision title on one line.', 'INVALID_TITLE');
      if (body.title.trim()) title = body.title.trim();
    }
    const adoptedFrom = typeof body.adoptedFrom === 'string' && body.adoptedFrom.trim()
      ? body.adoptedFrom.trim()
      : undefined;
    const round = body.round !== undefined && body.round !== null && Number.isInteger(Number(body.round)) && Number(body.round) > 0
      ? Number(body.round)
      : undefined;
    return { adopt, text, title, adoptedFrom, round };
  }

  async function handleDecidePreview(req, res, id) {
    const activeCwd = requireCwd();
    await loadMeetingNotFoundAs404(activeCwd, id);
    const body = await readJsonBody(req);
    const input = parseDecideInput(body);
    try {
      const preview = await previewDecision({ cwd: activeCwd, meetingId: id, ...input });
      sendJson(res, 200, preview);
    } catch (error) {
      throw httpError(400, error.message, 'DECIDE_PREVIEW_FAILED');
    }
  }

  async function handleDecideCommit(req, res, id) {
    const activeCwd = requireCwd();
    await loadMeetingNotFoundAs404(activeCwd, id);
    if (jobs.getActiveByTarget(id)) {
      throw httpError(409, 'Wait for the meeting to finish before saving a decision.', 'MEETING_BUSY');
    }
    const body = await readJsonBody(req);
    const input = parseDecideInput(body);
    const logs = [];
    try {
      await decide({
        cwd: activeCwd,
        meetingId: id,
        ...input,
        yes: true,
        webMode: true,
        log: line => logs.push(String(line)),
      });
    } catch (error) {
      if (error.code === 'EADDRINUSE') {
        throw httpError(409, 'Another operation is updating this meeting. Try again.', 'LOCK_CONFLICT');
      }
      throw httpError(400, error.message, 'DECIDE_FAILED');
    }
    const updated = await loadMeeting(activeCwd, id);
    const latestDecision = updated.state.decisions.at(-1) ?? null;
    sse.broadcast('meeting.updated', { meetingId: id, reason: 'decide' });
    sendJson(res, 200, {
      ...(latestDecision ?? {}),
      logs,
      gitCommand: latestDecision ? `git add DECISIONS.md && git commit -m "Add decision ${latestDecision.id}"` : null,
    });
  }

  async function handleGetDecisions(_req, res) {
    const activeCwd = resolveCwd();
    if (!activeCwd) return sendJson(res, 200, { exists: false, raw: '', entries: [] });
    let raw = '';
    let exists = false;
    try {
      raw = await readFile(path.join(activeCwd, 'DECISIONS.md'), 'utf8');
      exists = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const entries = await readMeetingDecisions(activeCwd);
    sendJson(res, 200, { exists, raw, entries });
  }

  async function applyMeetingConfig(activeCwd, body) {
    const list = Array.isArray(body.participants)
      ? body.participants.map(item => String(item).trim()).filter(Boolean)
      : [];
    if (!list.length && (body.participants !== undefined ||
        [body.summarizer, body.timeoutMinutes, body.webSearch].every(value => value === undefined))) {
      throw httpError(400, 'Keep at least one participant.', 'INVALID_PARTICIPANTS');
    }
    let parsedMembers;
    try {
      if (list.length) parsedMembers = list.map((item, idx) => parseWorker(item, `participants[${idx}]`));
    } catch (error) {
      throw httpError(400, error.message, 'INVALID_PARTICIPANTS');
    }
    let summarizerObj;
    if (body.summarizer != null && (typeof body.summarizer !== 'string' || !body.summarizer.trim())) {
      throw httpError(400, 'Choose a summarizer or clear the selection.', 'INVALID_SUMMARIZER');
    }
    if (typeof body.summarizer === 'string' && body.summarizer.trim()) {
      try {
        const s = parseWorker(body.summarizer.trim(), 'summarizer');
        summarizerObj = { tool: s.tool, ...(s.model ? { model: s.model } : {}) };
      } catch (error) {
        throw httpError(400, error.message, 'INVALID_SUMMARIZER');
      }
    }
    const timeoutMinutes = body.timeoutMinutes === undefined ? undefined : Number(body.timeoutMinutes);
    if (timeoutMinutes !== undefined && (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0 || timeoutMinutes * 60_000 > 2 ** 31 - 1)) {
      throw httpError(400, 'Enter a positive timeout in minutes.', 'INVALID_TIMEOUT');
    }
    try {
      return await saveMeetingConfig(activeCwd, {
        participants: parsedMembers,
        summarizer: body.summarizer === null ? null : summarizerObj,
        timeoutMinutes,
        webSearch: body.webSearch,
      });
    } catch (error) {
      if (error.code && error.code !== 'DUPLICATE_PARTICIPANT') throw error;
      throw httpError(400, error.message, error.code ?? 'INVALID_MEETING_CONFIG');
    }
  }

  async function handleSaveMeetingConfig(req, res) {
    const activeCwd = requireCwd();
    const body = await readJsonBody(req);
    const config = await applyMeetingConfig(activeCwd, body);
    sse.broadcast('project.changed', { cwd: activeCwd, projectName: path.basename(activeCwd), reason: 'meeting-config' });
    sendJson(res, 200, { ok: true, path: '.crew/meeting.yaml', config });
  }

  async function handleUpdateMeeting(req, res, id) {
    const activeCwd = requireCwd();
    if (jobs.getActiveByTarget(id)) {
      throw httpError(409, 'Wait for the meeting to finish before renaming it.', 'MEETING_BUSY');
    }
    const body = await readJsonBody(req);
    const rawTitle = typeof body.title === 'string' ? body.title : null;
    if (rawTitle === null || /[\r\n]/.test(rawTitle) || !rawTitle.trim() || Array.from(rawTitle.trim()).length > 120) {
      throw httpError(400, 'Enter a meeting name on one line, up to 120 characters.', 'INVALID_TITLE');
    }
    const nextTitle = rawTitle.trim();
    const updatedState = await withMeeting(activeCwd, id, async meeting => {
      meeting.state.title = nextTitle;
      await saveMeeting(meeting);
      return meeting.state;
    }).catch(throwMeetingHttpError);
    sse.broadcast('meeting.updated', { meetingId: id, reason: 'renamed' });
    sendJson(res, 200, { ok: true, meeting: updatedState });
  }

  async function handleUpdateMeetingParticipants(req, res, id) {
    const activeCwd = requireCwd();
    if (jobs.getActiveByTarget(id)) {
      throw httpError(409, 'Wait for this round to finish before changing participants.', 'MEETING_BUSY');
    }
    const body = await readJsonBody(req);
    let updatedState;
    try {
      updatedState = await withMeeting(activeCwd, id, async meeting => {
        const latest = meeting.state.rounds.at(-1);
        if (latest?.status === 'running') {
          throw httpError(409, 'Wait for this round to finish before changing participants.', 'MEETING_BUSY');
        }
        let nextRoster;
        try {
          nextRoster = resolveParticipantRoster(
            meeting.state.participants,
            meeting.state.participantHistory ?? [],
            body.participants,
            meeting.state.rounds,
          );
        } catch (error) {
          throw httpError(400, error.message, error.code || 'INVALID_PARTICIPANTS');
        }
        meeting.state.participants = nextRoster.participants;
        meeting.state.participantHistory = nextRoster.participantHistory;
        if (typeof body.summarizer === 'string' && body.summarizer.trim()) {
          try {
            const sumWorker = parseWorker(body.summarizer.trim(), 'summarizer');
            meeting.state.summarizer = { tool: sumWorker.tool, model: sumWorker.model };
          } catch (error) {
            throw httpError(400, error.message, 'INVALID_SUMMARIZER');
          }
        }
        await saveMeeting(meeting);
        await meetingEvent(meeting, { event: 'participants_updated', participants: nextRoster.participants });
        return meeting.state;
      });
    } catch (error) {
      throwMeetingHttpError(error);
    }
    sse.broadcast('meeting.updated', { meetingId: id, reason: 'participants' });
    sendJson(res, 200, { ok: true, meeting: updatedState });
  }

  async function handleDeleteMeeting(_req, res, id) {
    const activeCwd = requireCwd();
    if (jobs.getActiveByTarget(id)) {
      throw httpError(409, 'Stop the meeting before moving it to the trash.', 'MEETING_BUSY');
    }
    const release = await meetingLock(activeCwd, id).catch(throwMeetingHttpError);
    try {
      const meeting = await loadMeetingNotFoundAs404(activeCwd, id);
      await moveToTrash(meeting.dir);
    } finally { await release(); }
    sse.broadcast('meeting.updated', { meetingId: id, reason: 'deleted' });
    sendJson(res, 200, { ok: true, deleted: id });
  }

  return {
    applyMeetingConfig,
    listForDir,
    listForDirDetailed,
    getMeetingDetail,
    handleGetMeetings,
    handleGetMeeting,
    handleGetMeetingFile,
    handleGetMeetingAttachment,
    handleCreateMeeting,
    handleAskFollowUp,
    handleRetryMeeting,
    handleSummarizeMeeting,
    handleDecidePreview,
    handleDecideCommit,
    handleGetDecisions,
    handleSaveMeetingConfig,
    handleUpdateMeeting,
    handleUpdateMeetingParticipants,
    handleDeleteMeeting,
  };
}
