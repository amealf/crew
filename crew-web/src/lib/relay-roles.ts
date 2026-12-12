import type { Locale } from "../i18n/messages";
import type { DecisionEntry, NewRelayDraft } from "../types/crew";

export type RelayRoleSlot = "designer" | "builder" | "reviewer";
export type RelayTeamPresetId = "fullstack" | "frontend" | "backend" | "refactor";
export type RelayRoleFocusId = "overall" | "frontend" | "backend" | "refactor" | "custom";

export const RELAY_TEAM_PRESET_IDS: readonly RelayTeamPresetId[] = [
  "fullstack",
  "frontend",
  "backend",
  "refactor",
] as const;

export const RELAY_ROLE_FOCUS_IDS: readonly RelayRoleFocusId[] = [
  "overall",
  "frontend",
  "backend",
  "refactor",
  "custom",
] as const;

const PRESET_TO_FOCUS: Record<RelayTeamPresetId, Exclude<RelayRoleFocusId, "custom">> = {
  fullstack: "overall",
  frontend: "frontend",
  backend: "backend",
  refactor: "refactor",
};

const FOCUS_TO_PRESET: Record<Exclude<RelayRoleFocusId, "custom">, RelayTeamPresetId> = {
  overall: "fullstack",
  frontend: "frontend",
  backend: "backend",
  refactor: "refactor",
};

const ROLE_PROMPTS_ZH: Record<RelayRoleSlot, Record<Exclude<RelayRoleFocusId, "custom">, string>> = {
  designer: {
    overall:
      "负责端到端整体方案设计。先梳理受影响的模块边界、数据流与接口约定，给出最小必要改动清单、关键权衡与验证步骤，避免过度设计。",
    frontend:
      "负责前端界面与交互方案设计。明确组件拆分、状态流转、视觉层级、明暗主题适配、空态与错误态处理，以及响应式和键盘可访问性细节。",
    backend:
      "负责后端接口、数据结构与核心逻辑设计。明确 API 契约、状态流转、并发与幂等边界、错误处理、安全校验以及向下兼容策略。",
    refactor:
      "负责安全重构方案设计。先锁定外部行为不变契约，拆分可验证的小步迁移计划，明确清理范围、回归风险与每步验收标准。",
  },
  builder: {
    overall:
      "负责按方案完成端到端代码实现。优先复用项目现有模式与工具函数，保持改动克制聚焦，补齐关键路径的自动化测试并运行验证。",
    frontend:
      "负责前端界面与交互实现。遵循现有设计系统与样式规范，确保排版克制、明暗主题与窄屏表现正常、交互流畅，不遗留无用样式或类型错误。",
    backend:
      "负责后端接口与核心逻辑实现。重点保证输入校验、错误码清晰、边界条件完整、文件与状态写入安全，并为新增逻辑编写可复现的单元测试。",
    refactor:
      "负责按步执行代码重构。严格保持对外行为与接口兼容，消除重复与坏味道，不夹带无关功能改动，并在完成后确认既有测试全部通过。",
  },
  reviewer: {
    overall:
      "负责整体代码与方案审阅。重点核对改动是否完整覆盖目标与决议约束、跨模块协作是否存在边界漏洞、测试是否真正验证核心路径，发现明确问题直接列出必改项。",
    frontend:
      "负责前端交互与视觉质量审阅。重点检查状态同步、边界交互、键盘与焦点管理、明暗主题对比度、响应式溢出及不必要的重渲染。",
    backend:
      "负责后端健壮性与安全性审阅。重点审查参数校验、异常处理、路径与权限边界、并发竞态、数据一致性及失败回滚逻辑。",
    refactor:
      "负责重构等价性与可读性审阅。重点核对是否存在行为回退或破坏性变更、抽象是否清晰适度、测试覆盖是否足以兜底重构风险。",
  },
};

