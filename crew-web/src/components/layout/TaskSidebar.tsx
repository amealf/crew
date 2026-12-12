import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ArrowUpDownIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PanelLeftIcon,
  PlusIcon,
  CopyIcon,
  FolderGit2Icon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchIcon,
  GitCompareArrowsIcon,
  MessagesSquareIcon,
  PencilIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  SquarePenIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { Alert, AlertDescription } from "~/components/ui/alert";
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
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "~/components/ui/context-menu";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Spinner } from "~/components/ui/spinner";
import {
  Tooltip,
  TooltipPopup,
  TooltipProvider,
  TooltipScrollDismissArea,
  TooltipTrigger,
} from "~/components/ui/tooltip";
import { CrewMark } from "~/components/common/CrewMark";
import { ProviderIcon } from "~/components/common/ProviderIcon";
import { ConnectionsPopover } from "./ConnectionsPopover";
import { useI18n } from "~/i18n";
import { formatApiError, formatRelayProgress } from "~/i18n/formatters";
import { formatParticipantDisplayName, resolveDetectedCliDefault } from "~/lib/models";
import { cn, formatCrewLogPath } from "~/lib/utils";
import { api } from "~/runtime/api";
import { normalizeProjectKey, useCrewStore, type SidebarSort } from "~/runtime/store";
import type {
  MeetingListItem,
  RecentProjectItem,
  RunListItem,
} from "~/types/crew";

type UnifiedItem =
  | {
      kind: "meeting";
      id: string;
      title: string;
      createdAt: string;
      updatedAt: string;
      raw: MeetingListItem;
    }
  | {
      kind: "run";
      id: string;
      title: string;
      createdAt: string;
      updatedAt: string;
      raw: RunListItem;
    };

function compactRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "now";
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d`;
  return new Date(ts).toLocaleDateString("en-US");
}

function isDefaultBranch(branch: string): boolean {
  return branch === "main" || branch === "master" || branch === "trunk" || branch === "develop";
}

function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return (
    a.trim().replace(/[\\/]+$/, "").toLowerCase() ===
    b.trim().replace(/[\\/]+$/, "").toLowerCase()
  );
}

function relayItemTitle(goal: string | undefined, task: string): string {
  const firstLine = (goal ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine || task;
}

function itemStatusInfo(
  item: UnifiedItem,
  t: ReturnType<typeof useI18n>["t"],
): {
  mode: "working" | "waiting" | "done" | "error" | "idle";
  label: string;
} {
  if (item.kind === "meeting") {
    if (item.raw.status === "done" && item.raw.partial) {
      const { answeredCount, participantCount } = item.raw;
      const label = answeredCount != null && participantCount && answeredCount < participantCount
        ? answeredCount + "/" + participantCount + " replies"
        : "Summary failed";
      return { mode: "waiting", label };
    }
    switch (item.raw.status) {
      case "running":
        return { mode: "working", label: t("sidebar.statusRunning") };
      case "interrupted":
        return { mode: "waiting", label: t("sidebar.statusInterrupted") };
      case "failed":
        return { mode: "error", label: t("sidebar.statusFailed") };
      default:
        return { mode: "idle", label: compactRelativeTime(item.updatedAt) };
    }
  }
  switch (item.raw.status) {
    case "running":
      return { mode: "working", label: t("sidebar.statusRunning") };
    case "waiting_approval":
      return {
        mode: "waiting",
        label:
          item.raw.approvalStage === "review"
            ? t("sidebar.statusWaitingReview")
            : t("sidebar.statusWaitingApprove"),
      };
    case "approved":
      return {
        mode: "done",
        label: item.raw.mergedAt ? t("sidebar.statusMerged") : t("sidebar.statusApproved"),
      };
    case "error":
      return { mode: "error", label: t("sidebar.statusError") };
    default:
      return { mode: "waiting", label: t("sidebar.statusStopped") };
  }
}

export function TaskSidebar({
  onItemSelected,
  onCollapse,
}: {
  onItemSelected?: () => void;
  onCollapse?: () => void;
}) {
  const { t } = useI18n();
  const {
    meta,
    meetings,
    corruptMeetings,
    runs,
    projectOverviews,
    selected,
    sidebarSort,
    searchQuery,
    setSidebarSort,
    setSearchQuery,
    selectItemInProject,
    openNewDialogInProject,
    deleteItem,
    selectProject,
    refreshMeetings,
    refreshRuns,
    refreshLists,
    refreshProjectOverviews,
    refreshSelected,
    openNewDialog,
    setProjectDialogOpen,
    setSettingsOpen,
    initCurrentProject,
  } = useCrewStore(
    useShallow((s) => ({
      meta: s.meta,
      meetings: s.meetings,
      corruptMeetings: s.corruptMeetings,
      runs: s.runs,
      projectOverviews: s.projectOverviews,
      selected: s.selected,
      sidebarSort: s.sidebarSort,
      searchQuery: s.searchQuery,
      setSidebarSort: s.setSidebarSort,
      setSearchQuery: s.setSearchQuery,
      selectItemInProject: s.selectItemInProject,
      openNewDialogInProject: s.openNewDialogInProject,
      deleteItem: s.deleteItem,
      selectProject: s.selectProject,
      refreshMeetings: s.refreshMeetings,
      refreshRuns: s.refreshRuns,
      refreshLists: s.refreshLists,
      refreshProjectOverviews: s.refreshProjectOverviews,
      refreshSelected: s.refreshSelected,
      openNewDialog: s.openNewDialog,
      setProjectDialogOpen: s.setProjectDialogOpen,
      setSettingsOpen: s.setSettingsOpen,
      initCurrentProject: s.initCurrentProject,
    })),
  );

  const [initBusy, setInitBusy] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const sidebarSearchRequested = useCrewStore((s) => s.sidebarSearchRequested);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>(() => {
    const k = normalizeProjectKey(meta?.cwd);
    return k ? { [k]: true } : {};
  });
  const [hoveredProjectCwd, setHoveredProjectCwd] = useState<string | null>(null);
  const [hoveredItemKey, setHoveredItemKey] = useState<string | null>(null);

  useEffect(() => {
    if (!sidebarSearchRequested) return;
    setSearchOpen(true);
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
    useCrewStore.setState({ sidebarSearchRequested: false });
  }, [sidebarSearchRequested]);

  useEffect(() => {
    const activeKey = normalizeProjectKey(meta?.cwd);
    if (!activeKey) return;
    setExpandedProjects((prev) =>
      Object.prototype.hasOwnProperty.call(prev, activeKey) ? prev : { ...prev, [activeKey]: true },
    );
  }, [meta?.cwd]);

  const [renameTarget, setRenameTarget] = useState<{
    cwd: string;
    kind: "meeting" | "run";
    id: string;
    title: string;
  } | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<{
    cwd: string;
    kind: "meeting" | "run";
    id: string;
    title: string;
  } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const copyText = (text: string) => {
    void navigator.clipboard.writeText(text).catch(() => {});
  };

  const openRenameDialog = (item: UnifiedItem, projCwd: string) => {
    setRenameTarget({ cwd: projCwd, kind: item.kind, id: item.id, title: item.title });
    setRenameValue(item.title);
    setRenameError(null);
  };

  const handleConfirmRename = async () => {
    if (!renameTarget) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenameError(t("dialog.renameErrEmpty"));
      return;
    }
    if (Array.from(trimmed).length > 120 || /[\r\n]/.test(trimmed)) {
      setRenameError(t("dialog.renameErrTooLong"));
      return;
    }
    setRenameError(null);
    setRenaming(true);
    try {
      if (!samePath(renameTarget.cwd, meta?.cwd)) {
        await selectProject(renameTarget.cwd);
      }
      if (renameTarget.kind === "meeting") {
        await api.updateMeeting(renameTarget.id, { title: trimmed });
        await refreshMeetings();
      } else {
        await api.updateRun(renameTarget.id, { title: trimmed });
        await refreshRuns();
      }
      if (selected?.kind === renameTarget.kind && selected?.id === renameTarget.id) {
        await refreshSelected();
      }
      setRenameTarget(null);
    } catch (err) {
      setRenameError(formatApiError(err, t));
    } finally {
      setRenaming(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteError(null);
    setDeleting(true);
    try {
      if (!samePath(deleteTarget.cwd, meta?.cwd)) {
        await selectProject(deleteTarget.cwd);
      }
      await deleteItem({ kind: deleteTarget.kind, id: deleteTarget.id });
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(formatApiError(err, t));
    } finally {
      setDeleting(false);
    }
  };

  const toggleProjectExpanded = (projCwd: string) => {
    const key = normalizeProjectKey(projCwd);
    if (!key) return;
    setExpandedProjects((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const sortOptions: Array<{ value: SidebarSort; label: string }> = [
    { value: "updated", label: t("sidebar.sortUpdated") },
    { value: "created", label: t("sidebar.sortCreated") },
    { value: "name", label: t("sidebar.sortName") },
  ];

  const currentSortLabel =
    sortOptions.find((o) => o.value === sidebarSort)?.label ?? t("sidebar.sortUpdated");

  const buildUnifiedItems = (
    projMeetings: MeetingListItem[],
    projRuns: RunListItem[],
  ): UnifiedItem[] => {
    const q = searchQuery.trim().toLowerCase();
    const list: UnifiedItem[] = [
      ...projMeetings.map((m) => ({
        kind: "meeting" as const,
        id: m.meetingId,
        title: m.title || m.meetingId,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
        raw: m,
      })),
      ...projRuns.map((r) => ({
        kind: "run" as const,
        id: r.runId,
        title: r.title || relayItemTitle(r.goal, r.task),
        createdAt: r.startedAt,
        updatedAt: r.updatedAt,
        raw: r,
      })),
    ].filter((item) => {
      if (!q) return true;
      const extra = item.kind === "run" ? item.raw.goal : "";
      return (
        item.title.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        extra.toLowerCase().includes(q)
      );
    });

    list.sort((a, b) => {
      if (sidebarSort === "name") {
        return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
      }
      if (sidebarSort === "created") {
        return Date.parse(b.createdAt) - Date.parse(a.createdAt);
      }
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });

    return list;
  };

  // Keep all projects in a fixed, stable order so clicking a project expands it in place without jumping.
  const allProjects: RecentProjectItem[] = useMemo(() => {
    const items: RecentProjectItem[] = [];
    const seen = new Set<string>();
    const addProject = (proj: RecentProjectItem) => {
      const key = proj.cwd.trim().replace(/[\\/]+$/, "").toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      items.push(proj);
    };
    for (const proj of meta?.recentProjects ?? []) {
      addProject(proj);
    }
    if (meta?.hasProject && meta.cwd) {
      addProject({
        cwd: meta.cwd,
        name: meta.projectName || meta.cwd,
        lastOpenedAt: "",
      });
    }
    return items.sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
        a.cwd.localeCompare(b.cwd, undefined, { sensitivity: "base" }),
    );
  }, [meta?.recentProjects, meta?.hasProject, meta?.cwd, meta?.projectName]);

  const renderItemHoverPreview = (item: UnifiedItem, bottomLeft: string, statusLabel: string) => {
    const defaultModels = meta?.defaultModels;
    const formattedDate = Number.isFinite(Date.parse(item.updatedAt))
      ? new Date(item.updatedAt).toLocaleString("en-US", {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "";

    return (
      <div className="w-64 space-y-2 py-1">
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 font-medium">
            {item.kind === "meeting" ? (
              <MessagesSquareIcon className="size-3.5 text-foreground/80" />
            ) : (
              <GitCompareArrowsIcon className="size-3.5 text-sky-600 dark:text-sky-400" />
            )}
            <span>
              {item.kind === "meeting" ? t("sidebar.kindMeeting") : t("sidebar.kindRun")}
            </span>
          </span>
          <span>{statusLabel || formattedDate}</span>
        </div>

        <div className="text-[13.5px] font-semibold leading-snug text-popover-foreground">
          {item.title}
        </div>

        <div className="text-xs text-muted-foreground">{bottomLeft}</div>

        {item.kind === "meeting" && item.raw.participants.length > 0 ? (
          <div className="space-y-1 border-t border-border/60 pt-1.5">
            <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {t("sidebar.hoverParticipants")}
            </div>
            <div className="flex flex-wrap gap-1">
              {item.raw.participants.map((p) => (
                <span
                  key={p.id}
                  className="inline-flex items-center gap-1 rounded bg-secondary px-1.5 py-0.5 text-xs text-foreground"
                >
                  <ProviderIcon tool={p.tool} className="size-3.5 shrink-0" />
                  <span className="max-w-[175px] truncate">
                    {formatParticipantDisplayName(p, t("common.defaultModel"), defaultModels)}
                  </span>
                </span>
              ))}
            </div>
          </div>
        ) : item.kind === "run" && item.raw.roles ? (
          <div className="space-y-1 border-t border-border/60 pt-1.5">
            <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {t("sidebar.hoverRoles")}
            </div>
            <div className="flex flex-wrap gap-1">
              {[
                item.raw.roles.designer ? { role: "D", cfg: item.raw.roles.designer } : null,
                { role: "B", cfg: item.raw.roles.builder },
                { role: "R", cfg: item.raw.roles.reviewer },
              ]
                .filter(
                  (
                    x,
                  ): x is {
                    role: string;
                    cfg: { tool: MeetingListItem["participants"][number]["tool"]; model?: string };
                  } => Boolean(x),
                )
                .map(({ role, cfg }) => {
                  const modelName =
                    cfg.model?.trim() ||
                    resolveDetectedCliDefault(cfg.tool, defaultModels)?.label ||
                    cfg.tool;
                  return (
                    <span
                      key={role}
                      className="inline-flex items-center gap-1 rounded bg-secondary px-1.5 py-0.5 text-xs text-foreground"
                    >
                      <ProviderIcon tool={cfg.tool} className="size-3.5 shrink-0" />
                      <span className="max-w-[165px] truncate">
                        {role}: {modelName}
                      </span>
                    </span>
                  );
                })}
            </div>
          </div>
        ) : null}

        {formattedDate ? (
          <div className="border-t border-border/60 pt-1 text-[11px] text-muted-foreground">
            {t("sidebar.hoverUpdated")}: {formattedDate}
          </div>
        ) : null}
      </div>
    );
  };

  const renderRow = (item: UnifiedItem, projCwd: string, isProjActive: boolean) => {
    const itemKey = `${item.kind}:${item.id}`;
    const hoverKey = `${normalizeProjectKey(projCwd)}::${itemKey}`;
    const isSelected = isProjActive && selected?.kind === item.kind && selected?.id === item.id;
    const isHovered = hoveredItemKey === hoverKey;
    const status = itemStatusInfo(item, t);
    const kindCode = item.kind === "meeting" ? t("sidebar.kindMeeting") : t("sidebar.kindRun");
    const roundsText =
      item.kind === "meeting"
        ? item.raw.roundCount === 1
          ? t("sidebar.roundCountOne")
          : t("sidebar.roundCountMany", { count: item.raw.roundCount })
        : "";
    const decisionsText =
      item.kind === "meeting"
        ? item.raw.decisionCount === 1
          ? t("sidebar.decisionCountOne")
          : t("sidebar.decisionCountMany", { count: item.raw.decisionCount })
        : "";
    const bottomLeft =
      item.kind === "meeting"
        ? t("sidebar.meetingMeta", {
            rounds: roundsText,
            decisions: decisionsText,
          })
        : item.raw.branch ||
          formatRelayProgress(
            {
              status: item.raw.status,
              approvalStage: item.raw.approvalStage,
              round: item.raw.round,
              nextStep: item.raw.nextStep,
            },
            t,
          );
    const itemLogPath = formatCrewLogPath(
      projCwd,
      item.kind === "meeting" ? "meetings" : "runs",
      item.id,
    );
    const isBusyOrProtected =
      item.raw.status === "running" ||
      (item.kind === "run" && item.raw.status === "waiting_approval");

    const activateItem = () => {
      void selectItemInProject(projCwd, { kind: item.kind, id: item.id });
      onItemSelected?.();
    };

    return (
      <ContextMenu key={hoverKey}>
        <Tooltip>
          <TooltipTrigger
            render={
              <ContextMenuTrigger
                render={
                  <div
                    role="button"
                    tabIndex={0}
                    data-sidebar-item={itemKey}
                    onMouseEnter={() => setHoveredItemKey(hoverKey)}
                    onMouseLeave={() =>
                      setHoveredItemKey((prev) => (prev === hoverKey ? null : prev))
                    }
                    onClick={activateItem}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "F2" && item.raw.status !== "running") {
                        e.preventDefault();
                        openRenameDialog(item, projCwd);
                        return;
                      }
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        activateItem();
                      }
                    }}
                    className={cn(
                      "group/sidebar-row relative flex h-8.5 w-full cursor-pointer items-center rounded-md pl-7 pr-2.5 text-left outline-none select-none transition-colors duration-120 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      isSelected
                        ? "bg-sidebar-row-selected text-sidebar-foreground"
                        : "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover",
                    )}
                  />
                }
              />
            }
          >
            {/* Single line: kind icon + title + trailing status/time, or hover quick-actions */}
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              {item.kind === "meeting" ? (
                <MessagesSquareIcon
                  data-item-kind-icon="meeting"
                  aria-label={kindCode}
                  className={cn(
                    "size-4 shrink-0 transition-colors",
                    isSelected
                      ? "text-[#356c4e] dark:text-[#4b8f68]"
                      : "text-[#448361] dark:text-[#3d7a58] group-hover/sidebar-row:text-[#356c4e] dark:group-hover/sidebar-row:text-[#4b8f68]",
                  )}
                />
              ) : (
                <GitCompareArrowsIcon
                  data-item-kind-icon="run"
                  aria-label={kindCode}
                  className={cn(
                    "size-4 shrink-0 transition-colors",
                    isSelected
                      ? "text-blue-600 dark:text-[#5b9bff]"
                      : "text-blue-600/90 dark:text-[#3b82f6] group-hover/sidebar-row:text-blue-500 dark:group-hover/sidebar-row:text-[#5b9bff]",
                  )}
                />
              )}

              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-[14px] leading-snug transition-colors",
                  isSelected
                    ? "font-medium text-sidebar-foreground"
                    : "text-sidebar-foreground/85 group-hover/sidebar-row:text-sidebar-foreground",
                )}
              >
                {item.title}
              </span>

              {isHovered && !isBusyOrProtected ? (
                <span
                  className="-mr-1 ml-1 inline-flex shrink-0 items-center gap-0.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    aria-label={t("sidebar.renameTooltip")}
                    title={t("sidebar.renameTooltip")}
                    onClick={(e) => {
                      e.stopPropagation();
                      openRenameDialog(item, projCwd);
                    }}
                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground transition-colors hover:bg-white/[0.12] hover:text-sidebar-foreground light:hover:bg-black/[0.08]"
                  >
                    <PencilIcon className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t("sidebar.deleteTooltip")}
                    title={t("sidebar.deleteTooltip")}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteError(null);
                      setDeleteTarget({
                        cwd: projCwd,
                        kind: item.kind,
                        id: item.id,
                        title: item.title,
                      });
                    }}
                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground transition-colors hover:bg-destructive/20 hover:text-destructive-foreground"
                  >
                    <Trash2Icon className="size-3.5" />
                  </button>
                </span>
              ) : (
                <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-[11.5px] tabular-nums">
                  {status.mode === "working" ? (
                    <span className="inline-flex items-center gap-1 text-foreground/85">
                      <Spinner size="xs" className="size-3" />
                      <span>{status.label}</span>
                    </span>
                  ) : status.mode === "waiting" ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-warning-foreground">
                      <span className="size-1.5 rounded-full bg-warning" />
                      {status.label}
                    </span>
                  ) : status.mode === "error" ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-destructive-foreground">
                      <span className="size-1.5 rounded-full bg-destructive" />
                      {status.label}
                    </span>
                  ) : (
                    <span className="text-secondary-label">{compactRelativeTime(item.updatedAt)}</span>
                  )}
                </span>
              )}
            </div>

          </TooltipTrigger>

          <TooltipPopup side="right" align="start" sideOffset={10}>
            {renderItemHoverPreview(item, bottomLeft, status.label)}
          </TooltipPopup>
        </Tooltip>

        <ContextMenuPopup>
          <ContextMenuItem onClick={activateItem}>
            <FolderOpenIcon />
            <span>{t("ctx.open")}</span>
          </ContextMenuItem>
          <ContextMenuItem
            disabled={item.raw.status === "running"}
            onClick={() => openRenameDialog(item, projCwd)}
          >
            <PencilIcon />
            <span>{t("ctx.rename")}</span>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => copyText(item.title)}>
            <CopyIcon />
            <span>{t("ctx.copyTitle")}</span>
          </ContextMenuItem>
          <ContextMenuItem onClick={() => copyText(itemLogPath)}>
            <CopyIcon />
            <span>{t("ctx.copyLogPath")}</span>
          </ContextMenuItem>
          {item.kind === "run" && item.raw.branch ? (
            <ContextMenuItem onClick={() => copyText(item.raw.branch!)}>
              <GitBranchIcon />
              <span>{t("ctx.copyBranch")}</span>
            </ContextMenuItem>
          ) : null}
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            disabled={isBusyOrProtected}
            onClick={() => {
              setDeleteError(null);
              setDeleteTarget({
                cwd: projCwd,
                kind: item.kind,
                id: item.id,
                title: item.title,
              });
            }}
          >
            <Trash2Icon />
            <span>{t("ctx.delete")}</span>
          </ContextMenuItem>
        </ContextMenuPopup>
      </ContextMenu>
    );
  };

  return (
    <>
      <aside className="flex h-full w-[288px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
        {/* Top Brand Header + 2nd-level New / Search Icon Triggers */}
        <div className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between gap-2 border-b border-transparent px-3.5">
          <span className="inline-flex items-center gap-2 text-[16px] tracking-tight">
            <CrewMark className="size-[19px] shrink-0 text-foreground" />
            <span className="font-semibold text-foreground">crew</span>
          </span>
          <div className="flex items-center gap-0.5">
            <Popover open={newMenuOpen} onOpenChange={setNewMenuOpen}>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <PopoverTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant="ghost-muted"
                          aria-label={t("sidebar.newThreadAria")}
                          data-sidebar-new
                          className={newMenuOpen ? "bg-sidebar-row-selected text-sidebar-foreground" : undefined}
                        />
                      }
                    />
                  }
                >
                  <PlusIcon className="size-[17px]" />
                </TooltipTrigger>
                <TooltipPopup side="bottom">{t("sidebar.newBtnTooltip")}</TooltipPopup>
              </Tooltip>
              <PopoverPopup side="bottom" align="end" className="w-60 p-1.5" data-sidebar-new-menu>
                <button
                  type="button"
                  data-sidebar-new-meeting
                  onClick={() => {
                    setNewMenuOpen(false);
                    if (meta?.hasProject) openNewDialog("meeting");
                    else setProjectDialogOpen(true);
                  }}
                  className="flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-accent"
                >
                  <MessagesSquareIcon className="mt-0.5 size-4 shrink-0 text-[#448361] dark:text-[#3d7a58]" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium text-popover-foreground">
                      {t("sidebar.newMeetingMenu")}
                    </span>
                    <span className="block text-[11.5px] text-muted-foreground">
                      {t("sidebar.newMeetingMenuDesc")}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  data-sidebar-new-relay
                  onClick={() => {
                    setNewMenuOpen(false);
                    if (meta?.hasProject) openNewDialog("run");
                    else setProjectDialogOpen(true);
                  }}
                  className="flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-accent"
                >
                  <GitCompareArrowsIcon className="mt-0.5 size-4 shrink-0 text-blue-600 dark:text-[#3b82f6]" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium text-popover-foreground">
                      {t("sidebar.newRelayMenu")}
                    </span>
                    <span className="block text-[11.5px] text-muted-foreground">
                      {t("sidebar.newRelayMenuDesc")}
                    </span>
                  </span>
                </button>
              </PopoverPopup>
            </Popover>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={t("sidebar.searchAria")}
                    aria-expanded={searchOpen || Boolean(searchQuery.trim())}
                    data-sidebar-search-toggle
                    onClick={() => {
                      const next = !(searchOpen || Boolean(searchQuery.trim()));
                      if (!next) {
                        setSearchQuery("");
                        setSearchOpen(false);
                      } else {
                        useCrewStore.getState().requestSidebarSearch();
                      }
                    }}
                    className={
                      searchOpen || Boolean(searchQuery.trim())
                        ? "bg-sidebar-row-selected text-sidebar-foreground"
                        : undefined
                    }
                  />
                }
              >
                <SearchIcon className="size-[16px]" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{t("sidebar.searchToggleTooltip")}</TooltipPopup>
            </Tooltip>

            {onCollapse ? (
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={t("sidebar.collapseAria")}
                onClick={onCollapse}
                title={t("sidebar.collapseTitle")}
                className="-mr-1"
              >
                <PanelLeftIcon className="size-[17px]" />
              </Button>
            ) : null}
          </div>
        </div>

        {/* 2nd-level collapsible search input (appears only on icon click or Ctrl+K) */}
        {sidebarSearchRequested || searchOpen || searchQuery.trim() ? (
          <div className="shrink-0 px-2.5 pb-2">
            <div className="flex h-8 min-w-0 items-center gap-2 rounded-md border border-border/80 bg-sidebar-control-surface px-2.5 text-[13px] text-sidebar-muted-foreground transition-colors focus-within:border-foreground/28 focus-within:text-sidebar-foreground">
              <SearchIcon className="size-3.5 shrink-0 opacity-75" />
              <input
                ref={searchInputRef}
                type="search"
                data-sidebar-search
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    if (searchQuery) setSearchQuery("");
                    else {
                      setSearchOpen(false);
                      e.currentTarget.blur();
                    }
                  }
                }}
                placeholder={t("sidebar.searchPlaceholder")}
                aria-label={t("sidebar.searchAria")}
                className="w-full min-w-0 bg-transparent text-[13px] text-sidebar-foreground placeholder:text-sidebar-muted-foreground outline-none [&::-webkit-search-cancel-button]:hidden"
              />
              <button
                type="button"
                aria-label={t("sidebar.clearSearchAria")}
                onClick={() => {
                  setSearchQuery("");
                  setSearchOpen(false);
                }}
                className="shrink-0 cursor-pointer text-sidebar-muted-foreground hover:text-sidebar-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            </div>
          </div>
        ) : null}

        {/* Missing .crew init strip */}
        {meta?.isGitRepo && !meta.hasCrewDir ? (
          <div className="mx-2 mb-1.5 flex items-center justify-between gap-2 rounded-md bg-sidebar-row-hover px-2.5 py-1.5 text-xs">
            <span className="text-sidebar-muted-foreground">{initError ?? t("sidebar.noCrewDir")}</span>
            <button
              type="button"
              disabled={initBusy}
              onClick={() => {
                setInitBusy(true);
                setInitError(null);
                void initCurrentProject()
                  .catch((err) => setInitError(formatApiError(err, t)))
                  .finally(() => setInitBusy(false));
              }}
              className="shrink-0 cursor-pointer font-medium text-foreground underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
            >
              {initBusy ? t("sidebar.initializing") : t("sidebar.initCrew")}
            </button>
          </div>
        ) : null}

        {/* Always-Pinned Top Projects Heading with Sort Control */}
        <div
          data-sidebar-projects-header
          className="flex shrink-0 items-center justify-between pl-3.5 pr-2.5 pt-1.5 pb-1 text-[12.5px] font-semibold tracking-wide text-secondary-label"
        >
          <span>{t("sidebar.projectsSection")}</span>
          <span className="inline-flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={t("sidebar.addProjectAria")}
                  onClick={() => setProjectDialogOpen(true)}
                />
              }
            >
              <FolderPlusIcon className="size-4" />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{t("sidebar.addProjectTooltip")}</TooltipPopup>
          </Tooltip>
          <Popover open={sortMenuOpen} onOpenChange={setSortMenuOpen}>
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={t("sidebar.sortAria")}
                        data-sidebar-sort-btn
                        className="relative"
                      />
                    }
                  />
                }
              >
                <ArrowUpDownIcon className="size-4" />
                {sidebarSort !== "updated" ? (
                  <span className="absolute top-1 right-1 size-1.5 rounded-full bg-foreground" />
                ) : null}
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                {t("sidebar.sortTooltip", { label: currentSortLabel })}
              </TooltipPopup>
            </Tooltip>
            <PopoverPopup side="bottom" align="end" className="w-48 p-1">
              <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
                {t("sidebar.sortHeading")}
              </div>
              {sortOptions.map((opt) => {
                const active = sidebarSort === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-sort-option={opt.value}
                    onClick={() => {
                      setSidebarSort(opt.value);
                      setSortMenuOpen(false);
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[13.5px] transition-colors",
                      active
                        ? "bg-accent font-medium text-accent-foreground"
                        : "text-popover-foreground hover:bg-accent/70",
                    )}
                  >
                    <span>{opt.label}</span>
                    {active ? <CheckIcon className="size-4 shrink-0" /> : null}
                  </button>
                );
              })}
            </PopoverPopup>
          </Popover>
          </span>
        </div>

        {/* Stable In-Place Expanding Project Tree with Hover Previews & Blank-Area Context Menu */}
        <ContextMenu>
          <ContextMenuTrigger className="flex min-h-0 flex-1 flex-col" data-sidebar-scroll-area>
            <TooltipProvider delay={420} closeDelay={0}>
              <TooltipScrollDismissArea className="flex min-h-0 flex-1 flex-col">
                <ScrollArea className="flex-1">
                  <div className="flex flex-col gap-0.5 px-2 pb-2">
                    {allProjects.length === 0 ? (
                      <div className="px-3 py-10 text-center text-sm text-sidebar-muted-foreground">
                        {t("sidebar.empty")}
                      </div>
                    ) : (
                      allProjects.map((proj) => {
                        const projKey = normalizeProjectKey(proj.cwd);
                        const isActive = samePath(proj.cwd, meta?.cwd);
                        const isHovered = hoveredProjectCwd === proj.cwd;
                        const isExpanded = Boolean(expandedProjects[projKey]);
                        const cached = projectOverviews[projKey];
                        const projMeetings = isActive ? meetings : (cached?.meetings ?? []);
                        const projRuns = isActive ? runs : (cached?.runs ?? []);
                        const projBranch = isActive ? meta?.branch ?? null : (cached?.branch ?? null);
                        const projItems = buildUnifiedItems(projMeetings, projRuns);

                        return (
                          <div key={proj.cwd} className="flex flex-col gap-0.5">
                            <ContextMenu>
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <ContextMenuTrigger
                                      render={
                                        <div
                                          role="button"
                                          tabIndex={0}
                                          data-sidebar-project={isActive ? "active" : proj.cwd}
                                          data-sidebar-recent-project={isActive ? undefined : proj.cwd}
                                          aria-expanded={isExpanded}
                                          onMouseEnter={() => setHoveredProjectCwd(proj.cwd)}
                                          onMouseLeave={() =>
                                            setHoveredProjectCwd((prev) =>
                                              prev === proj.cwd ? null : prev,
                                            )
                                          }
                                          onClick={() => toggleProjectExpanded(proj.cwd)}
                                          onKeyDown={(e) => {
                                            if (e.target !== e.currentTarget) return;
                                            if (e.key === "Enter" || e.key === " ") {
                                              e.preventDefault();
                                              toggleProjectExpanded(proj.cwd);
                                            }
                                          }}
                                          className={cn(
                                            "group/project-header flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-[14px] outline-none select-none transition-colors duration-120 hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                                            isActive || isExpanded
                                              ? "text-sidebar-foreground"
                                              : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
                                          )}
                                        />
                                      }
                                    />
                                  }
                                >
                                  <span className="relative inline-flex size-4 shrink-0 items-center justify-center text-sidebar-muted-foreground group-hover/project-header:text-sidebar-foreground">
                                    {isExpanded ? (
                                      <FolderOpenIcon className="size-4" />
                                    ) : isActive ? (
                                      <FolderGit2Icon className="size-4" />
                                    ) : (
                                      <FolderIcon className="size-4 opacity-85" />
                                    )}
                                  </span>

                                  <span
                                    className={cn(
                                      "min-w-0 flex-1 truncate",
                                      isActive ? "font-semibold" : "font-medium",
                                    )}
                                  >
                                    {proj.name}
                                  </span>

                                  {isHovered ? (
                                    <span
                                      className="-mr-0.5 inline-flex shrink-0 items-center gap-0.5"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <button
                                        type="button"
                                        aria-label={t("sidebar.newInProjectTooltip", {
                                          name: proj.name,
                                        })}
                                        title={t("sidebar.newInProjectTooltip", {
                                          name: proj.name,
                                        })}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void openNewDialogInProject(proj.cwd, "meeting");
                                        }}
                                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground transition-colors hover:bg-white/[0.12] hover:text-sidebar-foreground light:hover:bg-black/[0.08]"
                                      >
                                        <SquarePenIcon className="size-4" />
                                      </button>
                                      <button
                                        type="button"
                                        aria-label={t("ctx.switchProject")}
                                        title={t("ctx.switchProject")}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setProjectDialogOpen(true);
                                        }}
                                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground transition-colors hover:bg-white/[0.12] hover:text-sidebar-foreground light:hover:bg-black/[0.08]"
                                      >
                                        <FolderOpenIcon className="size-4" />
                                      </button>
                                    </span>
                                  ) : projBranch && !isDefaultBranch(projBranch) ? (
                                    <span
                                      title={t("sidebar.offMainBranch", { branch: projBranch })}
                                      className="inline-flex max-w-[96px] shrink-0 items-center gap-1 rounded border border-border/70 bg-sidebar-row-hover px-1.5 py-px text-[11px] text-sidebar-muted-foreground"
                                    >
                                      <GitBranchIcon className="size-3 shrink-0" />
                                      <span className="truncate">
                                        {projBranch.startsWith("crew/")
                                          ? t("sidebar.isolatedBranchTag")
                                          : projBranch}
                                      </span>
                                    </span>
                                  ) : null}
                                </TooltipTrigger>

                                <TooltipPopup side="right" align="start" sideOffset={10}>
                                  <div className="w-60 space-y-1.5 py-0.5">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-[13.5px] font-semibold text-popover-foreground">
                                        {proj.name}
                                      </span>
                                      {isActive || cached ? (
                                        <span className="text-xs text-muted-foreground">
                                          {projItems.length === 1
                                            ? t("sidebar.hoverItemCountOne")
                                            : t("sidebar.hoverItemCountMany", {
                                                count: projItems.length,
                                              })}
                                        </span>
                                      ) : null}
                                    </div>
                                    <div className="break-all text-xs text-muted-foreground">
                                      {proj.cwd}
                                    </div>
                                    {projBranch ? (
                                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                                        <GitBranchIcon className="size-3.5 shrink-0" />
                                        <span>{projBranch}</span>
                                      </div>
                                    ) : null}
                                  </div>
                                </TooltipPopup>
                              </Tooltip>

                              <ContextMenuPopup>
                                <ContextMenuItem
                                  onClick={() => void openNewDialogInProject(proj.cwd, "meeting")}
                                >
                                  <MessagesSquareIcon />
                                  <span>{t("ctx.newMeeting")}</span>
                                </ContextMenuItem>
                                <ContextMenuItem
                                  onClick={() => void openNewDialogInProject(proj.cwd, "run")}
                                >
                                  <GitCompareArrowsIcon />
                                  <span>{t("ctx.newRelay")}</span>
                                </ContextMenuItem>
                                <ContextMenuSeparator />
                                <ContextMenuItem onClick={() => setProjectDialogOpen(true)}>
                                  <FolderPlusIcon />
                                  <span>{t("ctx.switchProject")}</span>
                                </ContextMenuItem>
                                <ContextMenuItem onClick={() => copyText(proj.cwd)}>
                                  <CopyIcon />
                                  <span className="truncate">{proj.cwd}</span>
                                </ContextMenuItem>
                              </ContextMenuPopup>
                            </ContextMenu>

                            {/* In-Place Instant Preloaded Task / Meeting Rows directly underneath this project */}
                            {isExpanded ? (
                              <div className="flex flex-col gap-px pb-1">
                                {projItems.length === 0 ? (
                                  <div className="py-1.5 pl-7 pr-3 text-[13px] text-sidebar-muted-foreground">
                                    {t("sidebar.empty")}
                                  </div>
                                ) : (
                                  projItems.map((item) => renderRow(item, proj.cwd, isActive))
                                )}
                                {isActive && corruptMeetings.length > 0 ? (
                                  <div
                                    data-corrupt-meetings-hint
                                    title={corruptMeetings
                                      .map((item) => `${item.meetingId}: ${item.error}`)
                                      .join("\n")}
                                    className="mx-2 mt-1 rounded-md border border-warning/35 bg-warning-surface/60 px-2.5 py-1.5 text-[11.5px] leading-snug text-warning-foreground"
                                  >
                                    {t("sidebar.corruptMeetingsHint", {
                                      count: corruptMeetings.length,
                                      ids: corruptMeetings.map((item) => item.meetingId).join(", "),
                                    })}
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        );
                      })
                    )}
                  </div>
                </ScrollArea>
              </TooltipScrollDismissArea>
            </TooltipProvider>
          </ContextMenuTrigger>

          <ContextMenuPopup>
            <ContextMenuItem
              disabled={!meta?.hasProject}
              onClick={() => openNewDialog("meeting")}
            >
              <MessagesSquareIcon />
              <span>{t("ctx.newMeeting")}</span>
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!meta?.hasProject}
              onClick={() => openNewDialog("run")}
            >
              <GitCompareArrowsIcon />
              <span>{t("ctx.newRelay")}</span>
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => setProjectDialogOpen(true)}>
              <FolderPlusIcon />
              <span>{t("ctx.switchProject")}</span>
            </ContextMenuItem>
            <ContextMenuItem
              onClick={() => {
                void refreshLists();
                void refreshProjectOverviews();
              }}
            >
              <RefreshCwIcon />
              <span>{t("ctx.refresh")}</span>
            </ContextMenuItem>
            <ContextMenuItem onClick={() => setSettingsOpen(true)}>
              <SettingsIcon />
              <span>{t("ctx.settings")}</span>
            </ContextMenuItem>
          </ContextMenuPopup>
        </ContextMenu>

        {/* Bottom bar: settings + AI Console + clickable status dot */}
        <div className="flex shrink-0 items-center justify-between gap-1 border-t border-sidebar-border px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-0.5">
            <Button
              size="sm"
              variant="ghost-muted"
              data-testid="sidebar-settings-btn"
              aria-label={t("sidebar.settingsAria")}
              title={t("sidebar.settingsTooltip")}
              onClick={() => setSettingsOpen(true)}
              className="h-8.5 shrink-0 gap-1.5 px-2 text-[13px] hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              <SettingsIcon className="size-4 shrink-0" />
              <span>{t("sidebar.settingsLabel")}</span>
            </Button>
            <Button
              size="sm"
              variant="ghost-muted"
              data-testid="sidebar-agent-console-btn"
              aria-label={t("sidebar.agentConsoleTooltip")}
              title={t("sidebar.agentConsoleTooltip")}
              onClick={() => useCrewStore.getState().setViewMode("agent")}
              className="h-8.5 shrink-0 gap-1.5 px-2 text-[13px] hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              <BotIcon className="size-4 shrink-0" />
              <span>{t("sidebar.agentConsoleBtn")}</span>
            </Button>
          </div>

          <ConnectionsPopover key={meta?.cwd ?? ""} />
        </div>
      </aside>

      {/* Rename Dialog */}
      <Dialog
        open={Boolean(renameTarget)}
        onOpenChange={(open) => !open && !renaming && setRenameTarget(null)}
      >
        <DialogPopup className="max-w-md">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleConfirmRename();
            }}
          >
            <DialogHeader>
              <DialogTitle>{t("dialog.renameTitle")}</DialogTitle>
              <DialogDescription>{t("dialog.renameDesc")}</DialogDescription>
            </DialogHeader>
            <DialogPanel className="space-y-3">
              <div>
                <Label
                  className="mb-1.5 block text-xs text-muted-foreground"
                  htmlFor="sidebar-rename-input"
                >
                  {t("dialog.renameLabel")}
                </Label>
                <Input
                  id="sidebar-rename-input"
                  value={renameValue}
                  disabled={renaming}
                  placeholder={t("dialog.renamePlaceholder")}
                  onChange={(e) => setRenameValue(e.target.value)}
                  autoFocus
                />
              </div>
              {renameError ? (
                <Alert variant="error">
                  <AlertDescription>{renameError}</AlertDescription>
                </Alert>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={renaming}
                onClick={() => setRenameTarget(null)}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={renaming}>
                {renaming ? <Spinner size="xs" /> : null}
                <span>{t("common.save")}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>

      {/* Move to Recycle Bin / Trash Confirmation */}
      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => !open && !deleting && setDeleteTarget(null)}
      >
        <AlertDialogPopup className="max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("dialog.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget
                ? deleteTarget.kind === "meeting"
                  ? t("dialog.deleteMeetingDesc", { title: deleteTarget.title })
                  : t("dialog.deleteRunDesc", { title: deleteTarget.title })
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError ? (
            <div className="px-6 pb-2">
              <Alert variant="error">
                <AlertDescription>{deleteError}</AlertDescription>
              </Alert>
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={deleting} />}>
              {t("common.cancel")}
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? t("dialog.deleting") : t("dialog.confirmDelete")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
