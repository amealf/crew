import { useEffect, useMemo, useState } from "react";
import { BookOpenIcon, GitCompareArrowsIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "~/components/ui/empty";
import { useI18n } from "~/i18n";
import { parseRawDecisionsMarkdown } from "~/lib/relay-roles";
import { api } from "~/runtime/api";
import { useCrewStore } from "~/runtime/store";
import type { DecisionEntry } from "~/types/crew";
import { MarkdownView } from "./MarkdownView";

export function DecisionsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const openNewRelayFromDecision = useCrewStore((s) => s.openNewRelayFromDecision);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [raw, setRaw] = useState("");
  const [entries, setEntries] = useState<DecisionEntry[]>([]);
  const [exists, setExists] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getDecisions()
      .then((res) => {
        if (!active) return;
        setExists(res.exists);
        setRaw(res.raw);
        setEntries(res.entries ?? []);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : t("decisions.loadError"));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  const decisionCards = useMemo(
    () => parseRawDecisionsMarkdown(raw, entries),
    [raw, entries],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("decisions.title")}</DialogTitle>
          <DialogDescription>{t("decisions.desc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="max-h-[68vh]">
          {loading ? (
            <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
              <Spinner size="sm" />
              <span>{t("decisions.loading")}</span>
            </div>
          ) : error ? (
            <p className="text-sm text-destructive-foreground">{error}</p>
          ) : !exists || !raw.trim() ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BookOpenIcon />
                </EmptyMedia>
                <EmptyTitle>{t("decisions.emptyTitle")}</EmptyTitle>
                <EmptyDescription>{t("decisions.emptyDesc")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : decisionCards.length > 0 ? (
            <div className="space-y-3">
              {decisionCards.map((entry, idx) => (
                <article
                  key={`${entry.record.id}-${idx}`}
                  data-decision-card={entry.record.id}
                  className="group relative rounded-xl border border-border/75 bg-card p-4 transition-colors hover:border-foreground/25"
                >
                  <div className="pointer-events-none absolute top-3 right-3 z-10 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-decision-run-btn={entry.record.id}
                      title={t("decision.runAsRelayTooltip")}
                      onClick={() => openNewRelayFromDecision(entry)}
                      className="bg-background/95 shadow-xs backdrop-blur-xs hover:border-foreground/30"
                    >
                      <GitCompareArrowsIcon className="size-3.5" />
                      <span>{t("decision.runAsRelayBtn")}</span>
                    </Button>
                  </div>
                  <MarkdownView content={entry.block} />
                </article>
              ))}
            </div>
          ) : (
            <MarkdownView content={raw} />
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
