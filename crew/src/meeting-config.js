import { mkdir, readFile } from 'node:fs/promises';
import { atomicText } from './runlog.js';
import { parseDocument } from 'yaml';
import { isValidAgyModel } from './adapters/agy.js';
import { toolNames } from './adapters/index.js';
import { projectPath } from './paths.js';
import { RECOMMENDED_MEETING_PARTICIPANTS } from './role-defaults.js';

export const meetingExample = `# Omit model to use each tool's local default.
participants:
  - { tool: claude, model: claude-opus-5-5 }
  - { tool: agy, model: gemini-4-neon-high }
  - { tool: codex, model: gpt-6.2-astra }
# By default, the first participant summarizes the meeting.
# summarizer: { tool: claude, model: claude-opus-5-5 }
timeout_minutes: 15
`;

function fail(field, message) { throw new Error(`Meeting settings · ${field} · ${message}`); }
function mapping(value, field, allowed, warn) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(field, 'Expected a mapping.');
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) warn(`Unknown meeting setting ${field}.${key}. Check the spelling.`);
  }
}

function worker(value, field, warn) {
  mapping(value, field, ['tool', 'model'], warn);
  if (!toolNames.includes(value.tool)) fail(`${field}.tool`, 'Choose claude, codex, agy, grok or mock.');
  if (value.model !== undefined && (typeof value.model !== 'string' || !value.model.trim())) {
    fail(`${field}.model`, 'Enter a nonempty value.');
  }
  const model = value.model?.trim() ?? null;
  if (value.tool === 'agy' && model && !isValidAgyModel(model)) {
    fail(`${field}.model`, 'Choose an official Gemini model beginning with gemini- for agy.');
  }
  return { tool: value.tool, model };
}

export function formatParticipantId(tool, model) {
  const clean = (model ?? 'default').replace(/[^a-zA-Z0-9.-]/g, '-');
  return clean.toLowerCase().startsWith(`${tool.toLowerCase()}-`) ? clean : `${tool}-${clean}`;
}

export function parseWorker(value, field) {
  const [tool, ...parts] = value.trim().split(':');
  return worker({ tool: tool.trim(), ...(parts.length ? { model: parts.join(':') } : {}) }, field, () => {});
}

function participants(list, field, warn, parse) {
  if (!Array.isArray(list) || !list.length) fail(field, 'Choose at least one participant.');
  const members = list.map((value, i) => parse(value, `${field}[${i}]`, warn));
  const ids = new Set();
  return members.map(({ tool, model }, i) => {
    const repeated = members.some((item, index) => index !== i && item.tool === tool);
    const id = repeated ? formatParticipantId(tool, model) : tool;
    if (ids.has(id.toLowerCase())) {
      throw Object.assign(new Error(`Duplicate ID ${id} in ${field}. Choose distinct model names.`), { code: 'DUPLICATE_PARTICIPANT' });
    }
    ids.add(id.toLowerCase());
    return { id, tool, model };
  });
}

export function resolveParticipantRoster(existingParticipants, existingHistory = [], rawSpecs = [], rounds = []) {
  if (!Array.isArray(rawSpecs) || !rawSpecs.length) {
    fail('participants', 'Choose at least one participant.');
  }
  const parsed = rawSpecs.map((spec, i) => parseWorker(String(spec ?? ''), `participants[${i}]`));
  const pairKeys = new Set();
  for (const { tool, model } of parsed) {
    const key = `${tool}\0${model ?? ''}`;
    if (pairKeys.has(key)) {
      const err = new Error(`Duplicate participant ${tool}${model ? `:${model}` : ''}. Choose distinct models.`);
      err.code = 'DUPLICATE_PARTICIPANT';
      throw err;
    }
    pairKeys.add(key);
  }

  const knownAll = [];
  const knownById = new Set();
  for (const entry of [...(existingParticipants ?? []), ...(existingHistory ?? [])]) {
    if (!entry?.id) continue;
    const key = entry.id.toLowerCase();
    if (knownById.has(key)) continue;
    knownById.add(key);
    knownAll.push({ id: entry.id, tool: entry.tool, model: entry.model ?? null });
  }

  const usedIds = new Set(knownById);
  const nextParticipants = parsed.map(({ tool, model }) => {
    const existing = knownAll.find(item => item.tool === tool && (item.model ?? null) === (model ?? null));
    if (existing) {
      return { id: existing.id, tool: existing.tool, model: existing.model ?? null };
    }
    let baseId;
    if (model) {
      baseId = formatParticipantId(tool, model);
    } else {
      baseId = usedIds.has(tool.toLowerCase()) ? `${tool}-default` : tool;
    }
    let candidate = baseId;
    let suffix = 2;
    while (usedIds.has(candidate.toLowerCase())) {
      candidate = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidate.toLowerCase());
    return { id: candidate, tool, model: model ?? null };
  });

  const activeIds = new Set(nextParticipants.map(item => item.id.toLowerCase()));
  const prevHistoryIds = new Set((existingHistory ?? []).map(item => item?.id?.toLowerCase()).filter(Boolean));
  const nextHistory = [];
  const historySeen = new Set();
  for (const entry of knownAll) {
    const idLower = entry.id.toLowerCase();
    if (activeIds.has(idLower) || historySeen.has(idLower)) continue;
    const appearedInRounds = (rounds ?? []).some(
      round => (round?.to ?? []).includes(entry.id) || Object.hasOwn(round?.answers ?? {}, entry.id),
    );
    if (prevHistoryIds.has(idLower) || appearedInRounds) {
      historySeen.add(idLower);
      nextHistory.push(entry);
    }
  }

  return { participants: nextParticipants, participantHistory: nextHistory };
}

