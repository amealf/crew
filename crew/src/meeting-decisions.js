import { readFile } from 'node:fs/promises';
import { projectPath } from './paths.js';
import { acquireIpcLock, atomicText, stamp } from './runlog.js';
import { loadMeeting, meetingEvent, meetingFile, saveMeeting, withMeeting } from './meeting-log.js';

const header = /^## (D-\d+)[ \t]+([^\r\n]+)\r?$/gm;
const metadata = /^\r?\n- Status: ([^\r\n]+)\r?\n- Date: (\d{4}-\d{2}-\d{2})\r?\n- Source: Meeting (ask-[\d-]+) · Round (\d+)(?: · Adopted from ([a-zA-Z0-9_.-]+))?\r?\n/;
const legacyMetadata = /^\r?\n- 状态：([^\r\n]+)\r?\n- 日期：(\d{4}-\d{2}-\d{2})\r?\n- 来源：会审 (ask-[\d-]+) 第 (\d+) 轮(?:，采纳自 ([a-zA-Z0-9_.-]+))?\r?\n/;
const readRecord = async (meeting, relative) => readFile(await meetingFile(meeting.dir, relative), 'utf8');

function firstLine(text) {
  return String(text ?? '').split(/\r?\n/).find(line => line.trim())?.trim().replace(/^#+\s+/, '') || 'Meeting decision';
}

export function demoteHeadings(markdown, delta = 2) {
  const lines = String(markdown ?? '').split(/\r?\n/);
  let fence = null;
  return lines.map(line => {
    const fenced = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenced) {
      const marker = fenced[1][0];
      const len = fenced[1].length;
      if (!fence) fence = { marker, len };
      else if (fence.marker === marker && len >= fence.len) fence = null;
      return line;
    }
    if (fence) return line;
    const match = /^(#{1,6})([ \t]+)(.*)$/.exec(line);
    if (!match) return line;
    const level = Math.min(6, match[1].length + delta);
    return `${'#'.repeat(level)}${match[2]}${match[3]}`;
  }).join('\n');
}

function cleanTitleToken(raw) {
  return String(raw ?? '').replace(/^[\s*`]+|[\s*`]+$/g, '');
}

async function draft(meeting, { adopt, text, title, adoptedFrom, round: requestedRound }) {
  const { state } = meeting;
  let round = requestedRound !== undefined && requestedRound !== null
    ? state.rounds.find(item => item.n === Number(requestedRound))
    : state.rounds.at(-1);
  if (requestedRound !== undefined && requestedRound !== null && !round) {
    throw new Error(`Meeting round ${requestedRound} was not found.`);
  }

  let resolvedAdoptedFrom = adoptedFrom ?? adopt ?? null;
  let rawContent = text;
  let content = text;

  if (adopt && !text) {
    if (adopt === 'summary') {
      if (requestedRound === undefined || requestedRound === null) {
        round = state.rounds.findLast(item => item.summary?.status === 'ok');
      }
      if (!round || round.summary?.status !== 'ok' || !round.summary.output) {
        throw new Error('No summary is available to adopt for this round.');
      }
      rawContent = await readRecord(meeting, round.summary.output);
    } else {
      const knownParticipant = state.participants.some(member => member.id === adopt)
        || (state.participantHistory ?? []).some(member => member.id === adopt)
        || state.rounds.some(item => Object.hasOwn(item.answers ?? {}, adopt));
      if (!knownParticipant) throw new Error(`Unknown participant for --adopt: ${adopt}.`);
      if (requestedRound === undefined || requestedRound === null) {
        round = state.rounds.findLast(item => item.answers[adopt]?.status === 'ok');
      }
      if (!round || round.answers[adopt]?.status !== 'ok') throw new Error(`No successful response from ${adopt} is available to adopt.`);
      rawContent = await readRecord(meeting, round.answers[adopt].output);
    }
    content = `Adopted from ${adopt} (round ${round.n})\n\n${rawContent}`;
    resolvedAdoptedFrom = adopt;
  }
  if (!round) throw new Error('This meeting has no rounds yet.');

  const summary = round.summary?.status === 'ok' ? await readRecord(meeting, round.summary.output) : '';
  const draftSectionTitle = /^#{1,6}[ \t]+(?:Decision[ \t]+draft\b|决议草稿)[^\r\n]*\r?\n\s*(?:-[ \t]+)?(?:\*\*)?(?:TITLE|标题)(?:\*\*)?[：:]([^\r\n]*)/im;
  const standaloneTitle = /^TITLE[：:]([^\r\n]*)/im;
  const recommendation = cleanTitleToken(
    draftSectionTitle.exec(summary)?.[1] ?? standaloneTitle.exec(summary)?.[1] ?? '',
  );
  const fallback = rawContent ?? content;
  return {
    title: title ?? (recommendation || firstLine(fallback)),
    content,
    rawContent: rawContent ?? content,
    round: round.n,
    adoptedFrom: resolvedAdoptedFrom ?? null,
  };
}

function decisionBlock(meetingId, id, decision, writtenAt) {
  const date = stamp(new Date(writtenAt)).slice(0, 8).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  const body = demoteHeadings(decision.content, 2);
  const adoption = decision.adoptedFrom ? ` · Adopted from ${decision.adoptedFrom}` : '';
  return `## ${id} ${decision.title}\n- Status: Active\n- Date: ${date}\n- Source: Meeting ${meetingId} · Round ${decision.round}${adoption}\n\n${body}${body.endsWith('\n') ? '' : '\n'}`;
}

function decisionEntries(ledger) {
  const matches = [...ledger.matchAll(header)].flatMap(match => {
    const [, id, title] = match;
    const tail = ledger.slice(match.index + match[0].length);
    const current = metadata.exec(tail);
    const source = current ?? legacyMetadata.exec(tail);
    if (!source) return [];
    const [, status, dateText, meetingId, round, adoptedFrom] = source;
    const date = new Date(`${dateText}T00:00:00`);
    if (!Number.isFinite(date.valueOf())) return [];
    return [{
      meetingId, status, legacy: !current, start: match.index, bodyOffset: match[0].length + source[0].length,
      record: { id, title, round: Number(round), adoptedFrom: adoptedFrom ?? null, writtenAt: date.toISOString() },
    }];
  });
  return matches.map(({ start, ...entry }, i) => ({
    ...entry, block: ledger.slice(start, matches[i + 1]?.start).trimEnd(),
  }));
}

async function readLedger(cwd) {
  const file = await projectPath(cwd, 'DECISIONS.md');
  try { return { file, ledger: await readFile(file, 'utf8') }; }
  catch (error) { if (error.code === 'ENOENT') return { file, ledger: '' }; throw error; }
}

export function printDecisions(state, round, log, entries) {
  for (const item of state.decisions.filter(decision => decision.round === round)) {
    const body = entries.find(entry => entry.meetingId === state.meetingId && entry.record.id === item.id)?.block;
    log(body ?? `Decision ${item.id} · ${item.title} · Round ${item.round} · DECISIONS.md`);
  }
}

export async function readMeetingDecisions(cwd) {
  return decisionEntries((await readLedger(cwd)).ledger).map(({ meetingId, record, block }) => ({ meetingId, record, block }));
}

// A previous write may have reached DECISIONS.md before the meeting state was saved.
function matchesPendingDecision({ record, status, legacy, block, bodyOffset }, decision, title) {
  if (status !== 'Active' || record.round !== decision.round || record.adoptedFrom !== decision.adoptedFrom
    || (title && record.title !== title)) return false;
  const content = legacy && decision.content !== decision.rawContent
    ? `采纳自 ${decision.adoptedFrom}（第 ${decision.round} 轮）\n\n${decision.rawContent}`
    : decision.content;
  return block.slice(bodyOffset).replace(/\r\n/g, '\n') === `\n${demoteHeadings(content)}`.trimEnd();
}

async function prepareDecision(cwd, meeting, options) {
  const { state } = meeting;
  const decision = await draft(meeting, options);
  const { file, ledger } = await readLedger(cwd);
  const known = new Set(state.decisions.map(item => item.id));
  const entries = decisionEntries(ledger).filter(({ meetingId, record }) => {
    if (meetingId !== state.meetingId || known.has(record.id)) return false;
    known.add(record.id);
    return true;
  });
  const recovered = entries.find(entry => matchesPendingDecision(entry, decision, options.title));
  const alreadyWritten = recovered?.record;
  const max = [...ledger.matchAll(header)].reduce((value, match) => {
    const n = BigInt(match[1].slice(2));
    return n > value ? n : value;
  }, 0n);
  const id = alreadyWritten?.id ?? `D-${String(max + 1n).padStart(3, '0')}`;
  const writtenAt = alreadyWritten?.writtenAt ?? new Date().toISOString();
  const block = recovered?.block ?? decisionBlock(state.meetingId, id, decision, writtenAt);
  return { id, decision, writtenAt, block, alreadyWritten, entries, file, ledger };
}

export async function previewDecision(options) {
  const { cwd, meetingId } = options;
  const meeting = await loadMeeting(cwd, meetingId);
  const { id, decision, block, alreadyWritten } = await prepareDecision(cwd, meeting, options);
  return {
    meetingId: meeting.state.meetingId,
    nextId: id,
    title: alreadyWritten?.title ?? decision.title,
    round: decision.round,
    adoptedFrom: decision.adoptedFrom,
    content: decision.content,
    rawContent: decision.rawContent,
    markdownBlock: block,
    alreadyWritten: Boolean(alreadyWritten),
  };
}

export async function decide(options) {
  const { cwd, meetingId, log, yes, saveMeetingFn, webMode = false } = options;
  return withMeeting(cwd, meetingId, async meeting => {
    const { state } = meeting;
    const release = await acquireIpcLock(cwd, 'decision-book', 'Another command is saving a decision. Try again when it finishes.');
    try {
      const { id, decision, writtenAt, block, alreadyWritten, entries, file, ledger } = await prepareDecision(cwd, meeting, options);
      log(block);
      if (!yes) { log('Run again with --yes to save this decision. Use --text to supply edited wording.'); return 0; }
      state.decisions.push(...entries.map(entry => entry.record));
      if (!alreadyWritten) {
        const separator = ledger && !ledger.endsWith('\n\n') ? ledger.endsWith('\n') ? '\n' : '\n\n' : '';
        await atomicText(file, ledger + separator + block);
        state.decisions.push({ id, title: decision.title, round: decision.round, adoptedFrom: decision.adoptedFrom, writtenAt });
      }
      await saveMeeting(meeting, saveMeetingFn);
      await meetingEvent(meeting, { step: 'decide', id, round: decision.round, recovered: Boolean(alreadyWritten) });
      log(alreadyWritten ? `Restored ${id} to the meeting record.` : `Saved ${id} to DECISIONS.md.`);
      if (!webMode) {
        log(`Commit the decision before running crew run:\ngit add DECISIONS.md && git commit -m "Add decision ${id}"`);
      }
      return 0;
    } finally { await release(); }
  });
}
