import { assertMeetingDir } from './gitops.js';
import { ask, printRound, summarize } from './meeting.js';
import { parseWorker } from './meeting-config.js';
import { listMeetings, loadMeeting } from './meeting-log.js';
import { decide, printDecisions, readMeetingDecisions } from './meeting-decisions.js';

export const meetingCommands = ['ask', 'summarize', 'decide', 'meetings', 'meeting'];

const flags = {
  ask: { '--with': 'withTools', '--file': 'file', '--attach': 'attachments', '--meeting': 'meetingId', '--to': 'to', '--no-summary': true, '--no-web-search': true, '--web-search': true, '--retry': true },
  summarize: { '--by': 'by' },
  decide: { '--adopt': 'adopt', '--text': 'text', '--title': 'title', '--yes': true },
  meeting: { '--json': true },
  meetings: { '--json': true },
};
const repeatableFlags = new Set(['--attach']);

function parseOptions(command, args) {
  const parsed = {};
  const usage = `Run crew --help for instructions on crew ${command}.`;
  let positional;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-') && positional === undefined && command !== 'meetings') {
      positional = arg;
      continue;
    }
    const key = Object.hasOwn(flags[command], arg) ? flags[command][arg] : null;
    const field = key === true ? arg : key;
    const isRepeatable = repeatableFlags.has(arg);
    if (!field || (!isRepeatable && Object.hasOwn(parsed, field))) throw new Error(`Invalid or repeated argument "${arg}". ${usage}`);
    if (key === true) parsed[field] = true;
    else {
      const value = args[++i];
      if (!value?.trim() || value.startsWith('--')) throw new Error(`${arg} requires a value. ${usage}`);
      if (isRepeatable) {
        parsed[field] ??= [];
        parsed[field].push(value);
      } else {
        parsed[field] = value;
      }
    }
  }
  if (command === 'ask') {
    parsed.retry = Boolean(parsed['--retry']);
    parsed.noSummary = Boolean(parsed['--no-summary']);
    if (parsed['--web-search'] && parsed['--no-web-search']) {
      throw new Error('Choose either --web-search or --no-web-search.');
    }
    if (parsed['--web-search']) parsed.webSearch = true;
    else if (parsed['--no-web-search']) parsed.webSearch = false;
    if (parsed.retry) {
      if (parsed.meetingId || parsed.to || parsed.withTools || parsed.file || parsed.attachments || parsed.noSummary) {
        throw new Error('Use crew ask --retry [meeting-id] without other options.');
      }
      parsed.meetingId = positional;
    } else {
      if ((parsed.meetingId || parsed.to) && parsed.withTools) throw new Error('Follow-ups use the existing participants. Remove --with to continue.');
      parsed.question = positional;
    }
  } else parsed.meetingId = positional;
  if (command === 'summarize' && parsed.by) parsed.by = parseWorker(parsed.by, '--by');
  if (command === 'decide') {
    if (Boolean(parsed.adopt) === Boolean(parsed.text)) throw new Error('Choose either --adopt or --text.');
    if (parsed.title && /[\r\n]/.test(parsed.title)) throw new Error('Keep --title on a single line.');
    if (parsed.title) parsed.title = parsed.title.trim();
    parsed.yes = Boolean(parsed['--yes']);
  }
  return parsed;
}

export async function meetingMain(command, args, options) {
  const settings = { ...options, ...parseOptions(command, args) };
  const { cwd, log, meetingId } = settings;
  await assertMeetingDir(cwd);
  if (command === 'ask') return ask(settings);
  if (command === 'summarize') return summarize(settings);
  if (command === 'decide') return decide(settings);
  if (command === 'meetings') {
    const list = await listMeetings(cwd);
    if (settings['--json']) {
      log(JSON.stringify({ meetings: list.map(({ state }) => state) }, null, 2));
      return 0;
    }
    if (!list.length) log('No meetings yet.');
    for (const { state } of list) log(`${state.meetingId} · ${state.title} · Rounds: ${state.rounds.length} · ${state.updatedAt} · Decisions: ${state.decisions.length}`);
    return 0;
  }
  const meeting = await loadMeeting(cwd, meetingId);
  if (settings['--json']) log(JSON.stringify(meeting.state, null, 2));
  else {
    log(`${meeting.state.meetingId} · ${meeting.state.title}`);
    const entries = meeting.state.decisions.length ? await readMeetingDecisions(cwd) : [];
    for (const round of meeting.state.rounds) {
      await printRound(meeting, round, log);
      printDecisions(meeting.state, round.n, log, entries);
    }
  }
  return 0;
}
