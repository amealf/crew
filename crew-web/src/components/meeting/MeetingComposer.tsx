import { useEffect, useState, type RefObject } from "react";
import { ArrowUpIcon, ChevronDownIcon, GripVerticalIcon, PlusIcon, TargetIcon, XIcon } from "lucide-react";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { AttachmentControls, AttachmentDraftChips } from "~/components/common/AttachmentStrip";
import { JobLogTicker } from "~/components/common/JobLogTicker";
import { ProviderIcon } from "~/components/common/ProviderIcon";
import { ModelPickerPopover } from "~/components/meeting/ModelPickerPopover";
import { useI18n } from "~/i18n";
import { formatApiError } from "~/i18n/formatters";
import {
  MAX_ATTACHMENTS,
  extractClipboardFiles,
  readFilesAsAttachmentDrafts,
  serializeAttachmentDrafts,
} from "~/lib/attachments";
import { formatParticipantDisplayName } from "~/lib/models";
import { cn } from "~/lib/utils";
import { useCrewStore } from "~/runtime/store";
import type {
  AttachmentDraft,
  AttachmentUploadInput,
  ParticipantConfig,
  ToolName,
} from "~/types/crew";

import { emptyComposer, meetingDraftKey, useDrafts } from "./meetingDrafts";
import { useComposerHeight } from "./useComposerHeight";
import { useModelReorder } from "./useModelReorder";

