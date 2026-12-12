import type { MessageKey, translate } from "./messages";
import type { JobLogLine, ProjectInspectResult } from "~/types/crew";
import { ApiError } from "~/runtime/api";

type TranslateFn = (key: MessageKey, vars?: Record<string, string | number>) => string;

const ERROR_CODE_KEYS: Record<string, MessageKey> = {
  MERGE_CONFLICT: "err.MERGE_CONFLICT",
  JOB_CONFLICT: "err.JOB_CONFLICT",
  JOBS_RUNNING: "err.JOBS_RUNNING",
  RUN_BUSY: "err.RUN_BUSY",
  MEETING_BUSY: "err.MEETING_BUSY",
  DUPLICATE_PARTICIPANT: "err.DUPLICATE_PARTICIPANT",
  RELAY_IN_PROGRESS: "err.RELAY_IN_PROGRESS",
  STASH_POP_CONFLICT: "err.STASH_POP_CONFLICT",
  NOT_GIT_REPO: "err.NOT_GIT_REPO",
  NOT_REPO_ROOT: "err.NOT_REPO_ROOT",
  NO_INITIAL_COMMIT: "err.NO_INITIAL_COMMIT",
  DIRTY_WORKTREE: "err.DIRTY_WORKTREE",
  ALREADY_GIT_REPO: "err.ALREADY_GIT_REPO",
  PATH_NOT_FOUND: "err.PATH_NOT_FOUND",
  NOT_A_DIRECTORY: "err.NOT_A_DIRECTORY",
  DIR_UNREADABLE: "err.DIR_UNREADABLE",
  INVALID_PATH: "err.INVALID_PATH",
  UNAUTHORIZED: "err.UNAUTHORIZED",
};

const NEXT_STEP_KEYS: Record<string, MessageKey> = {
  initialize: "relay.step_initialize",
  design: "relay.step_design",
  approve: "relay.step_approve",
  build: "relay.step_build",
  commit: "relay.step_commit",
  check: "relay.step_check",
  review: "relay.step_review",
  decide: "relay.step_decide",
  review_gate: "relay.step_review_gate",
  accept_review: "relay.step_accept_review",
  report: "relay.step_report",
  done: "relay.step_done",
};

export function formatNextStep(step: string | undefined | null, t: TranslateFn): string {
  if (!step) return "";
  const key = NEXT_STEP_KEYS[step];
  return key ? t(key) : step;
}

export function formatRelayProgress(
  opts: {
    status: "running" | "waiting_approval" | "approved" | "stopped" | "error";
    approvalStage?: "design" | "review" | null;
    round: number;
    nextStep?: string | null;
  },
  t: TranslateFn,
): string {
  const { status, approvalStage, round, nextStep } = opts;
  if (status === "approved") {
    return round > 0
      ? t("relay.progressCompletedRounds", { count: round })
      : t("relay.progressCompleted");
  }
  if (status === "waiting_approval") {
    return approvalStage === "review"
      ? t("relay.progressReviewGate", { round })
      : t("relay.progressDesignGate");
  }
  if (status === "stopped") {
    return round > 0
      ? t("relay.progressStoppedRound", { round })
      : t("relay.progressStopped");
  }
  if (status === "error") {
    return t("relay.statusError");
  }
  if (nextStep === "design" || nextStep === "initialize") {
    return formatNextStep(nextStep, t);
  }
  if (round > 0 && nextStep) {
    return t("relay.progressRunningStep", { round, step: formatNextStep(nextStep, t) });
  }
  return t("relay.statusRunning");
}

export function formatUnsafeFolderReason(
  info: ProjectInspectResult | null | undefined,
  t: TranslateFn,
): string {
  if (!info) return t("folder.invalidDir");
  if (info.unsafeCode) {
    const codeKey = `folder.unsafe_${info.unsafeCode}` as MessageKey;
    const translated = t(codeKey);
    if (translated !== codeKey) return translated;
  }
  return info.unsafeReason || t("folder.safetyTitle");
}

