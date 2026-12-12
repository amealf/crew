import { useState } from "react";
import { GripVerticalIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { WorkerModelPicker } from "~/components/common/WorkerModelPicker";
import { useI18n } from "~/i18n";
import { computeDropIndex } from "~/lib/models";
import { cn } from "~/lib/utils";
import type { CliDefaultModelsMap, ToolName } from "~/types/crew";

export interface ParticipantDraftRow {
  key: string;
  tool: ToolName;
  model: string;
}

export function ParticipantListEditor({
  rows,
  installedTools,
  defaultModels,
  allowMock = true,
  disabled = false,
  label,
  ariaPrefix = "participant",
  onAdd,
  onChangeRow,
  onRemoveRow,
  onReorder,
}: {
  rows: ParticipantDraftRow[];
  installedTools?: Set<string>;
  defaultModels?: CliDefaultModelsMap | null;
  allowMock?: boolean;
  disabled?: boolean;
  label?: string;
  ariaPrefix?: string;
  onAdd: () => void;
  onChangeRow: (key: string, next: { tool: ToolName; model: string }) => void;
  onRemoveRow: (key: string) => void;
  onReorder?: (fromIndex: number, toIndex: number) => void;
}) {
  const { t } = useI18n();
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{
    key: string;
    edge: "before" | "after";
  } | null>(null);

  const canReorder = Boolean(onReorder) && !disabled && rows.length > 1;

  const clearDrag = () => {
    setDragKey(null);
    setDropIndicator(null);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs text-muted-foreground">
          {label ?? t("models.participantsHeader")}
        </Label>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled}
          onClick={onAdd}
        >
          <PlusIcon />
          <span>{t("models.addParticipant")}</span>
        </Button>
      </div>

      <div className="space-y-1.5">
        {rows.map((row, idx) => {
          const isDragging = dragKey === row.key;
          const showBefore = dropIndicator?.key === row.key && dropIndicator.edge === "before";
          const showAfter = dropIndicator?.key === row.key && dropIndicator.edge === "after";
          return (
            <div
              key={row.key}
              data-participant-row={idx}
              draggable={canReorder}
              onDragStart={(e) => {
                if (!canReorder) return;
                setDragKey(row.key);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", row.key);
              }}
              onDragOver={(e) => {
                if (!canReorder || !dragKey || dragKey === row.key) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const rect = e.currentTarget.getBoundingClientRect();
                const edge: "before" | "after" =
                  e.clientY < rect.top + rect.height / 2 ? "before" : "after";
                const fromIdx = rows.findIndex((item) => item.key === dragKey);
                const nextIdx = computeDropIndex(fromIdx, idx, edge);
                setDropIndicator(nextIdx === null ? null : { key: row.key, edge });
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setDropIndicator((prev) => (prev?.key === row.key ? null : prev));
                }
              }}
              onDrop={(e) => {
                if (!canReorder || !dragKey || !onReorder) return;
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                const edge: "before" | "after" =
                  e.clientY < rect.top + rect.height / 2 ? "before" : "after";
                const fromIdx = rows.findIndex((item) => item.key === dragKey);
                const nextIdx = computeDropIndex(fromIdx, idx, edge);
                clearDrag();
                if (nextIdx !== null) {
                  onReorder(fromIdx, nextIdx);
                }
              }}
              onDragEnd={clearDrag}
              className={cn(
                "relative flex items-start gap-2 rounded-xl border border-border bg-[var(--surface-raised)] p-2 transition-opacity",
                isDragging && "opacity-45",
              )}
            >
              {showBefore ? (
                <div className="pointer-events-none absolute -top-1 right-2 left-2 h-0.5 rounded-full bg-foreground" />
              ) : null}
              {showAfter ? (
                <div className="pointer-events-none absolute right-2 -bottom-1 left-2 h-0.5 rounded-full bg-foreground" />
              ) : null}

              {canReorder ? (
                <button
                  type="button"
                  aria-label={t("models.dragHandleAria", {
                    label: row.model.trim() ? `${row.tool}:${row.model.trim()}` : row.tool,
                  })}
                  title={t("models.reorderDragHint")}
                  onKeyDown={(e) => {
                    if (!onReorder) return;
                    if (e.key === "ArrowUp" && idx > 0) {
                      e.preventDefault();
                      onReorder(idx, idx - 1);
                    } else if (e.key === "ArrowDown" && idx < rows.length - 1) {
                      e.preventDefault();
                      onReorder(idx, idx + 1);
                    }
                  }}
                  className="mt-1 inline-flex size-6 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground/75 transition-colors hover:bg-accent hover:text-foreground active:cursor-grabbing"
                >
                  <GripVerticalIcon className="size-3.5" />
                </button>
              ) : null}

              <WorkerModelPicker
                tool={row.tool}
                model={row.model}
                installedTools={installedTools}
                defaultModels={defaultModels}
                allowMock={allowMock}
                disabled={disabled}
                ariaPrefix={`${ariaPrefix}-${idx}`}
                onChange={(next) => onChangeRow(row.key, next)}
                className="flex-1"
              />
              <Button
                type="button"
                size="icon-sm"
                variant="ghost-muted"
                aria-label={t("models.removeParticipantAria")}
                disabled={disabled || rows.length <= 1}
                onClick={() => onRemoveRow(row.key)}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
