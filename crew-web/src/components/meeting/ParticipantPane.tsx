import { useState } from "react";
import { usePaneSelection } from "./useMeetingSelection";
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  CopyIcon,
  CornerDownRightIcon,
  Maximize2Icon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "~/components/ui/context-menu";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { MarkdownView } from "~/components/common/MarkdownView";
import { ProviderIcon } from "~/components/common/ProviderIcon";
import { useI18n } from "~/i18n";
import { formatParticipantDisplayName } from "~/lib/models";
import { cn } from "~/lib/utils";
import { useCrewStore } from "~/runtime/store";
import type { MeetingAnswerRecord, ParticipantConfig } from "~/types/crew";

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  const sec = Math.floor(ms / 1000);
  if (sec >= 60) return `${Math.floor(sec / 60)}m${sec % 60}s`;
  return `${sec}s`;
}

export function ParticipantPane({
  participant,
  includedInRound,
  answer,
  content,
  layout,
  expandedLevel = 0,
  disabledActions,
  isActiveParticipant = true,
  isTargeted = false,
  canRemove = false,
  canReorder = false,
  canMoveEarlier = false,
  canMoveLater = false,
  onFollowUpOnly,
  onAdopt,
  onSwitchModel,
  onRemoveParticipant,
  onMoveEarlier,
  onMoveLater,
}: {
  participant: ParticipantConfig;
  includedInRound: boolean;
  answer: MeetingAnswerRecord | undefined;
  content: string | null;
  layout: "grid" | "columns";
  expandedLevel?: 0 | 1 | 2;
  disabledActions: boolean;
  isActiveParticipant?: boolean;
  isTargeted?: boolean;
  canRemove?: boolean;
  canReorder?: boolean;
  canMoveEarlier?: boolean;
  canMoveLater?: boolean;
  onFollowUpOnly: (participantId: string) => void;
  onAdopt: (participantId: string, selectedText?: string) => void;
  onSwitchModel?: (participant: ParticipantConfig) => void;
  onRemoveParticipant?: (participantId: string) => void;
  onMoveEarlier?: (participantId: string) => void;
  onMoveLater?: (participantId: string) => void;
}) {
  const { t } = useI18n();
  const defaultModels = useCrewStore((s) => s.meta?.defaultModels);
  const [copied, setCopied] = useState(false);
  const paneSelection = usePaneSelection();
  const modalSelection = usePaneSelection();
  const [readerOpen, setReaderOpen] = useState(false);
  const [modalAddedHint, setModalAddedHint] = useState(false);
  const [ctxSelection, setCtxSelection] = useState("");
  const status = includedInRound ? (answer?.status ?? "pending") : "skipped";
  const hasSelection = Boolean(paneSelection.text);
  const hasModalSelection = Boolean(modalSelection.text);

  const statusMeta = (() => {
    switch (status) {
      case "pending":
        return { label: t("meeting.statusThinking"), toneClass: "text-muted-foreground" };
      case "ok":
        return { label: t("meeting.statusAnswered"), toneClass: "text-success-foreground" };
      case "timeout":
        return { label: t("meeting.statusTimeout"), toneClass: "text-warning-foreground" };
      case "quota":
        return { label: t("meeting.statusQuota"), toneClass: "text-warning-foreground" };
      case "auth_blocked":
        return { label: t("meeting.statusAuthBlocked"), toneClass: "text-destructive-foreground" };
      case "interrupted":
        return { label: t("meeting.statusInterrupted"), toneClass: "text-muted-foreground" };
      case "failed":
        return { label: t("meeting.statusFailed"), toneClass: "text-destructive-foreground" };
      default:
        return { label: t("meeting.statusSkipped"), toneClass: "text-muted-foreground" };
    }
  })();

  const handleCopyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  const sizeClasses =
    layout === "columns"
      ? expandedLevel === 2
        ? "w-full min-h-[340px] max-h-[70vh]"
        : expandedLevel === 1
          ? "w-full min-h-[260px] max-h-[62vh]"
          : "w-full min-h-[180px] max-h-[540px]"
      : expandedLevel === 2
        ? "min-h-[300px] max-h-[66vh]"
        : expandedLevel === 1
          ? "min-h-[240px] max-h-[58vh]"
          : "min-h-[160px] max-h-[500px]";

  const displayName = formatParticipantDisplayName(
    participant,
    t("common.defaultModel"),
    defaultModels,
  );
  const showSecondarySlug = Boolean(
    participant.model &&
      participant.tool !== "mock" &&
      displayName !== participant.model &&
      participant.id !== `${participant.tool}-${participant.model}`,
  );

  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (open) setCtxSelection(paneSelection.read());
      }}
    >
      <ContextMenuTrigger
        render={
          <div
            data-participant-pane={participant.id}
            className={cn(
              "@container/pane relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card transition-colors hover:border-foreground/18",
              isTargeted && "border-info/50 ring-1 ring-info/20",
              sizeClasses,
            )}
          />
        }
      >
        {/* Compact Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border/65 px-4 py-2.5">
          <div className="flex min-w-[140px] flex-1 items-center gap-2 overflow-hidden">
            <ProviderIcon tool={participant.tool} className="size-4 shrink-0" />
            <span className="truncate text-[13.5px] font-semibold text-foreground" title={showSecondarySlug ? participant.model ?? participant.id : participant.id}>
              {displayName}
            </span>
            {showSecondarySlug ? (
              <span className="hidden truncate font-mono text-[11.5px] text-muted-foreground @[440px]/pane:block">
                {participant.model}
              </span>
            ) : null}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2 text-xs">
            {answer?.durationMs !== null && answer?.durationMs !== undefined ? (
              <span className="text-muted-foreground tabular-nums">
                {formatDuration(answer.durationMs)}
              </span>
            ) : null}
            {status !== "ok" ? (
              <span className={cn("font-medium whitespace-nowrap", statusMeta.toneClass)}>
                {statusMeta.label}
              </span>
            ) : null}
            {content ? (
              <Button
                size="icon-sm"
                variant="ghost-muted"
                data-expand-pane-btn
                aria-label={t("pane.expandAria")}
                onClick={() => setReaderOpen(true)}
                title={t("pane.expandTitle")}
              >
                <Maximize2Icon className="size-4" />
              </Button>
            ) : null}
          </div>
        </div>

        {/* Body */}
        <div
          data-pane-scroll
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div ref={paneSelection.register} data-answer-source className="select-text cursor-text px-4 py-3.5 text-sm">
            {!includedInRound ? (
              <p className="text-sm text-muted-foreground">{t("pane.notAsked")}</p>
            ) : status === "pending" ? (
              <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                <Spinner size="sm" />
                <span>{t("pane.thinking")}</span>
              </div>
            ) : status === "ok" && content !== null ? (
              <MarkdownView content={content} />
            ) : (
              <Alert variant={status === "quota" || status === "timeout" ? "warning" : "error"}>
                <AlertCircleIcon />
                <AlertTitle>{statusMeta.label}</AlertTitle>
                <AlertDescription>{answer?.error || t("pane.errorFallback")}</AlertDescription>
              </Alert>
            )}
          </div>
        </div>

        {/* Subtle Footer Actions */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/40 px-3 py-1.5">
          <Button
            size="xs"
            variant={isTargeted ? "secondary" : "ghost-muted"}
            disabled={disabledActions || !isActiveParticipant}
            onClick={() => onFollowUpOnly(participant.id)}
            className={isTargeted ? "text-foreground" : undefined}
          >
            <CornerDownRightIcon className="size-3.5" />
            <span>{isTargeted ? t("pane.followUpOnlyActive") : t("pane.followUpOnly")}</span>
          </Button>

          <Button
            size="xs"
            variant={hasSelection ? "default" : "ghost-muted"}
            data-save-decision-btn
            data-has-selection={hasSelection ? "true" : "false"}
            disabled={disabledActions || status !== "ok"}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const snippet = paneSelection.read() || paneSelection.text;
              onAdopt(participant.id, snippet || undefined);
              if (snippet) {
                paneSelection.clear();
                window.getSelection()?.removeAllRanges();
              }
            }}
            className={cn(
              "transition-colors",
              !hasSelection && status === "ok" && "text-foreground",
            )}
          >
            <CheckIcon className="size-3.5" />
            <span>{hasSelection ? t("pane.adoptSelection") : t("pane.adopt")}</span>
          </Button>
        </div>
      </ContextMenuTrigger>

      <ContextMenuPopup>
        {ctxSelection ? (
          <>
            <ContextMenuItem onClick={() => void handleCopyText(ctxSelection)}>
              <CopyIcon />
              <span>{t("ctx.copySelection")}</span>
            </ContextMenuItem>
            <ContextMenuItem
              disabled={disabledActions || status !== "ok"}
              onClick={() => {
                onAdopt(participant.id, ctxSelection);
                window.getSelection()?.removeAllRanges();
              }}
            >
              <CheckIcon />
              <span>{t("ctx.adoptSelection")}</span>
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        ) : null}

        <ContextMenuItem disabled={!content} onClick={() => content && void handleCopyText(content)}>
          <CopyIcon />
          <span>{t("ctx.copyAnswer")}</span>
        </ContextMenuItem>
        <ContextMenuItem
          disabled={disabledActions || !isActiveParticipant}
          onClick={() => onFollowUpOnly(participant.id)}
        >
          <CornerDownRightIcon />
          <span>{t("ctx.followUpOnly")}</span>
        </ContextMenuItem>
        <ContextMenuItem
          disabled={disabledActions || status !== "ok"}
          onClick={() => onAdopt(participant.id)}
        >
          <CheckIcon />
          <span>{t("ctx.adoptAnswer")}</span>
        </ContextMenuItem>

        {isActiveParticipant && (canReorder || onSwitchModel || onRemoveParticipant) ? (
          <>
            <ContextMenuSeparator />
            {canReorder && onMoveEarlier ? (
              <ContextMenuItem
                disabled={disabledActions || !canMoveEarlier}
                onClick={() => onMoveEarlier(participant.id)}
              >
                <ArrowLeftIcon />
                <span>{t("ctx.moveEarlier")}</span>
              </ContextMenuItem>
            ) : null}
            {canReorder && onMoveLater ? (
              <ContextMenuItem
                disabled={disabledActions || !canMoveLater}
                onClick={() => onMoveLater(participant.id)}
              >
                <ArrowRightIcon />
                <span>{t("ctx.moveLater")}</span>
              </ContextMenuItem>
            ) : null}
            {onSwitchModel ? (
              <ContextMenuItem
                disabled={disabledActions}
                onClick={() => onSwitchModel(participant)}
              >
                <RefreshCwIcon />
                <span>{t("ctx.switchModel")}</span>
              </ContextMenuItem>
            ) : null}
            {onRemoveParticipant ? (
              <ContextMenuItem
                variant="destructive"
                disabled={disabledActions || !canRemove}
                onClick={() => onRemoveParticipant(participant.id)}
              >
                <Trash2Icon />
                <span>{t("ctx.removeParticipant")}</span>
              </ContextMenuItem>
            ) : null}
          </>
        ) : null}
      </ContextMenuPopup>

      {/* Fullscreen Answer Reader Modal */}
      <Dialog open={readerOpen} onOpenChange={setReaderOpen}>
        <DialogPopup variant="reader">
          <DialogHeader variant="reader">
            <div className="flex flex-wrap items-center justify-between gap-3 pr-10">
              <div className="flex min-w-0 items-center gap-2.5">
                <ProviderIcon tool={participant.tool} className="size-4.5 shrink-0" />
                <DialogTitle className="truncate text-[17px] font-semibold tracking-tight">
                  {displayName}
                </DialogTitle>
                {answer?.durationMs !== null && answer?.durationMs !== undefined ? (
                  <span className="rounded-md bg-secondary/75 px-2 py-0.5 text-xs text-muted-foreground tabular-nums">
                    {formatDuration(answer.durationMs)}
                  </span>
                ) : null}
              </div>
              {content ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => void handleCopyText(content)}
                >
                  {copied ? (
                    <CheckIcon className="size-3.5 text-success" />
                  ) : (
                    <CopyIcon className="size-3.5" />
                  )}
                  <span>{copied ? t("common.copied") : t("pane.copyAria")}</span>
                </Button>
              ) : null}
            </div>
          </DialogHeader>

          <DialogPanel variant="reader">
            <div ref={modalSelection.register} data-answer-source className="mx-auto w-full max-w-[740px] select-text cursor-text">
              {content !== null ? <MarkdownView content={content} variant="reader" /> : null}
            </div>
          </DialogPanel>

          <DialogFooter variant="reader" className="items-center justify-between sm:justify-between">
            <Button
              type="button"
              size="sm"
              variant={isTargeted ? "secondary" : "ghost-muted"}
              disabled={disabledActions || !isActiveParticipant}
              onClick={() => {
                setReaderOpen(false);
                onFollowUpOnly(participant.id);
              }}
            >
              <CornerDownRightIcon className="size-3.5" />
              <span>{isTargeted ? t("pane.followUpOnlyActive") : t("pane.followUpOnly")}</span>
            </Button>

            <div className="flex items-center gap-2">
              {modalAddedHint ? (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-success-foreground">
                  <CheckIcon className="size-3.5" />
                  <span>{t("pane.addedToDraftHint")}</span>
                </span>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setReaderOpen(false)}
              >
                {t("common.close")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={hasModalSelection ? "default" : "secondary"}
                disabled={disabledActions || status !== "ok"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const snippet = modalSelection.read() || modalSelection.text;
                  onAdopt(participant.id, snippet || undefined);
                  if (snippet) {
                    modalSelection.clear();
                    window.getSelection()?.removeAllRanges();
                    setModalAddedHint(true);
                    window.setTimeout(() => setModalAddedHint(false), 1800);
                  } else {
                    setReaderOpen(false);
                  }
                }}
              >
                <CheckIcon className="size-3.5" />
                <span>{hasModalSelection ? t("pane.adoptSelection") : t("pane.adopt")}</span>
              </Button>
            </div>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </ContextMenu>
  );
}
