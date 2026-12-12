export const RECOMMENDED_MEETING_PARTICIPANTS = Object.freeze([
  Object.freeze({ tool: 'claude', model: 'claude-opus-5-5' }),
  Object.freeze({ tool: 'agy', model: 'gemini-4-neon-high' }),
  Object.freeze({ tool: 'codex', model: 'gpt-6.2-astra' }),
]);

export const RECOMMENDED_RELAY_ROLES = Object.freeze({
  designer: Object.freeze({ tool: 'claude', model: 'claude-opus-5-5' }),
  builder: Object.freeze({ tool: 'codex', model: 'gpt-6.2-astra' }),
  reviewer: Object.freeze({ tool: 'codex', model: 'gpt-6.2-sol' }),
});

export const RECOMMENDED_RELAY_MAX_ROUNDS = 2;

function normalizeInstalledTools(installedTools) {
  if (!Array.isArray(installedTools) || installedTools.length === 0) return null;
  const set = new Set(installedTools.filter(item => typeof item === 'string' && item.trim()));
  return set.size > 0 ? set : null;
}

export function resolveRecommendedMeetingParticipants(installedTools = null) {
  const installed = normalizeInstalledTools(installedTools);
  if (!installed) {
    return RECOMMENDED_MEETING_PARTICIPANTS.map(item => ({ tool: item.tool, model: item.model }));
  }
  const matched = RECOMMENDED_MEETING_PARTICIPANTS
    .filter(item => installed.has(item.tool))
    .map(item => ({ tool: item.tool, model: item.model }));
  if (matched.length > 0) return matched;
  return [...installed].map(tool => ({ tool, model: null }));
}

function resolveRole(preferred, installed, fallbackOrder) {
  if (!installed || installed.has(preferred.tool)) {
    return { tool: preferred.tool, model: preferred.model };
  }
  for (const tool of fallbackOrder) {
    if (installed.has(tool)) return { tool };
  }
  const first = [...installed][0];
  return first ? { tool: first } : { tool: preferred.tool, model: preferred.model };
}

export function resolveRecommendedRelayRoles(installedTools = null) {
  const installed = normalizeInstalledTools(installedTools);
  return {
    designer: resolveRole(RECOMMENDED_RELAY_ROLES.designer, installed, ['claude', 'agy', 'codex']),
    builder: resolveRole(RECOMMENDED_RELAY_ROLES.builder, installed, ['codex', 'claude', 'agy']),
    reviewer: resolveRole(RECOMMENDED_RELAY_ROLES.reviewer, installed, ['codex', 'claude', 'agy']),
  };
}
