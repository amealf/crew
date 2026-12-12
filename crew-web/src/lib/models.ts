import type { CliDefaultModelsMap, ToolName } from "~/types/crew";

export interface ModelOption {
  slug: string;
  label: string;
  group: "current" | "legacy";
}

export const PRIMARY_TOOLS = ["claude", "codex", "agy", "grok"] as const;
export const ALL_TOOLS = ["claude", "codex", "agy", "grok", "mock"] as const;

export const MODEL_CATALOG: Record<ToolName, ModelOption[]> = {
  claude: [
    { slug: "claude-opus-5-5", label: "Claude Opus 5.5", group: "current" },
    { slug: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", group: "current" },
    { slug: "claude-fable-5-2", label: "Claude Fable 5.2", group: "current" },
    { slug: "claude-haiku-5-5", label: "Claude Haiku 5.5", group: "current" },
    { slug: "claude-opus-5", label: "Claude Opus 5", group: "legacy" },
    { slug: "claude-opus-4-6", label: "Claude Opus 4.6", group: "legacy" },
    { slug: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", group: "legacy" },
    { slug: "claude-haiku-4-5", label: "Claude Haiku 4.5", group: "legacy" },
  ],
  codex: [
    { slug: "gpt-6.2-sol", label: "GPT-6.2 Sol", group: "current" },
    { slug: "gpt-6.2-astra", label: "GPT-6.2 Astra", group: "current" },
    { slug: "gpt-6.1-terra", label: "GPT-6.1 Terra", group: "current" },
    { slug: "gpt-6.1-sol", label: "GPT-6.1 Sol", group: "current" },
    { slug: "gpt-6-astra", label: "GPT-6 Astra", group: "current" },
    { slug: "gpt-6-luna", label: "GPT-6 Luna", group: "current" },
    { slug: "gpt-5.6-sol", label: "GPT-5.6 Sol", group: "legacy" },
    { slug: "gpt-5.6-terra", label: "GPT-5.6 Terra", group: "legacy" },
    { slug: "gpt-5.5", label: "GPT-5.5", group: "legacy" },
    { slug: "gpt-5.4-mini", label: "GPT-5.4 Mini", group: "legacy" },
    { slug: "gpt-5.3-codex-spark", label: "GPT-5.3 Codex Spark", group: "legacy" },
  ],
  agy: [
    { slug: "gemini-4-neon-high", label: "Gemini 4 Neon (High)", group: "current" },
    { slug: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)", group: "current" },
    { slug: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)", group: "current" },
    { slug: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)", group: "current" },
    { slug: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)", group: "current" },
    { slug: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)", group: "current" },
    { slug: "gemini-4-carbon-low", label: "Gemini 4 Carbon (Low)", group: "current" },
    { slug: "gemini-4-argon-high", label: "Gemini 4 Argon (High)", group: "current" },
    { slug: "gemini-4-argon-medium", label: "Gemini 4 Argon (Medium)", group: "current" },
    { slug: "gemini-4-argon-low", label: "Gemini 4 Argon (Low)", group: "current" },
    { slug: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)", group: "current" },
    { slug: "gemini-4-hydrogen-xhigh", label: "Gemini 4 Hydrogen (XHigh)", group: "current" },
    { slug: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)", group: "current" },
    { slug: "gemini-4-carbon", label: "Gemini 4 Carbon", group: "legacy" },
    { slug: "gemini-4-argon", label: "Gemini 4 Argon", group: "legacy" },
    { slug: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)", group: "legacy" },
    { slug: "gemini-3.8-flash", label: "Gemini 3.8 Flash", group: "legacy" },
    { slug: "gemini-3.8-flash-medium", label: "Gemini 3.8 Flash (Medium)", group: "legacy" },
    { slug: "gemini-3.8-flash-low", label: "Gemini 3.8 Flash (Low)", group: "legacy" },
    { slug: "gemini-pro-agent", label: "Gemini 3.1 Pro (High)", group: "legacy" },
    { slug: "gemini-3.1-pro-low", label: "Gemini 3.1 Pro (Low)", group: "legacy" },
  ],
  grok: [
    { slug: "grok-4.6", label: "Grok 4.6", group: "current" },
    { slug: "grok-4.5", label: "Grok 4.5", group: "current" },
    { slug: "grok-4.3", label: "Grok 4.3", group: "legacy" },
    { slug: "grok-4.20-0309-reasoning", label: "Grok 4.20 Reasoning", group: "legacy" },
    { slug: "grok-4.20-0309-non-reasoning", label: "Grok 4.20 Fast", group: "legacy" },
  ],
  mock: [],
};

export const RECOMMENDED_MEETING_PARTICIPANTS: ReadonlyArray<{ tool: ToolName; model: string }> = [
  { tool: "claude", model: "claude-opus-5-5" },
  { tool: "agy", model: "gemini-4-neon-high" },
  { tool: "codex", model: "gpt-6.2-astra" },
];

export const RECOMMENDED_RELAY_ROLES: {
  designer: { tool: ToolName; model: string };
  builder: { tool: ToolName; model: string };
  reviewer: { tool: ToolName; model: string };
} = {
  designer: { tool: "claude", model: "claude-opus-5-5" },
  builder: { tool: "codex", model: "gpt-6.2-astra" },
  reviewer: { tool: "codex", model: "gpt-6.2-sol" },
};

export const RECOMMENDED_RELAY_MAX_ROUNDS = 2;

export function reorderList<T>(list: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length
  ) {
    return [...list];
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

export function computeDropIndex(
  fromIndex: number,
  targetIndex: number,
  edge: "before" | "after",
): number | null {
  if (fromIndex < 0 || targetIndex < 0 || fromIndex === targetIndex) return null;
  let insertIndex = edge === "after" ? targetIndex + 1 : targetIndex;
  if (fromIndex < insertIndex) insertIndex -= 1;
  return insertIndex === fromIndex ? null : insertIndex;
}

export function parseWorkerSpec(raw: string): { tool: ToolName; model: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { tool: "claude", model: "" };
  const idx = trimmed.indexOf(":");
  if (idx === -1) {
    const tool = ALL_TOOLS.includes(trimmed as ToolName) ? (trimmed as ToolName) : "claude";
    return { tool, model: "" };
  }
  const head = trimmed.slice(0, idx).trim();
  const tail = trimmed.slice(idx + 1).trim();
  const tool = ALL_TOOLS.includes(head as ToolName) ? (head as ToolName) : "claude";
  return { tool, model: tail };
}

export function formatWorkerSpec(tool: ToolName, model: string): string {
  const trimmedModel = model.trim();
  return trimmedModel ? `${tool}:${trimmedModel}` : tool;
}

export function isValidAgyModel(model: string): boolean {
  const trimmed = model.trim();
  return !trimmed || /^gemini-/i.test(trimmed);
}

export function isPresetModel(tool: ToolName, model: string): boolean {
  const trimmed = model.trim();
  if (!trimmed) return false;
  return MODEL_CATALOG[tool].some((opt) => opt.slug === trimmed);
}

export function getModelDisplayLabel(
  tool: ToolName,
  model: string | null | undefined,
  defaultLabel: string,
): string {
  const trimmed = model?.trim() ?? "";
  if (!trimmed) return defaultLabel;
  const match = MODEL_CATALOG[tool].find((opt) => opt.slug === trimmed);
  return match ? match.label : trimmed;
}

export function resolveDetectedCliDefault(
  tool: ToolName,
  defaultModels?: CliDefaultModelsMap | null,
): { raw: string; label: string } | null {
  if (tool === "mock" || !defaultModels) return null;
  const raw = defaultModels[tool]?.model?.trim() ?? "";
  if (!raw) return null;
  return {
    raw,
    label: getModelDisplayLabel(tool, raw, raw),
  };
}

export function formatCliDefaultOptionLabel(
  tool: ToolName,
  baseLabel: string,
  defaultModels?: CliDefaultModelsMap | null,
): string {
  const detected = resolveDetectedCliDefault(tool, defaultModels);
  return detected ? detected.label : baseLabel;
}

export function formatParticipantDisplayName(
  p: { id: string; tool: ToolName; model?: string | null },
  _defaultLabel?: string,
  defaultModels?: CliDefaultModelsMap | null,
): string {
  if (p.tool === "mock") return p.id;
  if (p.model?.trim()) {
    return getModelDisplayLabel(p.tool, p.model, p.id);
  }
  const detected = resolveDetectedCliDefault(p.tool, defaultModels);
  if (detected) {
    return detected.label;
  }
  return p.tool;
}

export function pickNextUnusedParticipant(
  existing: Array<{ tool: ToolName; model: string }>,
  installedTools?: Set<string>,
): { tool: ToolName; model: string } {
  const existingKeys = new Set(existing.map((p) => `${p.tool}\0${p.model.trim()}`));
  const existingTools = new Set(existing.map((p) => p.tool));
  // With only one installed CLI, add another model from it before suggesting a missing CLI.
  const installed = PRIMARY_TOOLS.filter((tool) => installedTools?.has(tool));
  const candidateTools = installed.length ? installed : PRIMARY_TOOLS;

  // First prefer a CLI tool not yet participating with its default model
  for (const tool of candidateTools) {
    if (!existingTools.has(tool) && !existingKeys.has(`${tool}\0`)) {
      return { tool, model: "" };
    }
  }
  // Then try any CLI tool default model if unused
  for (const tool of candidateTools) {
    if (!existingKeys.has(`${tool}\0`)) {
      return { tool, model: "" };
    }
  }
  // Next pick an unused preset model from an installed or primary tool
  for (const tool of candidateTools) {
    for (const opt of MODEL_CATALOG[tool]) {
      if (!existingKeys.has(`${tool}\0${opt.slug}`)) {
        return { tool, model: opt.slug };
      }
    }
  }
  return { tool: candidateTools[0] ?? "claude", model: "" };
}