async function readConfigDocument(cwd, warn) {
  const file = await projectPath(cwd, '.crew/meeting.yaml');
  let source = '{}';
  try { source = await readFile(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const doc = parseDocument(source, { uniqueKeys: true });
  if (doc.errors.length) fail('.crew/meeting.yaml', doc.errors[0].message);
  if (source === '{}') doc.contents.flow = false;
  for (const warning of doc.warnings) warn(`Meeting YAML warning: ${warning.message}`);
  return { file, doc };
}

function resolveMeetingConfig(doc, withTools, warn) {
  const data = doc.toJS({ maxAliasCount: 100 });
  mapping(data, '.crew/meeting.yaml', ['participants', 'summarizer', 'timeout_minutes', 'web_search'], warn);
  const members = withTools === undefined
    ? participants(
        data.participants === undefined
          ? RECOMMENDED_MEETING_PARTICIPANTS.map(({ tool, model }) => ({ tool, model }))
          : data.participants,
        'participants',
        warn,
        worker,
      )
    : participants(withTools.split(','), '--with', warn, parseWorker);
  const { tool, model } = members[0];
  const summarizer = data.summarizer === undefined ? { tool, model } : worker(data.summarizer, 'summarizer', warn);
  const timeoutMinutes = data.timeout_minutes === undefined ? 15 : data.timeout_minutes;
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0 || timeoutMinutes * 60_000 > 2 ** 31 - 1) {
    fail('timeout_minutes', 'Enter a positive timeout within the supported range.');
  }
  if (data.web_search !== undefined && typeof data.web_search !== 'boolean') {
    fail('web_search', 'Use true or false.');
  }
  return {
    participants: members,
    summarizer,
    timeoutMinutes,
    ...(data.web_search !== undefined ? { webSearch: data.web_search } : {}),
  };
}

export async function loadMeetingConfig(cwd, withTools, warn = console.warn) {
  const { doc } = await readConfigDocument(cwd, warn);
  return resolveMeetingConfig(doc, withTools, warn);
}

// Patch only explicitly supplied keys, then validate with the same rules as a real run.
export async function saveMeetingConfig(cwd, patch) {
  const { file, doc } = await readConfigDocument(cwd, () => {});
  const workerSpec = ({ tool, model }) => model ? { tool, model } : { tool };
  if (patch.participants !== undefined) doc.set('participants', doc.createNode(patch.participants.map(workerSpec)));
  if (patch.summarizer === null) doc.delete('summarizer');
  else if (patch.summarizer !== undefined) doc.set('summarizer', doc.createNode(workerSpec(patch.summarizer)));
  if (patch.timeoutMinutes !== undefined) doc.set('timeout_minutes', patch.timeoutMinutes);
  if (patch.webSearch !== undefined) doc.set('web_search', patch.webSearch);
  const config = resolveMeetingConfig(doc, undefined, () => {});
  await mkdir(await projectPath(cwd, '.crew'), { recursive: true });
  await atomicText(file, doc.toString());
  return config;
}
