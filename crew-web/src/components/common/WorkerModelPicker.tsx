import { useEffect, useRef, useState } from "react";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { ProviderIcon } from "~/components/common/ProviderIcon";
import { useI18n } from "~/i18n";
import {
  ALL_TOOLS,
  MODEL_CATALOG,
  PRIMARY_TOOLS,
  formatCliDefaultOptionLabel,
  getModelDisplayLabel,
  isPresetModel,
  isValidAgyModel,
} from "~/lib/models";
import { cn } from "~/lib/utils";
import { useCrewStore } from "~/runtime/store";
import type { CliDefaultModelsMap, ToolName } from "~/types/crew";

const DEFAULT_SENTINEL = "__default__";
const CUSTOM_SENTINEL = "__custom__";

export interface WorkerModelPickerProps {
  tool: ToolName;
  model: string;
  onChange: (next: { tool: ToolName; model: string }) => void;
  disabled?: boolean;
  hideToolSelect?: boolean;
  compact?: boolean;
  installedTools?: Set<string>;
  defaultModels?: CliDefaultModelsMap | null;
  allowMock?: boolean;
  ariaPrefix?: string;
  className?: string;
}

export function WorkerModelPicker({
  tool,
  model,
  onChange,
  disabled = false,
  hideToolSelect = false,
  compact = false,
  installedTools,
  defaultModels: propDefaultModels,
  allowMock = true,
  ariaPrefix,
  className,
}: WorkerModelPickerProps) {
  const { t } = useI18n();
  const storeDefaultModels = useCrewStore((s) => s.meta?.defaultModels);
  const defaultModels = propDefaultModels ?? storeDefaultModels;
  const [customMode, setCustomMode] = useState(
    () => tool !== "mock" && Boolean(model) && !isPresetModel(tool, model),
  );
  const prevToolRef = useRef<ToolName>(tool);

  useEffect(() => {
    const toolChanged = prevToolRef.current !== tool;
    prevToolRef.current = tool;
    if (tool === "mock") {
      setCustomMode(false);
      return;
    }
    if (model) {
      setCustomMode(!isPresetModel(tool, model));
    } else if (toolChanged) {
      setCustomMode(false);
    }
  }, [tool, model]);

  const toolOptions = allowMock ? ALL_TOOLS : PRIMARY_TOOLS;
  const presets = MODEL_CATALOG[tool] ?? [];
  const currentOptions = presets.filter((opt) => opt.group === "current");
  const legacyOptions = presets.filter((opt) => opt.group === "legacy");
  const invalidAgyModel = tool === "agy" && Boolean(model.trim()) && !isValidAgyModel(model);

  const modelSelectValue =
    customMode || (Boolean(model) && !isPresetModel(tool, model))
      ? CUSTOM_SENTINEL
      : model
        ? model
        : DEFAULT_SENTINEL;

  const cliDefaultLabel = formatCliDefaultOptionLabel(
    tool,
    t("models.defaultOption"),
    defaultModels,
  );

  const modelTriggerLabel =
    modelSelectValue === CUSTOM_SENTINEL
      ? model.trim()
        ? `${model.trim()}`
        : t("models.customOption")
      : getModelDisplayLabel(tool, model, cliDefaultLabel);

  return (
    <div
      data-worker-picker={ariaPrefix}
      className={cn(
        "flex min-w-0 items-center gap-1.5",
        compact ? "flex-nowrap" : "flex-wrap",
        className,
      )}
    >
      {!hideToolSelect ? (
        <Select
          value={tool}
          disabled={disabled}
          onValueChange={(next) => {
            if (!next) return;
            const nextTool = next as ToolName;
            setCustomMode(false);
            onChange({ tool: nextTool, model: "" });
          }}
        >
          <SelectTrigger
            size={compact ? "compact" : "sm"}
            aria-label={ariaPrefix ? `${ariaPrefix} tool` : t("models.toolAria")}
            className={compact ? "w-[104px] min-w-[96px] shrink-0" : "w-[120px] min-w-[110px] shrink-0"}
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <ProviderIcon tool={tool} className="size-3.5 shrink-0" />
              <SelectValue>{tool}</SelectValue>
            </span>
          </SelectTrigger>
          <SelectPopup matchTriggerWidth={false}>
            {toolOptions.map((item) => {
              const missing =
                item !== "mock" && installedTools !== undefined && !installedTools.has(item);
              return (
                <SelectItem key={item} value={item}>
                  <span className="inline-flex items-center gap-2">
                    <ProviderIcon tool={item} className="size-3.5 shrink-0" />
                    <span className="font-medium">{item}</span>
                    {missing ? (
                      <span className="text-[11px] text-muted-foreground">
                        {t("models.toolMissingTag")}
                      </span>
                    ) : null}
                  </span>
                </SelectItem>
              );
            })}
          </SelectPopup>
        </Select>
      ) : null}

      {tool === "mock" ? (
        <Input
          size="compact"
          font="mono"
          disabled={disabled}
          aria-label={ariaPrefix ? `${ariaPrefix} mock id` : t("models.mockIdPlaceholder")}
          value={model}
          onChange={(e) => onChange({ tool, model: e.target.value })}
          placeholder={t("models.mockIdPlaceholder")}
          className="min-w-[140px] flex-1"
        />
      ) : (
        <>
          <Select
            value={modelSelectValue}
            disabled={disabled}
            onValueChange={(next) => {
              if (!next) return;
              if (next === DEFAULT_SENTINEL) {
                setCustomMode(false);
                onChange({ tool, model: "" });
              } else if (next === CUSTOM_SENTINEL) {
                setCustomMode(true);
                if (isPresetModel(tool, model)) {
                  onChange({ tool, model: "" });
                }
              } else {
                setCustomMode(false);
                onChange({ tool, model: next });
              }
            }}
          >
            <SelectTrigger
              size={compact ? "compact" : "sm"}
              aria-label={ariaPrefix ? `${ariaPrefix} model` : t("models.modelAria")}
              className={compact ? "min-w-[130px] flex-1" : "min-w-[168px] flex-1"}
            >
              <SelectValue>{modelTriggerLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup matchTriggerWidth={false}>
              <SelectItem value={DEFAULT_SENTINEL}>{cliDefaultLabel}</SelectItem>
              {currentOptions.length > 0 ? (
                <SelectGroup>
                  <SelectGroupLabel>{t("models.groupCurrent")}</SelectGroupLabel>
                  {currentOptions.map((opt) => (
                    <SelectItem key={opt.slug} value={opt.slug}>
                      <span className="flex items-center justify-between gap-3">
                        <span>{opt.label}</span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {opt.slug}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              ) : null}
              {legacyOptions.length > 0 ? (
                <SelectGroup>
                  <SelectGroupLabel>{t("models.groupLegacy")}</SelectGroupLabel>
                  {legacyOptions.map((opt) => (
                    <SelectItem key={opt.slug} value={opt.slug}>
                      <span className="flex items-center justify-between gap-3">
                        <span>{opt.label}</span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {opt.slug}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              ) : null}
              <SelectItem value={CUSTOM_SENTINEL}>{t("models.customOption")}</SelectItem>
            </SelectPopup>
          </Select>

          {customMode ? (
            <Input
              size="compact"
              font="mono"
              disabled={disabled}
              aria-invalid={invalidAgyModel || undefined}
              aria-label={ariaPrefix ? `${ariaPrefix} custom model` : t("models.customAria")}
              value={model}
              onChange={(e) => onChange({ tool, model: e.target.value })}
              placeholder={t("models.customPlaceholder")}
              className="min-w-[150px] flex-1"
            />
          ) : null}
        </>
      )}
      {invalidAgyModel ? (
        <p className="basis-full text-[11px] text-destructive-foreground">
          {t("models.errAgyGeminiOnly")}
        </p>
      ) : null}
    </div>
  );
}
