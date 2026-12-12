import { readFile } from 'node:fs/promises';
import { parseDocument } from 'yaml';
import { detectAuthMode, isValidAgyModel } from './adapters/agy.js';

const tools = new Set(['claude', 'codex', 'agy', 'grok', 'mock']);
const roles = new Set(['designer', 'builder', 'reviewer']);
const defaults = { max_hours: 24, max_rounds: null, step_timeout_minutes: 60, stall_rounds: 2 };

function fail(field, message) { throw new Error(`Task sheet ${field} — ${message}`); }
function mapping(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(field, 'Expected an object.');
}
function text(value, field) {
  if (typeof value !== 'string' || !value.trim()) fail(field, 'Enter non-empty text.');
}
function unknown(value, known, field, warn) {
  for (const key of Object.keys(value)) if (!known.has(key)) warn(`Unknown task sheet field ${field ? `${field}.` : ''}${key}. Check its spelling.`);
}
function stringArray(value, field) {
  if (!Array.isArray(value)) fail(field, 'Expected an array.');
  value.forEach((item, index) => text(item, `${field}[${index}]`));
}

export function validateTaskSheet(input, { warn = console.warn } = {}) {
  mapping(input, 'root');
  unknown(input, new Set(['goal', 'role_preset', 'roles', 'flow', 'checks', 'review_checklist', 'stop_when', 'human_review', 'attachments']), '', warn);
  text(input.goal, 'goal');
  if (input.role_preset !== undefined) text(input.role_preset, 'role_preset');
  const attachments = input.attachments === undefined ? [] : input.attachments;
  stringArray(attachments, 'attachments');
  const humanReview = input.human_review === undefined ? false : input.human_review;
  if (typeof humanReview !== 'boolean') fail('human_review', 'Use true or false.');
  mapping(input.roles, 'roles');
  unknown(input.roles, roles, 'roles', warn);
  for (const [role, config] of Object.entries(input.roles)) {
    mapping(config, `roles.${role}`);
    unknown(config, new Set(['tool', 'model', 'focus', 'prompt']), `roles.${role}`, warn);
    if (!tools.has(config.tool)) fail(`roles.${role}.tool`, 'Choose claude, codex, agy, grok or mock.');
    if (config.model !== undefined) {
      text(config.model, `roles.${role}.model`);
      if (config.tool === 'agy' && !isValidAgyModel(config.model)) {
        fail(`roles.${role}.model`, 'Use an official Gemini model for agy. Its ID must begin with gemini-.');
      }
    }
    if (config.focus !== undefined) text(config.focus, `roles.${role}.focus`);
    if (config.prompt !== undefined) {
      if (typeof config.prompt !== 'string') fail(`roles.${role}.prompt`, 'Expected text.');
    }
  }
  for (const role of ['builder', 'reviewer']) {
    if (!input.roles[role]) fail(`roles.${role}`, 'This role is required.');
  }
  if (!Array.isArray(input.flow) || !input.flow.length) fail('flow', 'Provide an array of steps with one loop.');
  let sawDesign = false, sawApproval = false, sawLoop = false;
  input.flow.forEach((step, index) => {
    const field = `flow[${index}]`;
    if (typeof step === 'string') {
      if (step !== 'design' && step !== 'approve') fail(field, 'Use only design, approve and loop.');
      if (sawLoop) fail(field, 'Place design and approve before the loop.');
      if (step === 'design') {
        if (sawDesign || sawApproval) fail(field, 'Use design once, before approve.');
        if (!input.roles.designer) fail('roles.designer', 'The design step requires a designer.');
        sawDesign = true;
      } else {
        if (sawApproval) fail(field, 'Use approve only once.');
        sawApproval = true;
      }
      return;
    }
    mapping(step, field);
    unknown(step, new Set(['loop']), field, warn);
    if (!Object.hasOwn(step, 'loop')) fail(field, 'The step object requires a loop.');
    if (sawLoop) fail(`${field}.loop`, 'Use one loop per flow.');
    if (!Array.isArray(step.loop)) fail(`${field}.loop`, 'Expected an array of steps.');
    if (step.loop.some(name => typeof name !== 'string')) fail(`${field}.loop`, 'Each step must be a string.');
    const joined = step.loop.join(',');
    if (joined !== 'build,review' && joined !== 'build,check,review') {
      fail(`${field}.loop`, 'Use build, optional check, then review. Use each step once.');
    }
    sawLoop = true;
  });
  if (!sawLoop) fail('flow', 'Include one loop.');

  const checks = input.checks === undefined ? {} : input.checks;
  mapping(checks, 'checks');
  unknown(checks, new Set(['commands', 'screenshots']), 'checks', warn);
  const commands = checks.commands === undefined ? [] : checks.commands;
  stringArray(commands, 'checks.commands');
  const screenshots = checks.screenshots === undefined ? [] : checks.screenshots;
  if (!Array.isArray(screenshots)) fail('checks.screenshots', 'Expected an array.');
  screenshots.forEach((shot, index) => {
    const field = `checks.screenshots[${index}]`;
    mapping(shot, field);
    unknown(shot, new Set(['url', 'width']), field, warn);
    text(shot.url, `${field}.url`);
    if (!Number.isSafeInteger(shot.width) || shot.width <= 0) fail(`${field}.width`, 'Use a positive integer.');
  });
  const checklist = input.review_checklist === undefined ? [] : input.review_checklist;
  stringArray(checklist, 'review_checklist');
  const stop = input.stop_when === undefined ? {} : input.stop_when;
  mapping(stop, 'stop_when');
  unknown(stop, new Set(Object.keys(defaults)), 'stop_when', warn);
  const stopWhen = { ...defaults, ...stop };
  for (const key of ['max_hours', 'step_timeout_minutes']) {
    if (!Number.isFinite(stopWhen[key]) || stopWhen[key] <= 0) fail(`stop_when.${key}`, 'Use a number greater than zero.');
  }
  for (const key of ['max_rounds', 'stall_rounds']) {
    if (key === 'max_rounds' && stopWhen[key] === null) continue;
    if (!Number.isSafeInteger(stopWhen[key]) || stopWhen[key] <= 0) fail(`stop_when.${key}`, 'Use a positive integer.');
  }
  const builder = input.roles.builder, reviewer = input.roles.reviewer;
  if (builder.tool === reviewer.tool && (builder.model ?? '') === (reviewer.model ?? '')) {
    warn('roles.builder and roles.reviewer use the same tool and model. Consider choosing an independent reviewer.');
  }
  const usesAgy = Object.values(input.roles).some(role => role.tool === 'agy');
  if (usesAgy && !humanReview && detectAuthMode(process.env) === 'oauth-personal') {
    warn('This task uses agy with human_review disabled. For personal Google OAuth accounts, consider enabling human_review and setting stop_when.max_rounds, or using GEMINI_API_KEY.');
  }
  const normalizedRoles = {};
  for (const [role, config] of Object.entries(input.roles)) {
    const trimmedPrompt = typeof config.prompt === 'string' ? config.prompt.trim() : '';
    normalizedRoles[role] = {
      ...config,
      ...(config.model !== undefined ? { model: config.model.trim() } : {}),
      ...(config.focus !== undefined ? { focus: config.focus.trim() } : {}),
      ...(trimmedPrompt ? { prompt: trimmedPrompt } : {}),
    };
    if (!trimmedPrompt) delete normalizedRoles[role].prompt;
  }
  const normalizedRoot = {
    ...input,
    ...(input.role_preset !== undefined ? { role_preset: input.role_preset.trim() } : {}),
    ...(attachments.length ? { attachments: attachments.map(item => item.trim()) } : {}),
    roles: normalizedRoles,
    human_review: humanReview,
    checks: { ...checks, commands, screenshots },
    review_checklist: checklist,
    stop_when: stopWhen,
  };
  return structuredClone(normalizedRoot);
}

export async function loadTaskSheet(file, options) {
  let source;
  try { source = await readFile(file, 'utf8'); }
  catch (error) { throw new Error(`Task sheet path — Cannot read ${file}. Check the path. ${error.message}`, { cause: error }); }
  const document = parseDocument(source, { uniqueKeys: true });
  if (document.errors.length) fail('YAML', document.errors[0].message);
  let data;
  try { data = document.toJS({ maxAliasCount: 100 }); }
  catch (error) { fail('YAML', error.message); }
  for (const warning of document.warnings) (options?.warn ?? console.warn)(`Task sheet YAML warning — ${warning.message}`);
  return validateTaskSheet(data, options);
}
