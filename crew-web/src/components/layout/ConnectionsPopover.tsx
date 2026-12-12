import { useEffect, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { ProviderIcon } from "~/components/common/ProviderIcon";
import {
  ToolConnectionDetailPanel,
  formatAgentDisplayName,
  formatCompactVersion,
} from "~/components/common/ToolConnectionDetails";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useI18n } from "~/i18n";
import { formatApiError } from "~/i18n/formatters";
import { cn } from "~/lib/utils";
import { api } from "~/runtime/api";
import { useCrewStore } from "~/runtime/store";
import type { EnvCheckResult, ToolName } from "~/types/crew";

export function ConnectionsPopover() {
  const { t } = useI18n();
  const meta = useCrewStore((s) => s.meta);
  const sseConnected = useCrewStore((s) => s.sseConnected);
  const openDiagnostics = useCrewStore((s) => s.openDiagnostics);
  const [connPopoverOpen, setConnPopoverOpen] = useState(false);
  const [expandedConnTool, setExpandedConnTool] = useState<ToolName | null>(null);
  const [envStatus, setEnvStatus] = useState<EnvCheckResult | null>(null);
  const [envLoading, setEnvLoading] = useState(false);
  const [envError, setEnvError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!connPopoverOpen) return;
    let active = true;
    setEnvLoading(true);
    setEnvError(null);
    api.getEnv({ refresh: refresh > 0 }).then((result) => {
      if (!active) return;
      setEnvStatus(result);
    }).catch((err) => {
      if (active) setEnvError(formatApiError(err, t));
    }).finally(() => {
      if (active) setEnvLoading(false);
    });
    return () => { active = false; };
  }, [connPopoverOpen, meta?.cwd, refresh, t]);

  return (
    <Popover
      open={connPopoverOpen}
      onOpenChange={(nextOpen) => {
        setConnPopoverOpen(nextOpen);
        if (!nextOpen) {
          setExpandedConnTool(null);
          setRefresh(0);
          setEnvStatus(null);
          setEnvError(null);
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-sse-indicator
                  aria-label={t("sidebar.connectionsTitle")}
                  className={cn(
                    "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-sidebar-row-hover focus-visible:outline-2 focus-visible:outline-ring",
                    connPopoverOpen && "bg-sidebar-row-selected",
                  )}
                />
              }
            />
          }
        >
          <span
            className={cn(
              "inline-block size-2.5 rounded-full transition-transform",
              sseConnected ? "bg-success" : "bg-warning animate-pulse",
            )}
          />
        </TooltipTrigger>
        <TooltipPopup side="top" align="end">
          {sseConnected ? t("sidebar.sseConnected") : t("sidebar.sseReconnecting")}
        </TooltipPopup>
      </Tooltip>

      <PopoverPopup
        side="top"
        align="end"
        sideOffset={8}
        data-connections-popover
        className="w-[404px] max-w-[calc(100vw-24px)] max-h-[82vh] space-y-3 overflow-y-auto p-3.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13.5px] font-semibold text-popover-foreground">
            {t("sidebar.connectionsTitle")}
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            disabled={envLoading}
            aria-label={t("sidebar.connectionsRefreshAria")}
            onClick={() => setRefresh((n) => n + 1)}
          >
            <RefreshCwIcon className={cn("size-3.5", envLoading && "animate-spin")} />
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-1.5 text-xs">
          <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/55 px-2.5 py-1.5">
            <span className="text-[11px] text-muted-foreground">
              {t("sidebar.connectionsLiveStream")}
            </span>
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-popover-foreground">
              <span
                className={cn(
                  "size-2 rounded-full",
                  sseConnected ? "bg-success" : "bg-warning animate-pulse",
                )}
              />
              <span>
                {sseConnected ? t("sidebar.statusOnline") : t("sidebar.statusOffline")}
              </span>
            </span>
          </div>

          <div className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/55 px-2.5 py-1.5">
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {t("sidebar.connectionsWorkspace")}
            </span>
            <span className="inline-flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-popover-foreground">
              <span className="truncate">
                {meta?.hasProject
                  ? meta.projectName || meta.cwd
                  : t("sidebar.noProject")}
              </span>
            </span>
          </div>
        </div>

        <div className="space-y-1.5 border-t border-border/65 pt-2.5">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("sidebar.connectionsToolsHeading")}
            </span>
            <span className="text-[11px] text-muted-foreground">
              Sign-in unverified
            </span>
          </div>
          {envLoading && !envStatus ? (
            <div className="flex items-center gap-2 px-1.5 py-2 text-xs text-muted-foreground">
              <Spinner size="xs" />
              <span>{t("sidebar.connectionsChecking")}</span>
            </div>
          ) : envError ? (
            <p className="px-1.5 py-1 text-xs text-destructive-foreground">{envError}</p>
          ) : (
            <div className="space-y-1.5 text-xs">
              {(envStatus?.tools ?? []).map((item) => {
                const isExpanded = expandedConnTool === item.tool;
                const shortVer = item.installed ? formatCompactVersion(item.version) : null;
                return (
                  <div
                    key={item.tool}
                    className={cn(
                      "overflow-hidden rounded-xl border transition-colors",
                      isExpanded
                        ? "border-border/85 bg-[var(--surface-raised)]/75 shadow-xs"
                        : "border-border/45 bg-background/30 hover:border-border/80",
                    )}
                  >
                    <button
                      type="button"
                      data-connection-tool={item.tool}
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedConnTool((prev) => (prev === item.tool ? null : item.tool))
                      }
                      className={cn(
                        "flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors hover:bg-accent/55 focus-visible:outline-2 focus-visible:outline-ring",
                        isExpanded && "bg-accent/30",
                      )}
                    >
                      <span className="inline-flex min-w-0 items-center gap-2 text-popover-foreground">
                        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border/60 bg-background/85">
                          <ProviderIcon tool={item.tool} className="size-3.5 shrink-0" />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-[12.5px] font-medium leading-tight">
                            {formatAgentDisplayName(item.tool)}
                          </span>
                          {item.installed ? (
                            <span className="mt-0.5 block truncate text-[11px] leading-tight text-muted-foreground">
                              {[shortVer, item.connection?.shortMethod].filter(Boolean).join(" · ")}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] text-muted-foreground tabular-nums">
                        <span
                          data-connection-method={item.tool}
                          className={cn(
                            "rounded-md border px-2 py-0.5 text-[11px] font-medium",
                            item.installed
                              ? "border-border/75 bg-background/85 text-foreground/95"
                              : "border-transparent text-muted-foreground",
                          )}
                        >
                          {item.installed ? t("sidebar.connectionsInstalled") : item.error ? "Check failed" : t("sidebar.connectionsMissing")}
                        </span>
                        {isExpanded ? (
                          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                        ) : (
                          <ChevronRightIcon className="size-3.5 text-muted-foreground" />
                        )}
                      </span>
                    </button>
                    {isExpanded ? (
                      <ToolConnectionDetailPanel
                        compact
                        item={item}
                        defaultModels={envStatus?.defaultModels}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border/65 pt-2">
          <span className="text-[11px] text-muted-foreground" role="status">
            {envLoading ? "Checking…" : !envError && envStatus?.checkedAt
              ? "Checked " + new Date(envStatus.checkedAt).toLocaleTimeString("en-US", {
                  hour: "numeric", minute: "2-digit", second: "2-digit",
                })
              : null}
          </span>
          <button
            type="button"
            onClick={() => {
              setConnPopoverOpen(false);
              openDiagnostics(expandedConnTool ?? undefined);
            }}
            className="cursor-pointer rounded px-1.5 py-0.5 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {t("sidebar.connectionsOpenSettings")}
          </button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
