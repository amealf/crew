import path from 'node:path';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { projectPath } from './paths.js';
import { acquireIpcLock, atomicJson, stamp } from './runlog.js';

const meetingIdPattern = /^ask-\d{8}-\d{6}(?:-[1-9]\d*)?$/;
const meetingRoot = cwd => projectPath(cwd, '.crew/meetings');
export const meetingFile = (directory, relative) => projectPath(directory, relative);

export function roundProgress(round) {
  const members = round?.to ?? [];
  const answeredCount = members.filter(id => round.answers?.[id]?.status === 'ok').length;
  const summaryStatus = round?.summary?.status ?? null;
  const partial = round?.status === 'done' &&
    (answeredCount < members.length || (!round.noSummary && summaryStatus !== 'ok'));
  return { answeredCount, participantCount: members.length, summaryStatus, partial };
}

function meetingTitle(question) {
  const line = question.trim().split(/\r?\n/, 1)[0];
  const chars = Array.from(line);
  if (chars.length <= 80) return line || 'Meeting with attachments';
  const short = chars.slice(0, 79).join('');
  const boundary = short.lastIndexOf(' ');
  return (boundary > 50 ? short.slice(0, boundary) : short).trimEnd() + '…';
}

export async function createMeeting(cwd, question, config) {
  const root = await meetingRoot(cwd);
  await mkdir(root, { recursive: true });
  const now = new Date();
  const prefix = `ask-${stamp(now)}`;
  for (let attempt = 1; ; attempt += 1) {
    const meetingId = attempt === 1 ? prefix : `${prefix}-${attempt}`;
    const dir = await projectPath(cwd, path.join(root, meetingId));
    try { await mkdir(dir); }
    catch (error) { if (error.code === 'EEXIST') continue; throw error; }
    await writeFile(path.join(dir, 'events.log'), '', 'utf8');
    return { dir, state: {
      meetingId, title: meetingTitle(question),
      createdAt: now.toISOString(), updatedAt: now.toISOString(), ...config, rounds: [], decisions: [],
    } };
  }
}

async function readMeeting(cwd, id) {
  const dir = await projectPath(cwd, path.join('.crew', 'meetings', id));
  const state = JSON.parse(await readFile(await meetingFile(dir, 'meeting.json'), 'utf8'));
  if (state?.meetingId !== id || !Array.isArray(state.rounds) || !Array.isArray(state.participants) || !Array.isArray(state.decisions)) {
    throw new Error(`Invalid meeting record. Check meeting.json for ${id}.`);
  }
  return { dir, state };
}

export async function listMeetings(cwd, { onCorrupt } = {}) {
  let entries;
  try { entries = await readdir(await meetingRoot(cwd), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const meetings = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !meetingIdPattern.test(entry.name)) continue;
    try { meetings.push(await readMeeting(cwd, entry.name)); }
    catch (error) {
      if (error.code === 'ENOENT') continue;
      onCorrupt?.({
        meetingId: entry.name,
        file: `.crew/meetings/${entry.name}/meeting.json`,
        error: error.message || 'Could not read meeting.json.',
      });
    }
  }
  return meetings.sort((a, b) => Date.parse(b.state.updatedAt) - Date.parse(a.state.updatedAt)
    || Date.parse(b.state.createdAt) - Date.parse(a.state.createdAt)
    || b.state.meetingId.localeCompare(a.state.meetingId, undefined, { numeric: true }));
}

export async function loadMeeting(cwd, id) {
  if (id === undefined) {
    const [latest] = await listMeetings(cwd);
    if (!latest) throw Object.assign(new Error('No meetings yet. Start one with crew ask "question".'), { code: 'MEETING_NOT_FOUND' });
    return latest;
  }
  if (!meetingIdPattern.test(id)) {
    throw Object.assign(new Error('Invalid meeting ID. Run crew meetings to list available IDs.'), { code: 'INVALID_MEETING_ID' });
  }
  try { return await readMeeting(cwd, id); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw Object.assign(new Error(`Meeting ${id} was not found. Run crew meetings to list available IDs.`), { code: 'MEETING_NOT_FOUND' });
  }
}

export const meetingLock = (cwd, id) => acquireIpcLock(cwd, `meeting:${id}`,
  'This meeting is in use. Try again when the current operation finishes.');

export async function withMeeting(cwd, id, action) {
  const selected = id ?? (await loadMeeting(cwd)).state.meetingId;
  const release = await meetingLock(cwd, selected);
  try { return await action(await loadMeeting(cwd, selected)); }
  finally { await release(); }
}

export async function saveMeeting({ dir, state }, save = atomicJson) {
  state.updatedAt = new Date().toISOString();
  await save(await meetingFile(dir, 'meeting.json'), state);
}

export async function meetingEvent({ dir }, data) {
  await appendFile(await meetingFile(dir, 'events.log'), `${JSON.stringify({ time: new Date().toISOString(), ...data })}\n`, 'utf8');
}
