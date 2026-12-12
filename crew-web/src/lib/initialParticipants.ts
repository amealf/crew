import type { DefaultsInfo, ToolName } from "~/types/crew";

export function resolveInitialParticipants(
  defaults: DefaultsInfo,
): Array<{ tool: ToolName; model: string }> {
  // The server also supplies a synthetic meetingConfig when no YAML exists.
  const saved = defaults.meetingConfig?.participants;
  if (defaults.projectConfigMtimes?.meetingYamlMs != null && saved?.length) {
    return saved.map(({ tool, model }) => ({ tool, model: model ?? "" }));
  }

  const installed = new Set(
    defaults.tools.filter((item) => item.installed && item.tool !== "mock").map((item) => item.tool),
  );
  const preferred = defaults.recommendedPreset?.participants
    .map(({ tool }) => tool)
    .filter((tool) => installed.has(tool));
  // Let each CLI resolve its own model until the user explicitly pins a version.
  return Array.from(new Set(preferred?.length ? preferred : installed), (tool) => ({ tool, model: "" }));
}