export function formatApiError(err: unknown, t: TranslateFn, fallbackKey?: MessageKey): string {
  if (err instanceof ApiError) {
    const key = ERROR_CODE_KEYS[err.code];
    if (key) {
      const d = err.details ?? {};
      const files = Array.isArray(d.files) ? (d.files as string[]).join(", ") : "";
      const conflictFiles = Array.isArray(d.conflictFiles)
        ? (d.conflictFiles as string[]).join(", ")
        : "";
      return t(key, {
        files: conflictFiles || files,
        gitRoot: typeof d.gitRoot === "string" ? d.gitRoot : "",
        source: typeof d.sourceBranch === "string" ? d.sourceBranch : "",
        target: typeof d.targetBranch === "string" ? d.targetBranch : "",
      });
    }
    return err.message;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallbackKey ? t(fallbackKey) : t("relayBar.actionFailed");
}

function formatMsCompact(ms: unknown): string {
  const n = typeof ms === "number" ? ms : Number(ms ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "0s";
  const sec = Math.floor(n / 1000);
  if (sec >= 3600) return `${Math.floor(sec / 3600)}h${Math.floor((sec % 3600) / 60)}m`;
  if (sec >= 60) return `${Math.floor(sec / 60)}m${sec % 60}s`;
  return `${sec}s`;
}

export function formatJobLog(entry: JobLogLine | undefined, t: TranslateFn): string {
  if (!entry) return "";
  if (!entry.event) return entry.line;
  const v = entry.vars ?? {};
  switch (entry.event) {
    case "meeting.round_start":
      return t("log.meeting_round_start", { round: String(v.round ?? 1) });
    case "meeting.participant_start":
      return t("log.meeting_participant_start", { id: String(v.id ?? "") });
    case "meeting.participant_done":
      return t("log.meeting_participant_done", {
        id: String(v.id ?? ""),
        status: String(v.status ?? "ok"),
        duration: formatMsCompact(v.durationMs),
      });
    case "meeting.participant_retry":
      return t("log.meeting_participant_retry", {
        id: String(v.id ?? ""),
        status: String(v.status ?? "failed"),
      });
    case "meeting.summary_start":
      return t("log.meeting_summary_start", { tool: String(v.tool ?? "") });
    case "meeting.waiting":
      return t("log.meeting_waiting", {
        ids: Array.isArray(v.ids) ? (v.ids as string[]).join(", ") : "",
        elapsed: formatMsCompact(v.elapsedMs),
      });
    case "meeting.waiting_summary":
      return t("log.meeting_waiting_summary", {
        tool: String(v.tool ?? ""),
        elapsed: formatMsCompact(v.elapsedMs),
      });
    case "meeting.round_finished":
      return t("log.meeting_round_finished", {
        round: String(v.round ?? 1),
        status: String(v.status ?? "done"),
      });
    case "run.started":
      return t("log.run_started", {
        runId: String(v.runId ?? ""),
        branch: String(v.branch ?? ""),
      });
    case "run.step_start":
      return t("log.run_step_start", {
        step: formatNextStep(String(v.step ?? ""), t),
        tool: String(v.tool ?? ""),
      });
    case "run.step_end":
      return v.ok === false
        ? t("log.run_step_failed", {
            step: formatNextStep(String(v.step ?? ""), t),
            error: String(v.error ?? "failed"),
          })
        : t("log.run_step_end", {
            step: formatNextStep(String(v.step ?? ""), t),
            duration: formatMsCompact(v.durationMs),
          });
    case "run.step_retry":
      return t("log.run_step_retry", {
        step: formatNextStep(String(v.step ?? ""), t),
        delaySec: String(v.delaySec ?? 30),
      });
    case "run.committed":
      return t("log.run_committed", {
        round: String(v.round ?? 1),
        changedFiles: String(v.changedFiles ?? 0),
      });
    case "run.check_start":
      return t("log.run_check_start", { round: String(v.round ?? 1) });
    case "run.check_end":
      return t("log.run_check_end", {
        round: String(v.round ?? 1),
        result: v.passed ? t("log.checkPassed") : t("log.checkFailed"),
        screenshots: String(v.screenshots ?? 0),
      });
    case "run.verdict":
      return t("log.run_verdict", {
        round: String(v.round ?? 1),
        verdict: String(v.verdict ?? ""),
        requiredFixes: String(v.requiredFixes ?? 0),
      });
    case "run.finished":
      return t("log.run_finished", {
        task: String(v.task ?? ""),
        status: String(v.status ?? ""),
        elapsed: formatMsCompact(v.elapsedMs),
      });
    case "run.branch_returned":
      return t("log.run_branch_returned", { branch: String(v.branch ?? "") });
    case "run.worktree_ready":
      return t("log.run_worktree_ready", { worktreePath: String(v.worktreePath ?? "") });
    case "run.worktree_removed":
      return t("log.run_worktree_removed", { worktreePath: String(v.worktreePath ?? "") });
    case "run.stash_restored":
      return t("log.run_stash_restored", { count: String(v.count ?? 0) });
    case "run.stash_conflict":
      return t("log.run_stash_conflict");
    default:
      return entry.line;
  }
}

export function truncatePathStart(fullPath: string, maxLen = 46): string {
  if (!fullPath || fullPath.length <= maxLen) return fullPath;
  const sep = fullPath.includes("\\") ? "\\" : "/";
  const parts = fullPath.split(/[\\/]/).filter(Boolean);
  if (parts.length >= 2) {
    const tail = parts.slice(-2).join(sep);
    if (tail.length + 2 <= maxLen) {
      return `…${sep}${tail}`;
    }
  }
  return `…${fullPath.slice(-(maxLen - 1))}`;
}

export function extractHumanReviewNote(markdown: string): string {
  if (!markdown.trim()) return "";
  const sectionMatch = /^#{1,6}[ \t]*(?:Required fixes|必须修改)[^\r\n]*\r?\n([\s\S]*?)(?=^#{1,6}[ \t]|^VERDICT:|(?![\s\S]))/im.exec(
    markdown,
  );
  const body = sectionMatch ? sectionMatch[1] : markdown;
  return body
    .replace(/^\s*1\.\s+/, "")
    .replace(/^VERDICT:\s*\w+\s*$/gim, "")
    .trim();
}

export type { TranslateFn };
export type { translate };