export function MeetingComposer({
  meetingId,
  participants,
  installedTools,
  target,
  onTargetChange,
  draftInsert,
  textareaRef,
  activeJobId,
  isRunning,
  isInterrupted,
  updatingParticipants = false,
  expandedLevel = 0,
  onAddParticipant,
  onSwapParticipant,
  onRemoveParticipant,
  onPreviewOrderChange,
  onReorderParticipants,
  canLaunchGoal = true,
  onLaunchGoal,
  onSend,
  onCancel,
}: {
  meetingId: string;
  participants: ParticipantConfig[];
  installedTools?: Set<string>;
  target: string;
  onTargetChange: (target: string) => void;
  draftInsert?: { id: number; text: string } | null;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  activeJobId: string | null;
  isRunning: boolean;
  isInterrupted: boolean;
  updatingParticipants?: boolean;
  expandedLevel?: 0 | 1 | 2;
  onAddParticipant?: (next: { tool: ToolName; model: string }) => Promise<void>;
  onSwapParticipant?: (participantId: string, next: { tool: ToolName; model: string }) => Promise<void>;
  onRemoveParticipant?: (participantId: string) => Promise<void>;
  onPreviewOrderChange?: (nextOrderIds: string[] | null) => void;
  onReorderParticipants?: (nextOrderIds: string[]) => Promise<void>;
  canLaunchGoal?: boolean;
  onLaunchGoal?: (goalText: string, attachments?: AttachmentUploadInput[]) => Promise<void>;
  onSend: (payload: {
    question: string;
    to?: string;
    noSummary: boolean;
    attachments?: AttachmentUploadInput[];
  }) => Promise<void>;
  onCancel: (jobId: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const defaultModels = useCrewStore((s) => s.meta?.defaultModels);
  const cwd = useCrewStore((s) => s.meta?.cwd);
  const key = meetingDraftKey(cwd, meetingId);
  const draft = useDrafts((s) => s.composers[key] ?? emptyComposer);
  const { question, attachments, goalMode } = draft;
  const updateComposer = useDrafts((s) => s.updateComposer);
  const setAttachments = (edit: (prev: AttachmentDraft[]) => AttachmentDraft[]) =>
    updateComposer(key, (prev) => ({ ...prev, attachments: edit(prev.attachments) }));
  const [dragOver, setDragOver] = useState(false);
  const {
    height: composerHeight,
    resizing: resizingHeight,
    expandAndFocus: expandComposerAndFocus,
    handle: resizeHandle,
  } = useComposerHeight(textareaRef);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openSwapId, setOpenSwapId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const { registers, beginDrag, commitMove, draggingId, suppressClickRef } = useModelReorder({
    ids: participants.map((p) => p.id),
    onCommit: onReorderParticipants,
    onPreview: onPreviewOrderChange,
    onStart: () => setOpenSwapId(null),
    onError: (err) => setError(formatApiError(err, t)),
  });

  useEffect(() => {
    if (target !== "__all__" && composerHeight === 0) {
      expandComposerAndFocus();
    }
  }, [target]);

  useEffect(() => {
    if (!draftInsert) return;
    updateComposer(key, (prev) => ({
      ...prev,
      question: prev.question.trim()
        ? `${prev.question.trimEnd()}\n\n${draftInsert.text}`
        : draftInsert.text,
    }));
    if (composerHeight === 0) {
      expandComposerAndFocus();
    } else {
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [draftInsert?.id]);

  const appendFiles = async (files: FileList | File[]) => {
    if (blocked || submitting) return;
    const { drafts, error: readErr } = await readFilesAsAttachmentDrafts(files, attachments.length);
    if (drafts.length) {
      setAttachments((prev) => [...prev, ...drafts].slice(0, MAX_ATTACHMENTS));
    }
    if (readErr === "MAX_COUNT") {
      setError(t("attach.errMaxCount", { max: MAX_ATTACHMENTS }));
    } else if (readErr === "MAX_SIZE") {
      setError(t("attach.errMaxSize"));
    }
  };

  const handleSubmit = async () => {
    const trimmed = question.trim();
    const hasAttachments = attachments.length > 0;
    if (!canSend) return;
    setError(null);
    setSubmitting(true);
    try {
      const serialized = hasAttachments ? serializeAttachmentDrafts(attachments) : undefined;
      if (goalMode && onLaunchGoal) {
        await onLaunchGoal(trimmed, serialized);
      } else {
        await onSend({
          question: trimmed,
          to: target === "__all__" ? undefined : target,
          noSummary: false,
          ...(serialized ? { attachments: serialized } : {}),
        });
      }
      // A late acknowledgement must not erase edits made after leaving and returning.
      updateComposer(key, (current) => current === draft ? emptyComposer : current);
    } catch (err) {
      setError(
        formatApiError(err, t, goalMode ? "composer.goalStartError" : "composer.sendError"),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!activeJobId || cancelling) return;
    setCancelling(true);
    try {
      await onCancel(activeJobId);
    } finally {
      setCancelling(false);
    }
  };

  const blocked = isInterrupted;
  const modelsLocked = blocked || isRunning || submitting || updatingParticipants;
  const activeParticipant = participants.find((p) => p.id === target);
  const activeTargetDisplayName = activeParticipant
    ? formatParticipantDisplayName(activeParticipant, t("common.defaultModel"), defaultModels)
    : target;
  const missingTarget = !goalMode && target !== "__all__" && !activeParticipant;
  const canSend =
    !submitting && !isRunning && !blocked && !missingTarget &&
    Boolean(goalMode ? canLaunchGoal && question.trim() : question.trim() || attachments.length > 0);

  const composerMaxWidth =
    expandedLevel === 2
      ? "w-full max-w-none px-6"
      : expandedLevel === 1
        ? "max-w-7xl px-6"
        : "max-w-5xl px-5";

  const placeholderText = isRunning
    ? "Draft your next question while the models reply…"
    : isInterrupted
      ? t("composer.placeholderBlocked")
      : goalMode
        ? t("composer.placeholderGoal")
        : target === "__all__"
          ? t("composer.placeholderAll")
          : t("composer.placeholderOne", { target: activeTargetDisplayName });

  return (
    <div className={cn("mx-auto w-full shrink-0 pb-3.5 pt-1", composerMaxWidth)}>
      {activeJobId ? (
        <div className="flex items-center justify-between gap-3 px-1 pb-2 text-xs text-muted-foreground">
          <div className="flex min-w-0 items-center gap-2">
            <Spinner size="xs" />
            <JobLogTicker targetId={meetingId} fallback={t("composer.callingModels")} />
          </div>
          <button
            type="button"
            disabled={cancelling}
            onClick={() => void handleCancel()}
            className="shrink-0 cursor-pointer font-medium text-foreground hover:underline disabled:opacity-50"
          >
            {cancelling ? t("composer.stopping") : t("composer.stop")}
          </button>
        </div>
      ) : null}

      {missingTarget ? (
        <Alert variant="warning" className="mb-2 py-2">
          <AlertDescription>That participant has left. Choose another recipient before sending.</AlertDescription>
        </Alert>
      ) : null}

      {error ? (
        <Alert variant="error" className="mb-2 py-2">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {/* Floating Composer Card with Top-Edge Vertical Resize Handle */}
      <div
        data-meeting-composer
        data-composer-collapsed={composerHeight === 0 ? "true" : "false"}
        onDragOver={(e) => {
          if (blocked || submitting) return;
          if (!e.dataTransfer?.types?.includes("Files")) return;
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragOver(false);
          }
        }}
        onDrop={(e) => {
          setDragOver(false);
          if (blocked || submitting) return;
          if (!e.dataTransfer?.files?.length) return;
          e.preventDefault();
          void appendFiles(e.dataTransfer.files);
        }}
        className={cn(
          "relative rounded-2xl border border-border bg-card transition-colors hover:border-foreground/18 focus-within:border-foreground/26",
          resizingHeight && "border-foreground/30",
          dragOver && "border-info/60 ring-2 ring-info/20",
        )}
      >
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t("composer.resizeAria")}
          title={`${t("composer.resizeAria")} · ↑ ↓ to resize, Enter to toggle`}
          data-composer-resize-handle
          {...resizeHandle}
          className="group/resize absolute -top-3 left-1/2 z-10 flex h-6 w-[72px] -translate-x-1/2 cursor-ns-resize touch-none items-center justify-center rounded-md select-none focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span
            className={cn(
              "h-[3px] w-9 rounded-full bg-foreground/20 motion-safe:transition-[width,background-color] group-hover/resize:w-14 group-hover/resize:bg-foreground/35",
              resizingHeight && "w-16 bg-foreground/45",
            )}
          />
        </div>
        {/* Active models */}
        {onAddParticipant && onSwapParticipant ? (
          <div
            data-meeting-models-bar
            className="relative flex flex-wrap items-center gap-1.5 border-b border-border/55 px-3 py-2 text-xs"
          >
            <span className="mr-0.5 text-[11.5px] font-medium text-muted-foreground">
              {t("meeting.modelsBarLabel")}
            </span>

            {participants.map((p, idx) => {
              const label = formatParticipantDisplayName(
                p,
                t("common.defaultModel"),
                defaultModels,
              );
              const canReorder = Boolean(onReorderParticipants) && !modelsLocked && participants.length > 1;
              const isDragging = draggingId === p.id;
              return (
                <div
                  key={p.id}
                  ref={registers.get(p.id)}
                  data-model-chip-wrap={p.id}
                  onPointerDown={(e) => { if (canReorder) beginDrag(e, p.id, 5); }}
                  className={cn(
                    "relative inline-flex select-none items-center rounded-md border text-xs transition-[background-color,border-color,box-shadow] duration-150",
                    isDragging
                      ? "z-20 cursor-grabbing border-info/60 bg-popover text-foreground shadow-xl ring-1 ring-info/30"
                      : "border-border/85 bg-transparent text-foreground/90 hover:border-foreground/22 hover:bg-accent hover:text-foreground",
                  )}
                >
                  {canReorder ? (
                    <span
                      role="button"
                      tabIndex={0}
                      data-chip-drag-handle={p.id}
                      aria-label={t("models.dragHandleAria", { label })}
                      title={t("models.reorderDragHint")}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        beginDrag(e, p.id, 2);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowLeft" && idx > 0) {
                          e.preventDefault();
                          commitMove(idx, idx - 1);
                        } else if (e.key === "ArrowRight" && idx < participants.length - 1) {
                          e.preventDefault();
                          commitMove(idx, idx + 1);
                        }
                      }}
                      className="inline-flex touch-none cursor-grab items-center justify-center rounded-l-md py-1 pl-1.5 pr-0.5 text-muted-foreground/75 transition-colors hover:text-foreground active:cursor-grabbing"
                    >
                      <GripVerticalIcon className="size-3" />
                    </span>
                  ) : null}

                  <Popover
                    open={openSwapId === p.id}
                    onOpenChange={(open) => {
                      if (open && suppressClickRef.current) return;
                      setOpenSwapId(open ? p.id : null);
                    }}
                  >
                    <PopoverTrigger
                      render={
                        <button
                          type="button"
                          data-model-chip={p.id}
                          disabled={modelsLocked}
                          title={`${p.tool}${p.model ? `:${p.model}` : ""}`}
                          onClick={(e) => {
                            if (suppressClickRef.current) {
                              e.preventDefault();
                              e.stopPropagation();
                            }
                          }}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1.5 py-1 pr-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                            canReorder ? "pl-1" : "rounded-l-md pl-2",
                          )}
                        />
                      }
                    >
                      <ProviderIcon tool={p.tool} className="size-3.5 shrink-0" />
                      <span className="max-w-[164px] truncate font-medium">{label}</span>
                      <ChevronDownIcon className="size-3 text-muted-foreground" />
                    </PopoverTrigger>
                    <PopoverPopup side="top" align="start">
                      <ModelPickerPopover
                        mode="swap"
                        currentParticipant={p}
                        existingParticipants={participants}
                        installedTools={installedTools}
                        onSelect={(next) => {
                          setOpenSwapId(null);
                          void onSwapParticipant(p.id, next).catch((err) => {
                            setError(formatApiError(err, t));
                          });
                        }}
                      />
                    </PopoverPopup>
                  </Popover>

                  {participants.length > 1 && onRemoveParticipant ? (
                    <button
                      type="button"
                      data-remove-model-btn
                      disabled={modelsLocked}
                      aria-label={t("meeting.removeModelAria", { id: p.id })}
                      onClick={() => {
                        void onRemoveParticipant(p.id).catch((err) => {
                          setError(formatApiError(err, t));
                        });
                      }}
                      className="inline-flex cursor-pointer items-center justify-center rounded-r-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-white/[0.08] hover:text-foreground light:hover:bg-black/[0.06] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <XIcon className="size-3" />
                    </button>
                  ) : null}
                </div>
              );
            })}

            <Popover open={addOpen} onOpenChange={setAddOpen}>
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    data-add-model-btn
                    disabled={modelsLocked}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-dashed border-border/80 px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-foreground/25 hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
                  />
                }
              >
                <PlusIcon className="size-3" />
                <span>{t("meeting.addModelBtn")}</span>
              </PopoverTrigger>
              <PopoverPopup side="top" align="start">
                <ModelPickerPopover
                  mode="add"
                  existingParticipants={participants}
                  installedTools={installedTools}
                  onSelect={(next) => {
                    setAddOpen(false);
                    void onAddParticipant(next).catch((err) => {
                      setError(formatApiError(err, t));
                    });
                  }}
                />
              </PopoverPopup>
            </Popover>
          </div>
        ) : null}

        <AttachmentDraftChips
          drafts={attachments}
          disabled={blocked || submitting}
          onRemove={(id) => setAttachments((prev) => prev.filter((item) => item.id !== id))}
          className="px-3 pt-2.5"
        />

        {composerHeight > 0 ? (
          <textarea
            ref={textareaRef}
            value={question}
            onChange={(e) => updateComposer(key, (prev) => ({ ...prev, question: e.target.value }))}
            onPaste={(e) => {
              const files = extractClipboardFiles(e.clipboardData);
              if (!files.length) return;
              if (!e.clipboardData.getData("text/plain")) {
                e.preventDefault();
              }
              void appendFiles(files);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape" && target !== "__all__") {
                e.preventDefault();
                onTargetChange("__all__");
                return;
              }
              if (e.key === "Enter" && !e.shiftKey && !isRunning && !submitting) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            disabled={blocked || submitting}
            placeholder={placeholderText}
            style={{ height: `${composerHeight}px` }}
            className="block w-full resize-none overflow-y-auto bg-transparent px-3.5 pt-2.5 pb-1.5 text-sm text-foreground placeholder:text-placeholder outline-none disabled:opacity-50"
          />
        ) : null}

        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-2 px-3",
            composerHeight === 0 ? "py-2" : "pb-2.5",
          )}
        >
          <div className="flex flex-wrap items-center gap-2">
            <AttachmentControls
              count={attachments.length}
              disabled={blocked || submitting}
              onAddDrafts={(next) =>
                setAttachments((prev) => [...prev, ...next].slice(0, MAX_ATTACHMENTS))
              }
              onError={(msg) => setError(msg)}
            />

            {!goalMode && target !== "__all__" ? (
              <div
                data-composer-target-pill
                className="inline-flex items-center rounded-lg border border-foreground/20 bg-foreground/[0.08] text-xs text-foreground"
              >
                <Select value={target} onValueChange={(v) => v && onTargetChange(v)}>
                  <SelectTrigger variant="ghost" size="xs" className="min-w-0 px-2 text-xs">
                    <span className="inline-flex items-center gap-1.5">
                      {activeParticipant ? (
                        <ProviderIcon tool={activeParticipant.tool} className="size-3.5" />
                      ) : null}
                      <SelectValue>
                        {t("composer.onlyTarget", { target: activeTargetDisplayName })}
                      </SelectValue>
                    </span>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="__all__">{t("composer.allTargets")}</SelectItem>
                    {participants.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {t("composer.onlyTarget", {
                          target: formatParticipantDisplayName(
                            p,
                            t("common.defaultModel"),
                            defaultModels,
                          ),
                        })}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <button
                  type="button"
                  data-clear-target-btn
                  aria-label={t("composer.clearTargetAria")}
                  title={t("composer.clearTargetAria")}
                  onClick={() => onTargetChange("__all__")}
                  className="inline-flex cursor-pointer items-center justify-center rounded-r-lg border-l border-border/60 px-1.5 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            ) : null}

            {onLaunchGoal ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      data-composer-goal-toggle
                      aria-pressed={goalMode}
                      disabled={blocked || submitting || (!canLaunchGoal && !goalMode)}
                      onClick={() => {
                        const next = !goalMode;
                        updateComposer(key, (prev) => ({ ...prev, goalMode: next }));
                        if (next && composerHeight === 0) {
                          expandComposerAndFocus();
                        }
                      }}
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                        goalMode
                          ? "border-[#873f0d]/25 bg-[#fae9d4] text-[#873f0d] dark:border-[#ee923a]/42 dark:bg-[#33271a] dark:text-[#f1bd8a]"
                          : "border-border/80 bg-transparent text-muted-foreground hover:border-foreground/22 hover:bg-accent hover:text-foreground",
                      )}
                    />
                  }
                >
                  <TargetIcon className="size-3.5 shrink-0" />
                  <span>{t("composer.goalModeLabel")}</span>
                </TooltipTrigger>
                <TooltipPopup side="top" align="start">
                  {canLaunchGoal
                    ? t("composer.goalModeTooltip")
                    : t("composer.goalNeedGitTooltip")}
                </TooltipPopup>
              </Tooltip>
            ) : null}

            {goalMode ? (
              <span className="text-[11.5px] text-muted-foreground">
                {canLaunchGoal ? t("composer.goalModeHint") : t("composer.goalNeedGitTooltip")}
              </span>
            ) : composerHeight === 0 ? (
              <button
                type="button"
                data-composer-expand-hint
                onClick={expandComposerAndFocus}
                className="cursor-pointer rounded px-1.5 py-0.5 text-xs text-placeholder transition-colors hover:bg-accent hover:text-foreground"
              >
                {t("composer.collapsedHint")}
              </button>
            ) : null}
          </div>

          <button
            type="button"
            aria-label={goalMode ? "Start goal" : t("composer.sendAria")}
            disabled={!canSend}
            onClick={() => void handleSubmit()}
            title={goalMode ? "Start goal (Enter)" : t("composer.sendTitle")}
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground"
          >
            {submitting ? <Spinner size="xs" /> : <ArrowUpIcon className="size-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}
