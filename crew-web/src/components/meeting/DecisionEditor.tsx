import { useState, type RefObject } from "react";
import { BookCheckIcon, ChevronDownIcon, GitCompareArrowsIcon, RotateCcwIcon } from "lucide-react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { MarkdownView } from "~/components/common/MarkdownView";
import { useI18n } from "~/i18n";
import { formatApiError } from "~/i18n/formatters";
import { cn } from "~/lib/utils";
import { api } from "~/runtime/api";
import type { DecisionCommitResult, DecisionEntry, DecisionPreview } from "~/types/crew";

export function DecisionEditor({
  open,
  onOpenChange,
  hasAnyAnswer,
  meetingId,
  title,
  text,
  adoptedFrom,
  adoptedFromLabel,
  adoptedRound,
  sourcesNote,
  onUndo,
  decisionBlocks,
  disabled,
  sectionRef,
  highlighted = false,
  onTitleChange,
  onTextChange,
  onClear,
  onCommitted,
  onRunDecision,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasAnyAnswer: boolean;
  meetingId: string;
  title: string;
  text: string;
  adoptedFrom: string | null;
  adoptedFromLabel?: string | null;
  adoptedRound: number | null;
  sourcesNote?: string;
  onUndo?: () => void;
  decisionBlocks: DecisionEntry[];
  disabled: boolean;
  sectionRef?: RefObject<HTMLElement | null>;
  highlighted?: boolean;
  onTitleChange: (value: string) => void;
  onTextChange: (value: string) => void;
  onClear: () => void;
  onCommitted: (result: DecisionCommitResult) => Promise<void>;
  onRunDecision?: (entry: DecisionEntry) => void;
}) {
  const { t } = useI18n();
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [preview, setPreview] = useState<DecisionPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The ledger accepts a single source ID. Preserve mixed attribution in the visible body.
  const payload = {
    text: sourcesNote ? `${text.trim()}\n\nSources · ${sourcesNote}` : text.trim(),
    ...(title.trim() ? { title: title.trim() } : {}),
    ...(adoptedFrom ? { adoptedFrom } : {}),
    ...(adoptedRound ? { round: adoptedRound } : {}),
  };

  const handleOpenPreview = async () => {
    setError(null);
    if (!text.trim()) {
      setError(t("decision.errEmpty"));
      return;
    }
    setPreviewing(true);
    try {
      const res = await api.previewDecision(meetingId, payload);
      setPreview(res);
    } catch (err) {
      setError(formatApiError(err, t, "decision.errPreview"));
    } finally {
      setPreviewing(false);
    }
  };

  const handleCommit = async () => {
    if (!preview) return;
    setCommitting(true);
    setError(null);
    try {
      const res = await api.commitDecision(meetingId, payload);
      setPreview(null);
      await onCommitted(res);
    } catch (err) {
      setError(formatApiError(err, t, "decision.errCommit"));
      setPreview(null);
    } finally {
      setCommitting(false);
    }
  };

  if (!open && !hasAnyAnswer && decisionBlocks.length === 0 && !text.trim() && !title.trim()) {
    return null;
  }

  const canClear = Boolean(title.trim() || text.trim() || adoptedFrom);

  const renderDecisionCards = () => (
    <div className="space-y-2">
      {decisionBlocks.map((entry) => (
        <article
          key={entry.record.id}
          data-decision-card={entry.record.id}
          className="group relative rounded-xl border border-border/75 bg-card p-3.5 transition-colors hover:border-foreground/25"
        >
          {onRunDecision ? (
            <div className="pointer-events-none absolute top-3 right-3 z-10 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-decision-run-btn={entry.record.id}
                title={t("decision.runAsRelayTooltip")}
                onClick={() => onRunDecision(entry)}
                className="bg-background/95 shadow-xs backdrop-blur-xs hover:border-foreground/30"
              >
                <GitCompareArrowsIcon className="size-3.5" />
                <span>{t("decision.runAsRelayBtn")}</span>
              </Button>
            </div>
          ) : null}
          <MarkdownView content={entry.block} />
        </article>
      ))}
    </div>
  );

  if (!open) {
    return (
      <section ref={sectionRef} data-decision-editor className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-[var(--surface-raised)]/40 px-3.5 py-2.5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <BookCheckIcon className="size-4" />
            <span>{t("decision.triggerPrompt")}</span>
            {decisionBlocks.length > 0 ? (
              <span className="font-medium text-foreground">
                · {t("decision.committedList", { count: decisionBlocks.length })}
              </span>
            ) : null}
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() => onOpenChange(true)}
          >
            {t("decision.openEditorBtn")}
          </Button>
        </div>
        {decisionBlocks.length > 0 ? renderDecisionCards() : null}
      </section>
    );
  }

  return (
    <section
      ref={sectionRef}
      data-decision-editor
      className={cn(
        "space-y-3 rounded-2xl border p-4 transition-colors",
        highlighted
          ? "border-foreground/55 bg-[var(--surface-raised)]/45"
          : "border-border/60 bg-transparent",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <BookCheckIcon className="size-4 text-muted-foreground" />
          <h3 className="text-sm font-medium text-foreground">{t("decision.heading")}</h3>
          {adoptedFromLabel ? (
            <span className="rounded-md bg-secondary px-2 py-0.5 text-xs text-muted-foreground">
              {t("decision.adoptedTag", { from: adoptedFromLabel })}
            </span>
          ) : null}
          <span className="text-xs text-muted-foreground/85">{t("decision.editableHint")}</span>
        </div>
        <div className="flex items-center gap-1.5">
          {onUndo ? (
            <Button size="xs" variant="ghost-muted" disabled={previewing || committing} onClick={onUndo}>
              Undo
            </Button>
          ) : null}
          {canClear ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={disabled || previewing || committing}
              onClick={onClear}
            >
              <RotateCcwIcon className="size-3.5" />
              <span>{t("decision.clearBtn")}</span>
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={previewing || committing}
            onClick={() => onOpenChange(false)}
          >
            <ChevronDownIcon className="size-3.5" />
            <span>{t("decision.collapseBtn")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={disabled || previewing || committing || !text.trim()}
            onClick={() => void handleOpenPreview()}
          >
            {previewing ? t("decision.previewing") : t("decision.writeBtn")}
          </Button>
        </div>
      </div>

      <div className="space-y-2.5">
        <div>
          <Label className="mb-1 block text-xs text-muted-foreground">
            {t("decision.titleLabel")}
          </Label>
          <Input
            value={title}
            disabled={previewing || committing}
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder={t("decision.titlePlaceholder")}
            className="rounded-xl bg-[var(--surface-raised)]"
          />
        </div>

        <div>
          <Label className="mb-1 block text-xs text-muted-foreground">
            {t("decision.textLabel")}
          </Label>
          <Textarea
            value={text}
            disabled={previewing || committing}
            onChange={(e) => onTextChange(e.target.value)}
            placeholder={t("decision.textPlaceholder")}
            className="rounded-xl bg-[var(--surface-raised)] [&_textarea]:min-h-28 [&_textarea]:max-h-80"
          />
        </div>

        {error ? (
          <Alert variant="error">
            <AlertTitle>{t("decision.cannotWriteTitle")}</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {decisionBlocks.length > 0 ? (
          <div className="space-y-2 pt-2">
            <div className="text-xs font-medium text-muted-foreground">
              {t("decision.committedList", { count: decisionBlocks.length })}
            </div>
            {renderDecisionCards()}
          </div>
        ) : null}
      </div>

      <AlertDialog open={Boolean(preview)} onOpenChange={(o) => !o && setPreview(null)}>
        <AlertDialogPopup className="max-w-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("decision.modalTitle", { id: preview?.nextId ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t("decision.modalDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="mx-6 mb-4 max-h-[45vh] overflow-auto rounded-lg border border-border bg-[var(--code-background)] p-3.5">
            <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed">
              {preview?.markdownBlock}
            </pre>
          </div>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={committing} />}>
              {t("decision.editBtn")}
            </AlertDialogClose>
            <Button disabled={committing} onClick={() => void handleCommit()}>
              {committing ? t("decision.committing") : t("decision.confirmWrite")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
