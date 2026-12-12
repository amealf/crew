import { useState, type ReactNode } from "react";
import { CheckIcon, CopyIcon, GitBranchIcon, PanelLeftIcon } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useI18n } from "~/i18n";
import { formatApiError } from "~/i18n/formatters";
import { cn } from "~/lib/utils";
import { useCrewStore } from "~/runtime/store";

export function WorkspaceTopbar({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  const { t } = useI18n();
  const { meta, runs, jobs, setProjectDialogOpen, switchBranch, sidebarOpen, setSidebarOpen } = useCrewStore(
    useShallow((s) => ({
      sidebarOpen: s.sidebarOpen,
      setSidebarOpen: s.setSidebarOpen,
      meta: s.meta,
      runs: s.runs,
      jobs: s.jobs,
      setProjectDialogOpen: s.setProjectDialogOpen,
      switchBranch: s.switchBranch,
    })),
  );
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [branchPopoverOpen, setBranchPopoverOpen] = useState(false);
  const [branchTooltipOpen, setBranchTooltipOpen] = useState(false);
  const [copiedBranch, setCopiedBranch] = useState(false);

  const projectLabel = meta?.hasProject
    ? (meta.projectName ?? t("topbar.currentProjectFallback"))
    : t("sidebar.noProject");

  const branch = meta?.hasProject ? meta.branch : null;
  const onCrewBranch = Boolean(branch && branch.startsWith("crew/"));
  const matchingRun = onCrewBranch ? runs.find((r) => r.branch === branch) : undefined;
  const switchTarget =
    matchingRun?.originalBranch && matchingRun.originalBranch !== "HEAD"
      ? matchingRun.originalBranch
      : "main";
  const hasRunningJobs = jobs.some((j) => j.status === "running");
  const hasBlockingRelay =
    hasRunningJobs ||
    runs.some((r) => r.status === "running" || r.status === "waiting_approval") ||
    Boolean(
      matchingRun &&
        matchingRun.status === "stopped" &&
        matchingRun.stopReason !== "abandoned",
    );

  const handleSwitchBack = async () => {
    setSwitchError(null);
    setSwitching(true);
    try {
      await switchBranch(switchTarget);
      setBranchPopoverOpen(false);
    } catch (err) {
      setSwitchError(formatApiError(err, t, "topbar.switchBackFailed"));
      setBranchPopoverOpen(true);
    } finally {
      setSwitching(false);
    }
  };

  const handleCopyBranch = () => {
    if (!branch) return;
    void navigator.clipboard.writeText(branch).catch(() => {});
    setCopiedBranch(true);
    window.setTimeout(() => setCopiedBranch(false), 1500);
  };

  return (
    <header className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between gap-3 border-b border-border/80 bg-background px-3.5 sm:px-5">
      {!sidebarOpen ? (
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={t("sidebar.expandAria")}
          title={t("topbar.toggleSidebar")}
          onClick={() => setSidebarOpen(true)}
          className="-mr-1 shrink-0"
        >
          <PanelLeftIcon className="size-[18px]" />
        </Button>
      ) : null}
      <nav aria-label={t("topbar.breadcrumbAria")} className="min-w-0 flex-1">
        <ol className="m-0 flex min-w-0 list-none items-center gap-1.5 p-0 text-[14.5px]">
          <li className="flex shrink-0 items-center">
            <button
              type="button"
              onClick={() => setProjectDialogOpen(true)}
              title={t("topbar.switchProjectTitle")}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="max-w-44 truncate">{projectLabel}</span>
            </button>
          </li>
          <li aria-hidden="true" className="shrink-0 text-icon-muted">
            /
          </li>
          <li aria-current="page" className="flex min-w-0 flex-1 items-center gap-2">
            <span className="truncate font-semibold text-foreground">{title}</span>
            {subtitle}
          </li>
        </ol>
      </nav>

      <div className="flex shrink-0 items-center gap-2">
        {branch ? (
          onCrewBranch ? (
            <div data-topbar-branch className="hidden sm:inline-flex items-center gap-1.5">
              <Popover
                open={branchPopoverOpen}
                onOpenChange={(next) => {
                  setBranchPopoverOpen(next);
                  if (next) setBranchTooltipOpen(false);
                }}
              >
                <Tooltip
                  open={branchPopoverOpen ? false : branchTooltipOpen}
                  onOpenChange={setBranchTooltipOpen}
                >
                  <TooltipTrigger
                    render={
                      <PopoverTrigger
                        render={
                          <button
                            type="button"
                            data-topbar-branch-trigger
                            className={cn(
                              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border/80 bg-transparent px-2 text-[12.5px] font-medium text-muted-foreground transition-colors hover:border-foreground/22 hover:bg-accent hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              branchPopoverOpen && "border-foreground/22 bg-accent text-foreground",
                            )}
                          />
                        }
                      />
                    }
                  >
                    <GitBranchIcon
                      className={cn(
                        "size-3.5 shrink-0",
                        hasBlockingRelay ? "text-info-foreground" : "text-muted-foreground",
                      )}
                    />
                    <span>
                      {hasBlockingRelay
                        ? t("topbar.isolatedBranchLabel")
                        : t("topbar.relayBranchLabel")}
                    </span>
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">
                    {hasBlockingRelay
                      ? t("topbar.isolatedBranchTooltip", { target: switchTarget })
                      : t("topbar.relayBranchTooltip", { target: switchTarget })}
                  </TooltipPopup>
                </Tooltip>

                <PopoverPopup side="bottom" align="end" className="w-80 space-y-3 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-popover-foreground">
                      <GitBranchIcon
                        className={cn(
                          "size-3.5 shrink-0",
                          hasBlockingRelay ? "text-info-foreground" : "text-muted-foreground",
                        )}
                      />
                      <span>
                        {hasBlockingRelay
                          ? t("topbar.isolatedBranchTitle")
                          : t("topbar.relayBranchTitle")}
                      </span>
                    </div>
                    {hasBlockingRelay ? (
                      <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-secondary-foreground">
                        {t("topbar.isolatedBranchBadge")}
                      </span>
                    ) : null}
                  </div>

                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {hasBlockingRelay
                      ? t("topbar.isolatedBranchExplain", { target: switchTarget })
                      : t("topbar.relayBranchExplain", { target: switchTarget })}
                  </p>

                  <div className="space-y-1.5 rounded-lg border border-border/70 bg-[var(--surface-raised)] px-2.5 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="shrink-0 text-muted-foreground">
                        {t("topbar.branchCurrentLabel")}
                      </span>
                      <div className="flex min-w-0 items-center gap-1">
                        <code className="truncate font-mono text-[11.5px] text-foreground">
                          {branch}
                        </code>
                        <button
                          type="button"
                          aria-label={t("topbar.copyBranchAria")}
                          onClick={handleCopyBranch}
                          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        >
                          {copiedBranch ? (
                            <CheckIcon className="size-3 text-success-foreground" />
                          ) : (
                            <CopyIcon className="size-3" />
                          )}
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="shrink-0 text-muted-foreground">
                        {t("topbar.branchBaseLabel")}
                      </span>
                      <code className="truncate font-mono text-[11.5px] text-foreground">
                        {switchTarget}
                      </code>
                    </div>
                  </div>

                  {switchError ? (
                    <p className="text-xs text-destructive-foreground">{switchError}</p>
                  ) : null}

                  {!hasBlockingRelay ? (
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        data-topbar-switch-back
                        size="xs"
                        variant="outline"
                        disabled={switching}
                        onClick={() => void handleSwitchBack()}
                      >
                        {t("topbar.switchBackToBtn", { branch: switchTarget })}
                      </Button>
                    </div>
                  ) : null}
                </PopoverPopup>
              </Popover>
            </div>
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <div
                    data-topbar-branch
                    className="hidden sm:inline-flex h-7 items-center gap-1.5 rounded-md border border-border/80 bg-transparent px-2 text-[12.5px] font-medium text-muted-foreground"
                  />
                }
              >
                <GitBranchIcon className="size-3.5 shrink-0" />
                <span className="max-w-40 truncate">{branch}</span>
              </TooltipTrigger>
              <TooltipPopup side="bottom">{t("topbar.branchTitle", { branch })}</TooltipPopup>
            </Tooltip>
          )
        ) : null}

        {actions ? (
          <div className="flex shrink-0 items-center gap-1.5 border-l border-border/70 pl-2.5">
            {actions}
          </div>
        ) : null}
      </div>
    </header>
  );
}