const ROLE_PROMPTS_EN: Record<RelayRoleSlot, Record<Exclude<RelayRoleFocusId, "custom">, string>> = {
  designer: {
    overall:
      "Lead end-to-end architecture and implementation design. Map affected module boundaries, data flow, and interfaces; propose the minimal necessary change plan, key trade-offs, and verification steps without over-engineering.",
    frontend:
      "Lead frontend UI and interaction design. Specify component structure, state flow, visual hierarchy, light/dark theme parity, empty/error states, responsive layout, and keyboard accessibility.",
    backend:
      "Lead backend API, data model, and core logic design. Specify contracts, state transitions, concurrency and idempotency boundaries, error handling, validation/security checks, and backwards compatibility.",
    refactor:
      "Lead safe refactoring design. Lock external behavior invariants first, break work into small verifiable migration steps, and define cleanup scope, regression risks, and step-by-step checks.",
  },
  builder: {
    overall:
      "Implement the end-to-end plan cleanly. Reuse existing project patterns and utilities, keep changes focused and minimal, add automated tests covering critical paths, and run verification.",
    frontend:
      "Implement frontend UI and interactions. Follow the existing design system and styling conventions, ensure crisp light/dark themes and responsive behavior, and leave zero unused styles or type errors.",
    backend:
      "Implement backend endpoints and core logic. Ensure strict input validation, clear error codes, complete edge-case coverage, safe persistence/state writes, and reproducible unit tests.",
    refactor:
      "Execute refactoring step by step while preserving external behavior and API compatibility. Remove duplication and structural debt without mixing unrelated feature work, keeping all tests green.",
  },
  reviewer: {
    overall:
      "Review end-to-end implementation quality. Verify full coverage of the goal and active decisions, catch cross-module edge cases, confirm tests exercise real behavior, and list concrete required fixes.",
    frontend:
      "Review frontend interaction and UI polish. Check state sync, edge interactions, keyboard/focus management, light/dark contrast, responsive overflow, and unnecessary re-renders.",
    backend:
      "Review backend reliability and security. Audit input validation, error handling, path and permission boundaries, concurrency races, data consistency, and failure rollback paths.",
    refactor:
      "Review refactoring equivalence and maintainability. Check for subtle behavior regressions or breaking changes, evaluate whether abstractions stay clear and proportionate, and verify test safety nets.",
  },
};

export function isKnownTeamPreset(value: unknown): value is RelayTeamPresetId {
  return (
    value === "fullstack" ||
    value === "frontend" ||
    value === "backend" ||
    value === "refactor"
  );
}

export function isKnownRoleFocus(value: unknown): value is RelayRoleFocusId {
  return (
    value === "overall" ||
    value === "frontend" ||
    value === "backend" ||
    value === "refactor" ||
    value === "custom"
  );
}

export function normalizeRoleFocus(value: string | null | undefined): RelayRoleFocusId {
  if (!value) return "overall";
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "fullstack") return "overall";
  if (isKnownRoleFocus(trimmed)) return trimmed;
  return "custom";
}

export function getRoleFocusPrompt(
  slot: RelayRoleSlot,
  focus: RelayRoleFocusId,
  locale: Locale,
): string {
  if (focus === "custom") return "";
  const table = locale === "zh" ? ROLE_PROMPTS_ZH : ROLE_PROMPTS_EN;
  return table[slot][focus];
}

export function isDefaultRolePrompt(slot: RelayRoleSlot, focus: RelayRoleFocusId, prompt: string): boolean {
  if (focus === "custom") return false;
  const trimmed = prompt.trim();
  return (
    trimmed === ROLE_PROMPTS_ZH[slot][focus].trim() ||
    trimmed === ROLE_PROMPTS_EN[slot][focus].trim()
  );
}

export function getTeamPresetRoleDefaults(
  preset: RelayTeamPresetId,
  locale: Locale,
): Record<RelayRoleSlot, { focus: RelayRoleFocusId; prompt: string }> {
  const focus = PRESET_TO_FOCUS[preset];
  return {
    designer: { focus, prompt: getRoleFocusPrompt("designer", focus, locale) },
    builder: { focus, prompt: getRoleFocusPrompt("builder", focus, locale) },
    reviewer: { focus, prompt: getRoleFocusPrompt("reviewer", focus, locale) },
  };
}

