import path from 'node:path';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { getAdapter } from './adapters/index.js';
import {
  collectImagePaths,
  formatAttachmentsForPrompt,
  materializeAttachments,
  normalizeAttachmentInputs,
} from './attachments.js';
import { projectPath } from './paths.js';
import { renderPrompt } from './prompts.js';
import { notify } from './notify.js';
import { atomicText } from './runlog.js';
import { loadMeetingConfig } from './meeting-config.js';
import { createMeeting, meetingEvent, meetingFile, meetingLock, roundProgress, saveMeeting, withMeeting } from './meeting-log.js';
import { createStateStore } from './ui/state-store.js';

async function resolveDefaultWebSearch(cwd, explicit) {
  if (typeof explicit === 'boolean') return explicit;
  try {
    const cfg = await loadMeetingConfig(cwd, undefined, () => {});
    if (typeof cfg.webSearch === 'boolean') return cfg.webSearch;
  } catch { /* ignore malformed/missing meeting config fallback */ }
  try {
    const prefs = await createStateStore().loadPreferences();
    return prefs.webSearch !== false;
  } catch {
    return true;
  }
}

const interrupted = { status: 'interrupted', output: null, durationMs: 0, error: 'The meeting was interrupted.' };
const pending = { status: 'pending', output: null, durationMs: null, error: null };
const historyLimit = 60_000;
const answerStatusText = {
  ok: 'answered',
  failed: 'failed to answer',
  timeout: 'timed out',
  quota: 'reached the usage limit',
  auth_blocked: 'was denied access',
  interrupted: 'was interrupted',
};
const readRecord = async (meeting, relative) => readFile(await meetingFile(meeting.dir, relative), 'utf8');
const projectRelative = (cwd, file) => path.relative(cwd, file).split(path.sep).join('/');
const findParticipant = (state, id) =>
  state.participants.find(member => member.id === id)
  ?? state.participantHistory?.find(member => member.id === id);

function progressDuration(ms) {
  const seconds = Math.floor(ms / 1000);
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m`;
  return `${seconds}s`;
}

function answerProgress(id, { status, durationMs }) {
  return `${status === 'ok' ? '✓' : '✗'} ${id} ${answerStatusText[status]} (${progressDuration(durationMs)})`;
}

async function decisionsPath(cwd) {
  const file = await projectPath(cwd, 'DECISIONS.md');
  try { await stat(file); return file; }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
}

export async function participantHistory(meeting, roundNo, id, cwd, questionCache = new Map()) {
  const rounds = meeting.state.rounds.filter(round => round.n < roundNo && round.to.includes(id));
  if (!rounds.length) return '';

  const getQuestion = round => {
    if (!questionCache.has(round.n)) {
      questionCache.set(
        round.n,
        (async () => {
          const text = await readRecord(meeting, round.question);
          const attLines = Array.isArray(round.attachments) && round.attachments.length
            ? `\nAttachments\n${formatAttachmentsForPrompt(round.attachments, item => projectRelative(cwd, path.join(meeting.dir, item.path)))}`
            : '';
          return `### Round ${round.n}\nQuestion\n${text}${attLines}`;
        })(),
      );
    }
    return questionCache.get(round.n);
  };

  const getAnswer = async round => {
    const output = round.answers[id]?.output;
    return round.answers[id]?.status === 'ok' && output
      ? `\nAnswer\n${await readRecord(meeting, output)}`
      : '';
  };

  const questions = await Promise.all(rounds.map(getQuestion));
  if (rounds.length <= 2) {
    const answers = await Promise.all(rounds.map(getAnswer));
    return rounds.map((_, idx) => questions[idx] + answers[idx]).join('\n\n');
  }

  const lastIdx = rounds.length - 1;
  const answers = new Array(rounds.length).fill(null);
  const [firstAnswer, lastAnswer] = await Promise.all([getAnswer(rounds[0]), getAnswer(rounds[lastIdx])]);
  answers[0] = firstAnswer;
  answers[lastIdx] = lastAnswer;

  const allQuestionsLen = questions.reduce((sum, q) => sum + q.length, 0) + 2 * (rounds.length - 1);
  const record = projectRelative(cwd, await meetingFile(meeting.dir, 'meeting.json'));
  const noticeFor = cut => `Answers from rounds ${rounds[1].n}–${rounds[cut - 1].n} were omitted. See the full record at ${record}.`;

  let suffixAnswersLen = lastAnswer.length;
  let bestCut = lastIdx;
  let allFit = false;

  if (allQuestionsLen + firstAnswer.length + suffixAnswersLen <= historyLimit) {
    for (let i = lastIdx - 1; i >= 1; i -= 1) {
      answers[i] = await getAnswer(rounds[i]);
      suffixAnswersLen += answers[i].length;
      const withoutNoticeLen = allQuestionsLen + firstAnswer.length + suffixAnswersLen;
      if (withoutNoticeLen > historyLimit) break;
      if (i === 1) {
        allFit = true;
      } else if (withoutNoticeLen + 2 + noticeFor(i).length <= historyLimit) {
        bestCut = i;
      }
    }
  }

  if (allFit) {
    return rounds.map((_, idx) => questions[idx] + answers[idx]).join('\n\n');
  }

  return [
    questions[0] + answers[0],
    noticeFor(bestCut),
    ...questions.slice(1, bestCut),
    ...rounds.slice(bestCut).map((_, off) => questions[bestCut + off] + answers[bestCut + off]),
  ].join('\n\n');
}

