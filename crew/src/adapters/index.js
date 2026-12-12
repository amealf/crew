import * as claude from './claude.js';
import * as codex from './codex.js';
import * as agy from './agy.js';
import * as grok from './grok.js';
import * as mock from './mock.js';

export const toolNames = ['claude', 'codex', 'agy', 'grok', 'mock'];
export function getAdapter(tool) {
  const adapter = { claude, codex, agy, grok, mock }[tool];
  if (!toolNames.includes(tool)) throw new Error(`Unknown tool ${tool}. Choose one of ${toolNames.join(', ')}.`);
  return adapter;
}
