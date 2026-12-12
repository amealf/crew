import { useEffect, useState } from "react";
import { CheckIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { ProviderIcon } from "~/components/common/ProviderIcon";
import { useI18n } from "~/i18n";
import {
  ALL_TOOLS,
  MODEL_CATALOG,
  PRIMARY_TOOLS,
  formatCliDefaultOptionLabel,
  isPresetModel,
  isValidAgyModel,
  resolveDetectedCliDefault,
} from "~/lib/models";
import { cn } from "~/lib/utils";
import { useCrewStore } from "~/runtime/store";
import type { CliDefaultModelsMap, ParticipantConfig, ToolName } from "~/types/crew";

export function ModelPickerPopover({
  mode,
  currentParticipant,
  existingParticipants,
  installedTools,
  defaultModels: propDefaultModels,
  onSelect,
  onCancel,
  allowMock = true,
}: {
  mode: "add" | "swap";
  currentParticipant?: ParticipantConfig;
  existingParticipants: ParticipantConfig[];
  installedTools?: Set<string>;
  defaultModels?: CliDefaultModelsMap | null;
  onSelect: (next: { tool: ToolName; model: string }) => void;
  onCancel?: () => void;
  allowMock?: boolean;
}) {
  const { t } = useI18n();
  const storeDefaultModels = useCrewStore((s) => s.meta?.defaultModels);
  const defaultModels = propDefaultModels ?? storeDefaultModels;
  const initialTool = (() => {
    if (mode === "swap" && currentParticipant) return currentParticipant.tool;
    const firstInstalled = PRIMARY_TOOLS.find((tool) => installedTools?.has(tool));
    return firstInstalled ?? "claude";
  })();

  const [activeTool, setActiveTool] = useState<ToolName>(initialTool);
  const [customModel, setCustomModel] = useState(() => {
    if (
      mode === "swap" &&
      currentParticipant &&
      currentParticipant.tool === initialTool &&
      currentParticipant.model &&
      (initialTool === "mock" || !isPresetModel(initialTool, currentParticipant.model))
    ) {
      return currentParticipant.model;
    }
    return "";
  });

  useEffect(() => {
    if (mode === "swap" && currentParticipant) {
      setActiveTool(currentParticipant.tool);
      const m = currentParticipant.model ?? "";
      setCustomModel(
        m && (currentParticipant.tool === "mock" || !isPresetModel(currentParticipant.tool, m))
          ? m
          : "",
      );
    }
  }, [mode, currentParticipant?.id, currentParticipant?.tool, currentParticipant?.model]);

  const tools = allowMock ? ALL_TOOLS : PRIMARY_TOOLS;

  const isSameSpec = (a: { tool: ToolName; model?: string | null }, tool: ToolName, model: string) =>
    a.tool === tool && (a.model?.trim() ?? "") === model.trim();

  const isTakenByOther = (tool: ToolName, model: string) =>
    existingParticipants.some((p) => {
      if (mode === "swap" && currentParticipant && p.id === currentParticipant.id) {
        return false;
      }
      return isSameSpec(p, tool, model);
    });

  const isCurrentSelection = (tool: ToolName, model: string) =>
    mode === "swap" && Boolean(currentParticipant && isSameSpec(currentParticipant, tool, model));

  const presets = MODEL_CATALOG[activeTool] ?? [];
  const currentOptions = presets.filter((opt) => opt.group === "current");
  const legacyOptions = presets.filter((opt) => opt.group === "legacy");

  const trimmedCustom = customModel.trim();
  const invalidAgy = activeTool === "agy" && Boolean(trimmedCustom) && !isValidAgyModel(trimmedCustom);
  const customDuplicate = Boolean(trimmedCustom) && isTakenByOther(activeTool, trimmedCustom);
  const canSubmitCustom =
    activeTool === "mock"
      ? Boolean(trimmedCustom) && !customDuplicate
      : Boolean(trimmedCustom) && !invalidAgy && !customDuplicate;

  const renderPresetRow = (
    tool: ToolName,
    slug: string,
    label: string,
    showSlug: boolean,
    customSubtitle?: string | null,
  ) => {
    const isCur = isCurrentSelection(tool, slug);
    const taken = isTakenByOther(tool, slug);
    const subtitle = customSubtitle ?? (showSlug && slug ? slug : null);
    return (
      <button
        key={`${tool}:${slug || "__default__"}`}
        type="button"
        disabled={taken}
        onClick={() => onSelect({ tool, model: slug })}
        className={cn(
          "flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
          taken
            ? "cursor-not-allowed opacity-45"
            : isCur
              ? "bg-accent text-accent-foreground"
              : "text-foreground hover:bg-accent",
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{label}</div>
          {subtitle ? (
            <div className="truncate font-mono text-[11px] text-muted-foreground">{subtitle}</div>
          ) : null}
        </div>
        {isCur ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-foreground">
            <CheckIcon className="size-3" />
            <span>{t("meeting.pickerCurrentTag")}</span>
          </span>
        ) : taken ? (
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {t("meeting.pickerAddedTag")}
          </span>
        ) : null}
      </button>
    );
  };

  return (
    <div className="w-[310px] max-w-[calc(100vw-2.5rem)] space-y-2.5" data-model-picker-popover>
      {/* Provider Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-border/70 pb-2">
        {tools.map((tool) => {
          const active = tool === activeTool;
          const missing =
            tool !== "mock" && installedTools !== undefined && !installedTools.has(tool);
          return (
            <button
              key={tool}
              type="button"
              data-picker-tool={tool}
              onClick={() => {
                setActiveTool(tool);
                if (
                  mode === "swap" &&
                  currentParticipant &&
                  currentParticipant.tool === tool &&
                  currentParticipant.model &&
                  (tool === "mock" || !isPresetModel(tool, currentParticipant.model))
                ) {
                  setCustomModel(currentParticipant.model);
                } else {
                  setCustomModel("");
                }
              }}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                active
                  ? "bg-foreground text-background"
                  : "bg-secondary/60 text-muted-foreground hover:bg-secondary hover:text-foreground",
              )}
            >
              <ProviderIcon tool={tool} className={cn("size-3.5", active && "text-current")} />
              <span>{tool}</span>
              {missing ? (
                <span className="text-[10px] opacity-70">{t("models.toolMissingTag")}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      {activeTool === "mock" ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSubmitCustom) return;
            onSelect({ tool: "mock", model: trimmedCustom });
          }}
        >
          <div className="flex items-center gap-1.5">
            <Input
              size="compact"
              font="mono"
              value={customModel}
              aria-label={t("models.mockIdPlaceholder")}
              placeholder={t("models.mockIdPlaceholder")}
              onChange={(e) => setCustomModel(e.target.value)}
              className="flex-1"
            />
            <Button type="submit" size="xs" disabled={!canSubmitCustom}>
              {mode === "add" ? t("meeting.pickerAddBtn") : t("meeting.pickerUseBtn")}
            </Button>
          </div>
          {customDuplicate ? (
            <p className="text-[11px] text-warning-foreground">{t("err.DUPLICATE_PARTICIPANT")}</p>
          ) : null}
        </form>
      ) : (
        <div className="space-y-2">
          <div className="max-h-56 space-y-1 overflow-y-auto pr-0.5">
            {(() => {
              const detected = resolveDetectedCliDefault(activeTool, defaultModels);
              return renderPresetRow(
                activeTool,
                "",
                formatCliDefaultOptionLabel(activeTool, t("meeting.pickerCliDefault"), defaultModels),
                false,
                detected && detected.raw !== detected.label ? detected.raw : null,
              );
            })()}

            {currentOptions.length > 0 ? (
              <div className="pt-1">
                <div className="px-2.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t("models.groupCurrent")}
                </div>
                {currentOptions.map((opt) =>
                  renderPresetRow(activeTool, opt.slug, opt.label, true),
                )}
              </div>
            ) : null}

            {legacyOptions.length > 0 ? (
              <div className="pt-1">
                <div className="px-2.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t("models.groupLegacy")}
                </div>
                {legacyOptions.map((opt) =>
                  renderPresetRow(activeTool, opt.slug, opt.label, true),
                )}
              </div>
            ) : null}
          </div>

          <form
            className="space-y-1.5 border-t border-border/70 pt-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!canSubmitCustom) return;
              onSelect({ tool: activeTool, model: trimmedCustom });
            }}
          >
            <div className="flex items-center gap-1.5">
              <Input
                size="compact"
                font="mono"
                value={customModel}
                aria-invalid={invalidAgy || undefined}
                aria-label={t("models.customAria")}
                placeholder={t("models.customPlaceholder")}
                onChange={(e) => setCustomModel(e.target.value)}
                className="flex-1"
              />
              <Button type="submit" size="xs" disabled={!canSubmitCustom}>
                {mode === "add" ? t("meeting.pickerAddBtn") : t("meeting.pickerUseBtn")}
              </Button>
            </div>
            {invalidAgy ? (
              <p className="text-[11px] text-destructive-foreground">{t("models.errAgyGeminiOnly")}</p>
            ) : customDuplicate ? (
              <p className="text-[11px] text-warning-foreground">{t("err.DUPLICATE_PARTICIPANT")}</p>
            ) : null}
          </form>
        </div>
      )}

      {onCancel ? (
        <div className="flex justify-end border-t border-border/60 pt-2">
          <Button type="button" size="xs" variant="ghost-muted" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