async function attemptDirectory(meeting, base) {
  const directory = await meetingFile(meeting.dir, base);
  try { await mkdir(directory); return base; }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  for (let i = 2; ; i += 1) {
    const relative = `${base}/attempt-${i}`;
    try { await mkdir(await meetingFile(meeting.dir, relative)); return relative; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
}

async function callWorker(meeting, round, member, base, prompt, { cwd, signal, retryDelayMs = 30_000, images = [], webSearch = true }, onRetry) {
  let answer = interrupted;
  for (let attempt = 1; attempt <= 2 && !signal?.aborted; attempt += 1) {
    const relative = await attemptDirectory(meeting, base);
    const stepDir = await meetingFile(meeting.dir, relative);
    if (signal?.aborted) return interrupted;
    const startedAt = performance.now();
    let result;
    try {
      result = await getAdapter(member.tool).run({
        prompt, model: member.model, mode: 'read', cwd, stepDir, signal,
        webSearch: webSearch !== false,
        ...(images.length ? { images } : {}),
        timeoutMs: (meeting.state.timeoutMinutes ?? 15) * 60_000,
      });
    } catch (error) {
      result = { error: error.message, durationMs: Math.round(performance.now() - startedAt) };
    }
    const status = result.ok ? 'ok'
      : result.interrupted || signal?.aborted ? 'interrupted'
      : result.authBlocked || result.authRequired ? 'auth_blocked'
      : result.quotaHit ? 'quota'
      : result.timedOut ? 'timeout'
      : 'failed';
    answer = { status, output: status === 'ok' ? `${relative}/output.md` : null,
      durationMs: result.durationMs, error: result.error ?? null };
    await meetingEvent(meeting, { round: round.n, step: member.id ?? 'summary', attempt, directory: relative, ...answer });
    if (status !== 'failed' && status !== 'timeout') break;
    if (attempt === 1) {
      if (!signal?.aborted) onRetry?.(answer, retryDelayMs);
      try { await delay(retryDelayMs, undefined, { signal }); }
      catch (error) { if (!signal?.aborted) throw error; }
    }
  }
  return signal?.aborted && !['ok', 'quota', 'auth_blocked'].includes(answer.status)
    ? { ...answer, ...interrupted, durationMs: answer.durationMs } : answer;
}

async function resolveRoundAttachments(meeting, round, cwd) {
  const list = Array.isArray(round.attachments) ? round.attachments : [];
  if (!list.length) return { text: '', images: [] };
  const resolvedPaths = new Map();
  for (const item of list) {
    const abs = await meetingFile(meeting.dir, item.path);
    resolvedPaths.set(item, abs);
  }
  const text = formatAttachmentsForPrompt(list, item => projectRelative(cwd, resolvedPaths.get(item)));
  const images = collectImagePaths(list, item => resolvedPaths.get(item));
  return { text, images };
}

async function runSummary(meeting, round, by, options) {
  const { cwd } = options;
  const answerPaths = await Promise.all(round.to.map(async id => {
    const answer = round.answers[id];
    if (answer.status !== 'ok') return `- ${id} did not answer this round (${answer.status})`;
    const { tool, model } = findParticipant(meeting.state, id) ?? { id, tool: id, model: null };
    const file = projectRelative(cwd, await meetingFile(meeting.dir, answer.output));
    return `- ${id} (${tool} ${model ?? 'default'}) ${file}`;
  }));
  const att = await resolveRoundAttachments(meeting, round, cwd);
  const prompt = await renderPrompt('summarizer', { cwd, question: await readRecord(meeting, round.question),
    attachments: att.text, decisions: await decisionsPath(cwd), answer_paths: answerPaths });
  const result = await callWorker(meeting, round, by, `rounds/r${round.n}/summary`, prompt, { ...options, images: att.images });
  if (result.status === 'ok') {
    const output = `rounds/r${round.n}/summary.md`;
    await atomicText(await meetingFile(meeting.dir, output), await readRecord(meeting, result.output));
    round.summary = { ...result, output, by };
    delete round.summaryRetryError;
    return true;
  }
  if (round.summary?.status === 'ok' && round.summary.output) {
    round.summaryRetryError = {
      status: result.status,
      error: result.error ?? null,
      durationMs: result.durationMs ?? null,
      by,
      at: new Date().toISOString(),
    };
  } else {
    round.summary = { ...result, output: null, by };
  }
  return false;
}

export async function printRound(meeting, round, log) {
  log(`Round ${round.n} (${roundProgress(round).partial ? 'partial' : round.status})\n${await readRecord(meeting, round.question)}`);
  for (const id of round.to) {
    const answer = round.answers[id];
    const text = answer.status === 'ok' ? await readRecord(meeting, answer.output) : answer.error ?? 'Awaiting response';
    log(`\n${id} (${answer.status})\n${text}`);
  }
  if (round.summary?.status === 'ok') log(`\nSummary\n${await readRecord(meeting, round.summary.output)}`);
  else if (round.summary) log(`\nSummary (${round.summary.status}): ${round.summary.error ?? ''}`);
}

async function runRound(meeting, round, recipients, options) {
  const { cwd, log, onLogEvent, webMode = false, signal, notifyFn = notify, progressIntervalMs = 60_000, onUpdate } = options;
  const emit = (event, vars, line) => {
    if (onLogEvent) onLogEvent({ event, vars, line });
    else log(line);
  };
  const persist = async () => {
    await saveMeeting(meeting);
    await onUpdate?.(meeting.state.meetingId, meeting.state);
  };
  round.status = 'running';
  for (const id of recipients) round.answers[id] = { ...pending };
  await persist();
  const question = await readRecord(meeting, round.question);
  const decisions = await decisionsPath(cwd);
  const att = await resolveRoundAttachments(meeting, round, cwd);
  const questionCache = new Map();
  const inputs = await Promise.all(recipients.map(async id => {
    const member = findParticipant(meeting.state, id) ?? { id, tool: id, model: null };
    const history = await participantHistory(meeting, round.n, id, cwd, questionCache);
    const prompt = await renderPrompt('participant', { cwd, question, attachments: att.text, decisions, history });
    return { id, member, prompt };
  }));
  emit('meeting.round_start', { meetingId: meeting.state.meetingId, round: round.n }, `Meeting ${meeting.state.meetingId} · Round ${round.n}`);
  const startedAt = performance.now();
  let summarizing = null;
  const heartbeat = setInterval(() => {
    if (signal?.aborted) return;
    if (summarizing) {
      emit(
        'meeting.waiting_summary',
        { tool: summarizing, elapsedMs: Math.round(performance.now() - startedAt) },
        `Waiting for ${summarizing} to summarize (${progressDuration(performance.now() - startedAt)} elapsed)`,
      );
      return;
    }
    const waiting = recipients.filter(id => round.answers[id].status === 'pending');
    if (waiting.length) {
      emit(
        'meeting.waiting',
        { ids: waiting, elapsedMs: Math.round(performance.now() - startedAt) },
        `Waiting for ${waiting.join(', ')} (${progressDuration(performance.now() - startedAt)} elapsed)`,
      );
    }
  }, progressIntervalMs);
  let firstSuccess;
  try {
    // Keep different providers and mock workers parallel, while serializing
    // multiple participants that share the same real CLI provider/account.
    const laneMap = new Map();
    for (const item of inputs) {
      const key = item.member.tool === 'mock' ? `mock:${item.id}` : item.member.tool;
      if (!laneMap.has(key)) laneMap.set(key, []);
      laneMap.get(key).push(item);
    }
    const settled = await Promise.allSettled([...laneMap.values()].map(async lane => {
      for (const { id, member, prompt } of lane) {
        if (!signal?.aborted) {
          emit('meeting.participant_start', { id, tool: member.tool, model: member.model ?? null }, `· ${id} is responding…`);
        }
        const answer = await callWorker(meeting, round, member, `rounds/r${round.n}/${id}`, prompt, { ...options, images: att.images },
          (attempt, retryMs) => emit(
            'meeting.participant_retry',
            { id, status: attempt.status, durationMs: attempt.durationMs, retryMs },
            `${answerProgress(id, attempt)} · ${retryMs > 0 ? `Retrying in ${progressDuration(retryMs)}` : 'Retrying now'}`,
          ));
        round.answers[id] = answer;
        await persist();
        emit(
          'meeting.participant_done',
          { id, status: answer.status, durationMs: answer.durationMs ?? 0 },
          answerProgress(id, answer),
        );
      }
    }));
    const failed = settled.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    firstSuccess = round.to.find(id => round.answers[id].status === 'ok');
    if (!signal?.aborted && firstSuccess && !round.noSummary && round.summary?.status !== 'ok') {
      const by = meeting.state.summarizer;
      summarizing = by.tool;
      emit('meeting.summary_start', { tool: by.tool, model: by.model ?? null }, `· ${by.tool} is writing the summary…`);
      try { await runSummary(meeting, round, by, options); }
      finally {
        summarizing = null;
        round.status = signal?.aborted ? 'interrupted' : 'done';
        await persist();
      }
    } else {
      round.status = signal?.aborted ? 'interrupted' : firstSuccess ? 'done' : 'failed';
      await persist();
    }
  } finally {
    clearInterval(heartbeat);
  }
  await meetingEvent(meeting, { round: round.n, status: round.status });
  if (!webMode) {
    await printRound(meeting, round, log);
    if (round.status === 'interrupted') {
      log(`Round interrupted. Retry with crew ask --retry ${meeting.state.meetingId}`);
      return 2;
    }
    if (firstSuccess) log(`Preview this response as a decision with crew decide ${meeting.state.meetingId} --adopt ${firstSuccess}`);
    else log(`No responses received. Check the logs, then run crew ask --retry ${meeting.state.meetingId}`);
  } else {
    const status = roundProgress(round).partial ? 'partial' : round.status;
    emit(
      'meeting.round_finished',
      { round: round.n, status, hasSummary: round.summary?.status === 'ok' },
      `Round ${round.n} finished (${status})`,
    );
    if (round.status === 'interrupted') return 2;
  }
  const task = `Meeting · Round ${round.n}`;
  let notice;
  try { notice = await notifyFn({ cwd, task, status: round.status, runDir: meeting.dir }); }
  catch (error) { notice = { ok: false, error: error.message }; }
  if (!notice?.ok) await meetingEvent(meeting, { round: round.n, notification: 'failed', error: notice?.error });
  return firstSuccess ? 0 : 2;
}

async function appendRound(meeting, options) {
  const { state } = meeting;
  const previous = state.rounds.at(-1);
  if (['running', 'interrupted'].includes(previous?.status)) {
    throw new Error('The previous round is unfinished. Run crew ask --retry first.');
  }
  if (options.to && !state.participants.some(member => member.id === options.to)) {
    throw new Error(`Unknown participant for --to: ${options.to}. Choose from ${state.participants.map(member => member.id).join(', ')}.`);
  }
  const n = (previous?.n ?? 0) + 1;
  const to = options.to ? [options.to] : state.participants.map(member => member.id);
  const relative = `rounds/r${n}/question.md`;
  const questionFile = await meetingFile(meeting.dir, relative);
  await mkdir(path.dirname(questionFile), { recursive: true });
  await writeFile(questionFile, options.question, 'utf8');
  const attachments = await materializeAttachments({
    inputs: options.attachments,
    cwd: options.cwd,
    baseDir: meeting.dir,
    relSubdir: `rounds/r${n}/attachments`,
  });
  const round = { n, to, question: relative, status: 'running',
    ...(attachments.length ? { attachments } : {}),
    answers: Object.fromEntries(to.map(id => [id, { ...pending }])),
    summary: null, noSummary: options.noSummary };
  state.rounds.push(round);
  return runRound(meeting, round, to, options);
}

export async function ask(options) {
  const { cwd, log, retry, meetingId, withTools, to, file } = options;
  const webSearch = await resolveDefaultWebSearch(cwd, options.webSearch);
  const resolvedOptions = { ...options, webSearch };
  if (retry) return withMeeting(cwd, meetingId, async meeting => {
    const round = meeting.state.rounds.at(-1);
    if (!round) throw new Error('This meeting has no rounds to retry.');
    const recipients = round.to.filter(id => ['pending', 'failed', 'timeout', 'interrupted'].includes(round.answers[id].status));
    const unfinishedSummary = round.status === 'running' || round.status === 'interrupted';
    if (!recipients.length && !unfinishedSummary) {
      log('No responses can be retried. If a usage limit or access issue blocked a response, start a new round once it clears.');
      return round.status === 'failed' ? 2 : 0;
    }
    // Any new answers invalidate the previous summary.
    if (recipients.length) {
      round.summary = null;
      delete round.summaryRetryError;
    }
    return runRound(meeting, round, recipients, resolvedOptions);
  });
  const normalizedAttachments = normalizeAttachmentInputs(options.attachments);
  const rawQuestion = file === undefined ? options.question : await readFile(await projectPath(cwd, file), 'utf8');
  const question = rawQuestion?.trim()
    ? rawQuestion
    : normalizedAttachments.length > 0
      ? 'Review the attached files and provide your analysis and recommendations.'
      : '';
  if (!question?.trim()) throw new Error('Enter a question, read one with --file, or add a file with --attach.');
  const roundOptions = { ...resolvedOptions, question, attachments: normalizedAttachments };
  if (meetingId || to) return withMeeting(cwd, meetingId, meeting => appendRound(meeting, roundOptions));
  const config = await loadMeetingConfig(cwd, withTools, log);
  const meeting = await createMeeting(cwd, question, config);
  const release = await meetingLock(cwd, meeting.state.meetingId);
  try {
    await saveMeeting(meeting);
    await options.onCreated?.(meeting.state.meetingId, meeting.state);
    return await appendRound(meeting, roundOptions);
  }
  finally { await release(); }
}

export async function summarize(options) {
  const webSearch = await resolveDefaultWebSearch(options.cwd, options.webSearch);
  const resolvedOptions = { ...options, webSearch };
  return withMeeting(options.cwd, options.meetingId, async meeting => {
    const round = meeting.state.rounds.at(-1);
    if (!round?.to.some(id => round.answers[id].status === 'ok')) throw new Error('The latest round has no successful responses to summarize.');
    if (round.status === 'running' || round.status === 'interrupted') {
      throw new Error('The latest round is unfinished. Run crew ask --retry first.');
    }
    const ok = await runSummary(meeting, round, options.by ?? meeting.state.summarizer, resolvedOptions);
    await saveMeeting(meeting);
    await options.onUpdate?.(meeting.state.meetingId, meeting.state);
    const eventStatus = ok
      ? round.summary.status
      : (round.summaryRetryError?.status ?? round.summary?.status ?? 'failed');
    await meetingEvent(meeting, { round: round.n, step: 'summary', status: eventStatus });
    if (ok) options.log(await readRecord(meeting, round.summary.output));
    else options.log(`Summary failed: ${round.summaryRetryError?.error ?? round.summary?.error ?? 'Unknown error'}\nRetry with crew summarize.`);
    return ok ? 0 : 2;
  });
}