export function inferTeamPresetFromFocuses(
  designerFocus: RelayRoleFocusId,
  builderFocus: RelayRoleFocusId,
  reviewerFocus: RelayRoleFocusId,
  includeDesign: boolean,
): RelayTeamPresetId | null {
  const active = includeDesign
    ? [designerFocus, builderFocus, reviewerFocus]
    : [builderFocus, reviewerFocus];
  const first = active[0];
  if (!first || first === "custom") return null;
  if (active.every((item) => item === first)) {
    return FOCUS_TO_PRESET[first];
  }
  return null;
}

/**
 * Strip the standard DECISIONS.md heading & metadata bullets (`- 状态：...`, `- 日期：...`, `- 来源：...`)
 * so the body flows cleanly into a Relay task goal.
 */
export function extractDecisionBody(block: string): string {
  const lines = block.replace(/\r\n/g, "\n").split("\n");
  let idx = 0;
  // Skip leading blank lines
  while (idx < lines.length && !lines[idx]!.trim()) idx++;
  // Skip heading `## D-001：...`
  if (idx < lines.length && /^#{1,3}\s+D-\d+/i.test(lines[idx]!.trim())) {
    idx++;
  }
  // Skip blank lines and metadata bullets right beneath heading
  const metaPattern = /^-\s*(状态|日期|来源|会议|轮次|采纳|Status|Date|Source|Meeting|Round)\s*[：:]/i;
  while (idx < lines.length) {
    const trimmed = lines[idx]!.trim();
    if (!trimmed || metaPattern.test(trimmed)) {
      idx++;
      continue;
    }
    break;
  }
  return lines.slice(idx).join("\n").trim();
}

function buildDecisionTaskSlug(id: string, title: string): string {
  const cleanId = id
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const cleanTitle = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20)
    .replace(/-+$/, "");
  if (cleanId && cleanTitle) return `${cleanId}-${cleanTitle}`;
  if (cleanId) return cleanId;
  return cleanTitle || "decision-relay";
}

export function formatDecisionToRelayDraft(entry: DecisionEntry, locale: Locale): NewRelayDraft {
  const id = entry.record.id.trim();
  const title = entry.record.title.trim();
  const body = extractDecisionBody(entry.block);
  const header =
    locale === "zh"
      ? `基于会审决议 ${id}${title ? `「${title}」` : ""} 执行落地：`
      : `Implement meeting decision ${id}${title ? ` (${title})` : ""}:`;
  const goal = body ? `${header}\n\n${body}` : header;
  return {
    sourceDecisionId: id,
    sourceDecisionTitle: title || id,
    name: buildDecisionTaskSlug(id, title),
    goal,
  };
}

/**
 * Splits DECISIONS.md into per-decision entries so every `## D-xxx` block gets its own
 * hoverable card and "Run as Relay" entry point, enriching with meeting metadata when available.
 */
export function parseRawDecisionsMarkdown(
  raw: string,
  meetingEntries: DecisionEntry[],
): DecisionEntry[] {
  const byId = new Map<string, DecisionEntry>();
  for (const entry of meetingEntries) {
    byId.set(entry.record.id.trim().toUpperCase(), entry);
  }
  const normalized = raw.replace(/\r\n/g, "\n");
  const headingRegex = /^##\s+(D-\d+)\b[^\n]*$/gm;
  const matches = [...normalized.matchAll(headingRegex)];
  if (matches.length === 0) {
    return meetingEntries;
  }
  const parsed: DecisionEntry[] = [];
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i]!;
    const id = match[1]!.trim();
    const start = match.index ?? 0;
    const end = i + 1 < matches.length ? (matches[i + 1]!.index ?? normalized.length) : normalized.length;
    const block = normalized.slice(start, end).trim();
    const existing = byId.get(id.toUpperCase());
    if (existing) {
      parsed.push({
        ...existing,
        block: block || existing.block,
      });
    } else {
      const headingLine = match[0];
      const title = headingLine
        .replace(/^##\s+D-\d+\s*[：:.\-—]?\s*/i, "")
        .trim();
      parsed.push({
        meetingId: "",
        record: {
          id,
          title: title || id,
          round: 0,
          adoptedFrom: null,
          writtenAt: "",
        },
        block,
      });
    }
  }
  return parsed;
}
