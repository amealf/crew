import { useState } from "react";
import {
  ArchiveRestoreIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  GitMergeIcon,
  PlayIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  XCircleIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { CopyCommandBar } from "~/components/common/CopyCommandBar";
import { JobLogTicker } from "~/components/common/JobLogTicker";
import { useI18n, type MessageKey } from "~/i18n";
import { formatApiError, formatNextStep } from "~/i18n/formatters";
import { cn } from "~/lib/utils";
import type { RunRoundSummary, RunState } from "~/types/crew";

const STOP_REASON_KEYS: Record<string, MessageKey> = {
  max_hours: "relayBar.stop_max_hours",
  max_rounds: "relayBar.stop_max_rounds",
  stalled: "relayBar.stop_stalled",
  blocked: "relayBar.stop_blocked",
  review_malformed: "relayBar.stop_review_malformed",
  step_failed: "relayBar.stop_step_failed",
  step_timeout: "relayBar.stop_step_timeout",
  quota: "relayBar.stop_quota",
  auth_blocked: "relayBar.stop_auth_blocked",
  interrupted: "relayBar.stop_interrupted",
  abandoned: "relayBar.stop_abandoned",
};

export function RelayActionBar({
  state,
  latestRound,
  activeJobId,
  currentBranch,
  maxWidthClass = "max-w-[var(--chat-content-max-width)]",
  onApprove,
  onRevise,
  onResume,
  onMerge,
  onAbandon,
  onRestoreStash,
  onCancel,
}: {
  state: RunState;
  latestRound?: RunRoundSummary;
  activeJobId: string | null;
  currentBranch?: string | null;
  maxWidthClass?: string;
  onApprove: () => Promise<void>;
  onRevise: (note: string) => Promise<void>;
  onResume: (extendHours?: number) => Promise<void>;
  onMerge: () => Promise<void>;
  onAbandon: () => Promise<void>;
  onRestoreStash?: () => Promise<void>;
  onCancel: (jobId: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [note, setNote] = useState("");
  const [reviseOpen, setReviseOpen] = useState(false);
  const [designNote, setDesignNote] = useState("");
  const [designReviseOpen, setDesignReviseOpen] = useState(false);
  const [abandonConfirmOpen, setAbandonConfirmOpen] = useState(false);
  const [extendHours, setExtendHours] = useState("");
  const [keepLater, setKeepLater] = useState(false);
  const [cliOpen, setCliOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runAction = async (fn: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(formatApiError(err, t, "relayBar.actionFailed"));
    } finally {
      setBusy(false);
    }
  };

  if (activeJobId) {
    return (
      <div className="w-full shrink-0 border-t border-border/70 bg-sidebar" data-relay-footer>
      <div className={cn("mx-auto w-full px-5 py-2.5", maxWidthClass)}>
        <div className="flex items-center justify-between gap-3 px-1 text-xs text-muted-foreground">
          <div className="flex min-w-0 items-center gap-2">
            <Spinner size="xs" />
            <JobLogTicker
              targetId={state.runId}
              fallback={t("relayBar.runningRound", {
                round: state.round,
                step: formatNextStep(state.nextStep, t),
              })}
            />
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction(() => onCancel(activeJobId))}
            className="shrink-0 cursor-pointer font-medium text-foreground hover:underline disabled:opacity-50"
          >
            {busy ? t("relayBar.stopping") : t("relayBar.stopRun")}
          </button>
        </div>
      </div>
      </div>
    );
  }

  const approvalStage = state.approvalStage ?? "design";
  const stopKey = STOP_REASON_KEYS[state.stopReason ?? ""];
  const verdict = latestRound?.verdict ?? "APPROVED";
  const effectiveRevise = verdict === "REVISE" || Boolean(latestRound?.checkOverride);
  const stashInfo = state.stashedUserChanges ?? null;
  const isWorktreeIsolated = state.isolation === "worktree" || Boolean(state.worktreePath);
  const stillOnRelayBranch =
    !isWorktreeIsolated && Boolean(currentBranch && state.branch && currentBranch === state.branch);
  const branchHintText =
    state.branch && state.originalBranch && state.originalBranch !== "HEAD"
      ? t(
          isWorktreeIsolated
            ? "relayBar.worktreeApprovedHint"
            : stillOnRelayBranch
              ? "relayBar.branchStillOnRelayHint"
              : "relayBar.branchReturnedHint",
          {
            target: state.originalBranch,
            branch: state.branch,
          },
        )
      : null;

  const reviewPrimaryLabel =
    verdict === "BLOCKED"
      ? t("relayBar.confirmBlockedStop")
      : effectiveRevise
        ? t("relayBar.confirmReviseNext", { nextRound: state.round + 1 })
        : t("relayBar.approveAndFinish");

  return (
    <div className="w-full shrink-0 border-t border-border/70 bg-sidebar has-[>div:empty]:hidden" data-relay-footer>
    <div className={cn("mx-auto w-full space-y-2 px-5 py-3", maxWidthClass)}>
      {error ? (
        <Alert variant="error" className="py-2">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {stashInfo?.files.length && stashInfo.restoreStatus === "stashed" ? (
        <Alert variant="info" className="py-2">
          <ArchiveRestoreIcon />
          <AlertDescription>
            {t("relayBar.stashActiveNotice", { count: stashInfo.files.length })}
          </AlertDescription>
        </Alert>
      ) : null}

      {stashInfo?.files.length && stashInfo.restoreStatus === "restored" && state.status !== "running" ? (
        <Alert variant="success" className="py-2" data-stash-restored>
          <CheckCircle2Icon />
          <AlertDescription>
            {t("relayBar.stashRestoredNotice", {
              count: stashInfo.files.length,
              files: stashInfo.files.join(", "),
            })}
          </AlertDescription>
        </Alert>
      ) : null}

      {stashInfo?.files.length && stashInfo.restoreStatus === "conflict" ? (
        <Alert variant="warning" className="py-2" data-stash-conflict>
          <ArchiveRestoreIcon />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {t("relayBar.stashConflictNotice", {
                count: stashInfo.files.length,
                files: stashInfo.files.join(", "),
              })}
            </span>
            {onRestoreStash ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void runAction(onRestoreStash)}
              >
                {busy ? t("relayBar.restoringStash") : t("relayBar.restoreStashBtn")}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {state.status === "waiting_approval" && approvalStage === "design" ? (
        <div className="space-y-3 px-1 py-0.5">
          {designReviseOpen ? (
            <div className="space-y-2">
              <textarea
                value={designNote}
                onChange={(e) => setDesignNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter" && !e.shiftKey && !busy && designNote.trim()) {
                    e.preventDefault();
                    void runAction(async () => {
                      const trimmed = designNote.trim();
                      await onRevise(trimmed);
                      setDesignNote("");
                      setDesignReviseOpen(false);
                    });
                  }
                }}
                placeholder={t("relayBar.designRevisePlaceholder")}
                rows={2}
                className="field-sizing-content w-full min-h-[60px] max-h-40 resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-placeholder outline-none"
              />
              <div className="flex items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setDesignReviseOpen(false)}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  size="sm"
                  disabled={busy || !designNote.trim()}
                  onClick={() =>
                    void runAction(async () => {
                      const trimmed = designNote.trim();
                      await onRevise(trimmed);
                      setDesignNote("");
                      setDesignReviseOpen(false);
                    })
                  }
                >
                  {t("relayBar.submitDesignRevise")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-sm text-foreground">
                <ShieldCheckIcon className="size-4 shrink-0 text-warning" />
                <span>{t("relayBar.designGateDesc")}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setAbandonConfirmOpen(true)}
                  className="text-destructive-foreground hover:bg-destructive/10 hover:text-destructive-foreground"
                >
                  <XCircleIcon />
                  <span>{t("relayBar.abandonRelay")}</span>
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setDesignReviseOpen(true)}
                  >
                    <RotateCcwIcon />
                    <span>{t("relayBar.reviseDesignBtn")}</span>
                  </Button>
                  <Button size="sm" disabled={busy} onClick={() => void runAction(onApprove)}>
                    <CheckCircle2Icon />
                    <span>{busy ? t("relayBar.submitting") : t("relayBar.approveDesign")}</span>
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {state.status === "waiting_approval" && approvalStage === "review" ? (
        <div className="space-y-2.5 px-1 py-0.5">
          {reviseOpen ? (
            <div className="space-y-2">
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter" && !e.shiftKey && !busy && note.trim()) {
                    e.preventDefault();
                    void runAction(async () => {
                      const trimmed = note.trim();
                      await onRevise(trimmed);
                      setNote("");
                      setReviseOpen(false);
                    });
                  }
                }}
                placeholder={t("relayBar.revisePlaceholder")}
                rows={2}
                className="field-sizing-content w-full min-h-[60px] max-h-40 resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-placeholder outline-none"
              />
              <div className="flex items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setReviseOpen(false)}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  size="sm"
                  disabled={busy || !note.trim()}
                  onClick={() =>
                    void runAction(async () => {
                      const trimmed = note.trim();
                      await onRevise(trimmed);
                      setNote("");
                      setReviseOpen(false);
                    })
                  }
                >
                  <RotateCcwIcon />
                  <span>{t("relayBar.submitRevision")}</span>
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <ShieldCheckIcon className="size-3.5 shrink-0 text-warning" />
                <span>{t("relayBar.reviewGateDone", { round: state.round, verdict })}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setAbandonConfirmOpen(true)}
                  className="text-destructive-foreground hover:bg-destructive/10 hover:text-destructive-foreground"
                >
                  <XCircleIcon />
                  <span>{t("relayBar.abandonRelay")}</span>
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setReviseOpen(true)}
                  >
                    <RotateCcwIcon />
                    <span>{t("relayBar.writeMyRevision")}</span>
                  </Button>
                  <Button
                    size="sm"
                    data-review-primary-cta
                    disabled={busy}
                    onClick={() => void runAction(onApprove)}
                  >
                    <CheckCircle2Icon />
                    <span>{busy ? t("relayBar.submitting") : reviewPrimaryLabel}</span>
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {state.status === "stopped" ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-1 py-0.5">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="text-xs font-medium text-warning-foreground">
              {t("relayBar.stoppedTitle", { reason: state.stopReason ?? "stopped" })}
            </div>
            <div className="text-xs text-muted-foreground">
              {stopKey ? t(stopKey) : t("relayBar.stoppedDefaultDesc")}
            </div>
          </div>
          {state.stopReason !== "abandoned" ? (
            <div className="flex items-center gap-2">
              <Input
                size="sm"
                type="number"
                min="1"
                step="1"
                value={extendHours}
                onChange={(e) => setExtendHours(e.target.value)}
                placeholder={t("relayBar.extendPlaceholder")}
                className="w-28"
              />
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void runAction(() =>
                    onResume(extendHours.trim() ? Number(extendHours) : undefined),
                  )
                }
              >
                <PlayIcon />
                <span>{busy ? t("relayBar.resuming") : t("relayBar.resumeBtn")}</span>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {state.status === "running" && !activeJobId ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-1 py-0.5">
          <span className="text-xs text-muted-foreground">{t("relayBar.staleRunning")}</span>
          <Button size="sm" disabled={busy} onClick={() => void runAction(() => onResume())}>
            <PlayIcon />
            <span>{t("relayBar.resumeBtn")}</span>
          </Button>
        </div>
      ) : null}

      {state.status === "approved" ? (
        <div
          data-approved-banner
          className="space-y-2 px-1 py-0.5"
        >
          {state.mergedAt ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-medium text-success-foreground">
                <CheckCircle2Icon className="size-4" />
                <span>
                  {t("relayBar.mergedBadge", {
                    branch: state.mergedInto ?? state.originalBranch ?? "main",
                  })}
                </span>
              </div>
              <span className="font-mono text-muted-foreground">{state.branch}</span>
            </div>
          ) : keepLater ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-muted-foreground">
                <CheckCircle2Icon className="size-4 text-success-foreground" />
                <span>{branchHintText ?? ""}</span>
              </div>
              <Button size="xs" variant="outline" onClick={() => setKeepLater(false)}>
                {t("relayBar.mergeIntoBtn", { branch: state.originalBranch ?? "main" })}
              </Button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-0.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 font-medium text-success-foreground">
                      <CheckCircle2Icon className="size-4 shrink-0" />
                      <span>{t("relayBar.approvedBanner")}</span>
                    </span>
                    {state.branch && state.originalBranch && state.originalBranch !== "HEAD" ? (
                      <button
                        type="button"
                        onClick={() => setCliOpen((v) => !v)}
                        className="inline-flex cursor-pointer items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                      >
                        {cliOpen ? (
                          <ChevronDownIcon className="size-3" />
                        ) : (
                          <ChevronRightIcon className="size-3" />
                        )}
                        <span>{t("relayBar.showGitCommands")}</span>
                      </button>
                    ) : null}
                  </div>
                  {branchHintText ? (
                    <div className="truncate text-muted-foreground" title={branchHintText}>
                      {branchHintText}
                    </div>
                  ) : null}
                </div>

                {state.branch && state.originalBranch && state.originalBranch !== "HEAD" ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setKeepLater(true)}
                    >
                      {t("relayBar.keepBranchLater")}
                    </Button>
                    <Button
                      size="xs"
                      disabled={busy}
                      onClick={() => void runAction(onMerge)}
                    >
                      <GitMergeIcon />
                      <span>
                        {busy
                          ? t("relayBar.merging")
                          : t("relayBar.mergeIntoBtn", { branch: state.originalBranch })}
                      </span>
                    </Button>
                  </div>
                ) : null}
              </div>

              {cliOpen && state.branch && state.originalBranch && state.originalBranch !== "HEAD" ? (
                <CopyCommandBar
                  command={`git switch ${state.originalBranch} && git merge --no-ff ${state.branch}`}
                />
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {state.status === "error" ? (
        <Alert variant="error" className="py-2">
          <AlertTitle>{t("relayBar.errorTitle")}</AlertTitle>
          <AlertDescription>{state.error ?? t("relayBar.errorFallback")}</AlertDescription>
        </Alert>
      ) : null}

      <AlertDialog open={abandonConfirmOpen} onOpenChange={setAbandonConfirmOpen}>
        <AlertDialogPopup className="max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("relayBar.abandonConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("relayBar.abandonConfirmDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={busy} />}>
              {t("common.cancel")}
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  await onAbandon();
                  setAbandonConfirmOpen(false);
                })
              }
            >
              {busy ? t("relayBar.submitting") : t("relayBar.abandonConfirmBtn")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
    </div>
  );
}
