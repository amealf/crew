import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderOpenIcon,
  HardDriveIcon,
  HistoryIcon,
  XIcon,
} from "lucide-react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Spinner } from "~/components/ui/spinner";
import { useI18n } from "~/i18n";
import { formatApiError, formatUnsafeFolderReason, truncatePathStart } from "~/i18n/formatters";
import { cn } from "~/lib/utils";
import { api } from "~/runtime/api";
import { useCrewStore } from "~/runtime/store";
import type { ListDirsResult, ProjectInspectResult } from "~/types/crew";

export type FolderConfirmKind = "none" | "open" | "meetings";

export interface FolderBrowserController {
  pathInput: string;
  setPathInput: (value: string) => void;
  selectedPath: string;
  inspectResult: ProjectInspectResult | null;
  inspecting: boolean;
  busy: boolean;
  browsing: boolean;
  error: string | null;
  dirState: ListDirsResult | null;
  dirsLoading: boolean;
  dirsUnavailable: boolean;
  tab: "browse" | "recent";
  setTab: (tab: "browse" | "recent") => void;
  confirmKind: FolderConfirmKind;
  canConfirm: boolean;
  pendingBootstrap: ProjectInspectResult | null;
  requestBootstrap: () => void;
  cancelBootstrapConfirm: () => void;
  confirmBootstrapInit: () => Promise<void>;
  confirmOpenMeetingsOnly: () => Promise<void>;
  loadDirs: (targetPath?: string, opts?: { select?: boolean }) => Promise<void>;
  selectCurrentFolder: () => void;
  selectEntryPath: (targetPath: string) => void;
  submitPathInput: () => Promise<void>;
  handleBrowse: () => Promise<void>;
  handleCancelBrowse: () => void;
  confirmSelection: () => Promise<void>;
  openRecentDirectly: (cwd: string) => Promise<void>;
}

export function useFolderBrowser({
  open,
  initialPath = "",
  onProjectReady,
}: {
  open: boolean;
  initialPath?: string;
  onProjectReady: () => void;
}): FolderBrowserController {
  const { t } = useI18n();
  const { meta, selectProject, bootstrapProject } = useCrewStore(
    useShallow((s) => ({
      meta: s.meta,
      selectProject: s.selectProject,
      bootstrapProject: s.bootstrapProject,
    })),
  );

  const [pathInput, updatePathInput] = useState(initialPath);
  const [selectedPath, setSelectedPath] = useState("");
  const [inspectResult, setInspectResult] = useState<ProjectInspectResult | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingBootstrap, setPendingBootstrap] = useState<ProjectInspectResult | null>(null);

  const [dirState, setDirState] = useState<ListDirsResult | null>(null);
  const [dirsLoading, setDirsLoading] = useState(false);
  const [dirsUnavailable, setDirsUnavailable] = useState(false);
  const [tab, setTab] = useState<"browse" | "recent">("browse");

  const browseAbortRef = useRef<AbortController | null>(null);
  const inspectSeqRef = useRef(0);
  const dirsSeqRef = useRef(0);

  const clearSelection = useCallback(() => {
    inspectSeqRef.current += 1;
    setSelectedPath("");
    setInspectResult(null);
    setInspecting(false);
    setPendingBootstrap(null);
    setError(null);
  }, []);

  const setPathInput = useCallback((value: string) => {
    // A typed path invalidates both earlier inspections and pending folder listings.
    dirsSeqRef.current += 1;
    setDirsLoading(false);
    clearSelection();
    updatePathInput(value);
  }, [clearSelection]);

  const runInspect = useCallback(
    async (rawPath: string) => {
      const trimmed = rawPath.trim();
      const seq = ++inspectSeqRef.current;
      setPendingBootstrap(null);
      setInspectResult(null);
      if (!trimmed) {
        setInspecting(false);
        return;
      }
      setError(null);
      setInspecting(true);
      try {
        const info = await api.inspectProject(trimmed);
        if (seq !== inspectSeqRef.current) return;
        setInspectResult(info);
      } catch (err) {
        if (seq !== inspectSeqRef.current) return;
        setInspectResult(null);
        setError(formatApiError(err, t, "folder.errorInspect"));
      } finally {
        if (seq === inspectSeqRef.current) {
          setInspecting(false);
        }
      }
    },
    [t],
  );

  const loadDirs = useCallback(
    async (targetPath?: string, { select = false }: { select?: boolean } = {}) => {
      const seq = ++dirsSeqRef.current;
      setDirsLoading(true);
      setDirsUnavailable(false);
      clearSelection();
      try {
        const res = await api.listDirs(targetPath);
        if (seq !== dirsSeqRef.current) return;
        setDirState(res);
        updatePathInput(res.path);
        if (select && res.path) {
          setSelectedPath(res.path);
          void runInspect(res.path);
        }
      } catch {
        if (seq !== dirsSeqRef.current) return;
        setDirState(null);
        setDirsUnavailable(true);
        if (select && targetPath?.trim()) {
          updatePathInput(targetPath.trim());
          setSelectedPath(targetPath.trim());
          void runInspect(targetPath.trim());
        }
      } finally {
        if (seq === dirsSeqRef.current) {
          setDirsLoading(false);
        }
      }
    },
    [clearSelection, runInspect],
  );

  useEffect(() => {
    if (!open) {
      browseAbortRef.current?.abort();
      browseAbortRef.current = null;
      setBrowsing(false);
      setPendingBootstrap(null);
      return;
    }
    setTab("browse");
    setError(null);
    setPendingBootstrap(null);
    const seed = initialPath || meta?.cwd || "";
    updatePathInput(seed);
    void loadDirs(seed, { select: Boolean(seed) });
    return () => {
      browseAbortRef.current?.abort();
      inspectSeqRef.current += 1;
      dirsSeqRef.current += 1;
    };
  }, [open]);

  const selectEntryPath = useCallback(
    (targetPath: string) => {
      setPathInput(targetPath);
      setSelectedPath(targetPath);
      void runInspect(targetPath);
    },
    [runInspect, setPathInput],
  );

  const selectCurrentFolder = useCallback(() => {
    const current = dirState?.path?.trim();
    if (!current) return;
    setPathInput(current);
    setSelectedPath(current);
    void runInspect(current);
  }, [dirState?.path, runInspect, setPathInput]);

  const submitPathInput = useCallback(async () => {
    const trimmed = pathInput.trim();
    if (!trimmed) {
      await loadDirs("", { select: false });
      return;
    }
    setTab("browse");
    await loadDirs(trimmed, { select: true });
  }, [loadDirs, pathInput]);

  const handleBrowse = useCallback(async () => {
    setError(null);
    browseAbortRef.current?.abort();
    const controller = new AbortController();
    browseAbortRef.current = controller;
    setBrowsing(true);
    try {
      const res = await api.browseProject(
        selectedPath.trim() || pathInput.trim() || meta?.cwd || undefined,
        controller.signal,
      );
      if (!controller.signal.aborted && !res.cancelled && res.path) {
        setTab("browse");
        await loadDirs(res.path, { select: true });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      setError(formatApiError(err, t, "folder.errorBrowse"));
    } finally {
      if (browseAbortRef.current === controller) {
        browseAbortRef.current = null;
        setBrowsing(false);
      }
    }
  }, [loadDirs, meta?.cwd, pathInput, selectedPath, t]);

  const handleCancelBrowse = useCallback(() => {
    browseAbortRef.current?.abort();
    browseAbortRef.current = null;
    setBrowsing(false);
  }, []);

  const confirmKind: FolderConfirmKind = (() => {
    if (!selectedPath || pathInput.trim() !== selectedPath || !inspectResult?.exists ||
        !inspectResult.isDir || inspectResult.unsafeCode || inspectResult.unsafeReason) {
      return "none";
    }
    if (inspectResult.isGitRepo) return "open";
    if (inspectResult.canBootstrapGit) return "meetings";
    return "none";
  })();

  const canConfirm = !busy && !browsing && !dirsLoading && !inspecting && !pendingBootstrap && confirmKind !== "none";

  const executeBootstrap = useCallback(
    async (targetPath: string) => {
      setError(null);
      setBusy(true);
      try {
        await bootstrapProject(targetPath);
        setPendingBootstrap(null);
        onProjectReady();
      } catch (err) {
        setError(formatApiError(err, t, "folder.errorBootstrap"));
        setPendingBootstrap(null);
      } finally {
        setBusy(false);
      }
    },
    [bootstrapProject, onProjectReady, t],
  );

  const confirmBootstrapInit = useCallback(async () => {
    if (!pendingBootstrap) return;
    await executeBootstrap(pendingBootstrap.path);
  }, [executeBootstrap, pendingBootstrap]);

  const confirmOpenMeetingsOnly = useCallback(async () => {
    if (!pendingBootstrap) return;
    setError(null);
    setBusy(true);
    try {
      await selectProject(pendingBootstrap.path, { allowNonGit: true });
      setPendingBootstrap(null);
      onProjectReady();
    } catch (err) {
      setError(formatApiError(err, t, "folder.errorOpen"));
      setPendingBootstrap(null);
    } finally {
      setBusy(false);
    }
  }, [onProjectReady, pendingBootstrap, selectProject, t]);

  const cancelBootstrapConfirm = useCallback(() => {
    setPendingBootstrap(null);
  }, []);

  const confirmSelection = useCallback(async () => {
    if (!canConfirm || !inspectResult) return;
    setError(null);
    setBusy(true);
    try {
      await selectProject(inspectResult.gitRoot ?? inspectResult.path, { allowNonGit: confirmKind === "meetings" });
      onProjectReady();
    } catch (err) {
      setError(formatApiError(err, t, "folder.errorOpen"));
    } finally {
      setBusy(false);
    }
  }, [canConfirm, confirmKind, inspectResult, onProjectReady, selectProject, t]);

  const openRecentDirectly = useCallback(
    async (cwd: string) => {
      setError(null);
      setBusy(true);
      try {
        await selectProject(cwd, { allowNonGit: true });
        onProjectReady();
      } catch (err) {
        setError(formatApiError(err, t, "folder.errorOpen"));
      } finally {
        setBusy(false);
      }
    },
    [onProjectReady, selectProject, t],
  );

  return {
    pathInput,
    setPathInput,
    selectedPath,
    inspectResult,
    inspecting,
    busy,
    browsing,
    error,
    dirState,
    dirsLoading,
    dirsUnavailable,
    tab,
    setTab: (nextTab) => {
      if (nextTab === tab) return;
      setTab(nextTab);
      setPathInput(nextTab === "browse" ? dirState?.path ?? "" : "");
    },
    confirmKind,
    canConfirm,
    pendingBootstrap,
    requestBootstrap: () => {
      if (canConfirm && confirmKind === "meetings") setPendingBootstrap(inspectResult);
    },
    cancelBootstrapConfirm,
    confirmBootstrapInit,
    confirmOpenMeetingsOnly,
    loadDirs,
    selectCurrentFolder,
    selectEntryPath,
    submitPathInput,
    handleBrowse,
    handleCancelBrowse,
    confirmSelection,
    openRecentDirectly,
  };
}

export function FolderBrowserView({
  controller,
}: {
  controller: FolderBrowserController;
}) {
  const { t } = useI18n();
  const meta = useCrewStore((s) => s.meta);
  const {
    pathInput,
    setPathInput,
    selectedPath,
    inspectResult,
    inspecting,
    busy,
    browsing,
    error,
    dirState,
    dirsLoading,
    dirsUnavailable,
    tab,
    setTab,
    pendingBootstrap,
    cancelBootstrapConfirm,
    confirmBootstrapInit,
    confirmOpenMeetingsOnly,
    loadDirs,
    selectCurrentFolder,
    selectEntryPath,
    submitPathInput,
    handleBrowse,
    handleCancelBrowse,
    openRecentDirectly,
  } = controller;

  const recentProjects = meta?.recentProjects ?? [];

  const statusBadge = (() => {
    if (inspecting) {
      return (
        <Badge size="sm" variant="secondary">
          {t("folder.checking")}
        </Badge>
      );
    }
    if (!selectedPath || !inspectResult) return null;
    if (!inspectResult.exists || !inspectResult.isDir || inspectResult.unsafeReason || inspectResult.unsafeCode) {
      return (
        <Badge size="sm" variant="warning">
          {t("folder.badgeRestricted")}
        </Badge>
      );
    }
    if (inspectResult.isGitRepo && inspectResult.hasCrewDir) {
      return (
        <Badge size="sm" variant="success">
          {t("folder.badgeGit")}
        </Badge>
      );
    }
    if (inspectResult.isGitRepo) {
      return (
        <Badge size="sm" variant="info">
          {t("folder.badgeGitOnly")}
        </Badge>
      );
    }
    return (
      <Badge size="sm" variant="secondary">
        Meetings only
      </Badge>
    );
  })();

  const statusMessage = (() => {
    if (error) return { text: error, tone: "text-destructive-foreground" };
    if (inspecting) return { text: t("folder.checking"), tone: "text-muted-foreground" };
    if (!selectedPath) {
      return {
        text: dirState?.path === "" ? t("folder.statusDrivesPrompt") : t("folder.selectedNone"),
        tone: "text-muted-foreground",
      };
    }
    if (!inspectResult) {
      return { text: t("folder.checking"), tone: "text-muted-foreground" };
    }
    if (!inspectResult.exists || !inspectResult.isDir) {
      return {
        text: formatUnsafeFolderReason(inspectResult, t),
        tone: "text-destructive-foreground",
      };
    }
    if (inspectResult.isGitRepo) {
      if (!inspectResult.hasCommit) {
        return { text: t("folder.descGitNoCommit"), tone: "text-muted-foreground" };
      }
      if (inspectResult.isDirty) {
        return { text: t("folder.descGitDirty"), tone: "text-muted-foreground" };
      }
      if (!inspectResult.hasCrewDir) {
        return { text: "Ready for meetings. You can set up relay files later.", tone: "text-muted-foreground" };
      }
      return { text: t("folder.statusReady"), tone: "text-muted-foreground" };
    }
    if (inspectResult.canBootstrapGit) {
      return {
        text: "Open for read-only meetings. Code relays require Git.",
        tone: "text-muted-foreground",
      };
    }
    return {
      text: formatUnsafeFolderReason(inspectResult, t),
      tone: "text-warning-foreground",
    };
  })();

  const displayedSelected = inspectResult?.gitRoot ?? selectedPath;

  return (
    <div className="space-y-2.5">
      {/* Row 1: Fixed navigation + editable path bar + Select Current + System Picker */}
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          size="icon-sm"
          variant="outline"
          aria-label={t("folder.upBtn")}
          title={t("folder.upBtn")}
          disabled={
            tab !== "browse" ||
            dirsLoading ||
            Boolean(pendingBootstrap) ||
            dirState?.parent === null ||
            dirState?.parent === undefined
          }
          onClick={() => void loadDirs(dirState?.parent ?? "", { select: false })}
          className="shrink-0"
        >
          <ArrowUpIcon className="size-3.5" />
        </Button>

        <Input
          size="compact"
          font="mono"
          value={pathInput}
          aria-label="Project folder path"
          disabled={busy || browsing || Boolean(pendingBootstrap)}
          onChange={(e) => setPathInput(e.target.value)}
          placeholder={t("folder.pathPlaceholder")}
          className="min-w-0 flex-1"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submitPathInput();
            }
          }}
        />

        {pathInput.trim() && !selectedPath && pathInput.trim() !== dirState?.path ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || browsing || dirsLoading || Boolean(pendingBootstrap)}
            onClick={() => void submitPathInput()}
          >
            {t("folder.checkBtn")}
          </Button>
        ) : dirState?.path ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || dirsLoading || Boolean(pendingBootstrap)}
            onClick={selectCurrentFolder}
            className="shrink-0"
          >
            <CheckIcon className="size-3.5" />
            <span>{t("folder.useCurrentFolder")}</span>
          </Button>
        ) : null}

        {browsing ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleCancelBrowse}
            className="shrink-0"
          >
            <XIcon />
            <span>{t("folder.cancelBrowse")}</span>
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || Boolean(pendingBootstrap)}
            onClick={() => void handleBrowse()}
            className="shrink-0"
          >
            <FolderOpenIcon />
            <span>{t("folder.browseBtn")}</span>
          </Button>
        )}
      </div>

      {/* Explicit git init confirmation box (prevents accidental git init) */}
      {pendingBootstrap ? (
        <div
          data-bootstrap-confirm
          className="space-y-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-xs"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="text-sm font-semibold text-foreground">
                {t("folder.bootstrapModalTitle")}
              </div>
              <p className="text-muted-foreground">
                {(pendingBootstrap.fileCount ?? 0) === 0
                  ? t("folder.bootstrapModalEmptyDesc")
                  : t("folder.bootstrapModalFilesDesc", {
                      count: pendingBootstrap.fileCount ?? 0,
                    })}
              </p>
              <div className="break-all rounded-lg border border-border bg-card px-2.5 py-1.5 font-mono text-foreground">
                {pendingBootstrap.path}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={cancelBootstrapConfirm}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => void confirmOpenMeetingsOnly()}
            >
              {t("folder.openMeetingsOnlyBtn")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => void confirmBootstrapInit()}
            >
              {busy ? t("folder.checking") : t("folder.bootstrapModalConfirm")}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {/* Row 2: Quick Paths + Always-visible Browse/Recent tabs */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap">
              <button
                type="button"
                disabled={dirsLoading}
                onClick={() => {
                  setTab("browse");
                  void loadDirs("", { select: false });
                }}
                className={cn(
                  "inline-flex h-6 shrink-0 cursor-pointer items-center rounded-md px-2 text-xs transition-colors",
                  tab === "browse" && dirState?.path === ""
                    ? "bg-secondary font-medium text-foreground"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                {t("folder.drivesLabel")}
              </button>
              {dirState?.quickPaths.map((q) => {
                const active =
                  tab === "browse" && dirState.path.toLowerCase() === q.path.toLowerCase();
                return (
                  <button
                    key={q.path}
                    type="button"
                    disabled={dirsLoading}
                    onClick={() => {
                      setTab("browse");
                      void loadDirs(q.path, { select: false });
                    }}
                    className={cn(
                      "inline-flex h-6 max-w-28 shrink-0 cursor-pointer items-center rounded-md px-2 text-xs transition-colors",
                      active
                        ? "bg-secondary font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                    title={q.path}
                  >
                    <span className="truncate">{q.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex shrink-0 items-center rounded-md border border-border/80 bg-[var(--surface-raised)] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setTab("browse")}
                className={cn(
                  "cursor-pointer rounded-sm px-2 py-0.5 transition-colors",
                  tab === "browse"
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("folder.tabBrowse")}
              </button>
              <button
                type="button"
                onClick={() => setTab("recent")}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded-sm px-2 py-0.5 transition-colors",
                  tab === "recent"
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <HistoryIcon className="size-3" />
                <span>{t("folder.tabRecent")}</span>
              </button>
            </div>
          </div>

          {/* Row 3: Directory / Recent List */}
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-[var(--surface-raised)] px-3 py-1.5 text-[11px] text-muted-foreground">
              <span
                className="min-w-0 truncate font-mono"
                title={tab === "recent" ? t("folder.recentTitle") : dirState?.path || t("folder.drivesLabel")}
              >
                {tab === "recent"
                  ? t("folder.recentTitle")
                  : dirState?.path
                    ? truncatePathStart(dirState.path, 52)
                    : t("folder.drivesLabel")}
              </span>
              <span className="shrink-0 opacity-80">{t("folder.clickHint")}</span>
            </div>

            <ScrollArea className="h-[244px]">
              {tab === "recent" ? (
                recentProjects.length === 0 ? (
                  <div className="flex h-[244px] items-center justify-center text-xs text-muted-foreground">
                    {t("folder.recentEmpty")}
                  </div>
                ) : (
                  <div className="divide-y divide-border/40 p-1">
                    {recentProjects.map((item) => {
                      const isSelected = selectedPath.toLowerCase() === item.cwd.toLowerCase();
                      const isCurrent =
                        meta?.cwd && item.cwd.toLowerCase() === meta.cwd.toLowerCase();
                      return (
                        <button
                          key={item.cwd}
                          type="button"
                          disabled={busy}
                          aria-pressed={isSelected}
                          onClick={() => selectEntryPath(item.cwd)}
                          onDoubleClick={() => void openRecentDirectly(item.cwd)}
                          title={item.cwd}
                          className={cn(
                            "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors",
                            isSelected
                              ? "bg-foreground/[0.08] ring-1 ring-foreground/25"
                              : "hover:bg-sidebar-row-hover",
                          )}
                        >
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-foreground">
                              {item.name}
                            </div>
                            <div className="truncate font-mono text-xs text-muted-foreground">
                              {truncatePathStart(item.cwd, 58)}
                            </div>
                          </div>
                          {isCurrent ? (
                            <Badge size="sm" variant="secondary">
                              {t("folder.currentBadge")}
                            </Badge>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                )
              ) : dirsUnavailable ? (
                <div className="flex h-[244px] items-center justify-center px-4 text-center text-xs text-muted-foreground">
                  {t("folder.listUnavailable")}
                </div>
              ) : dirsLoading ? (
                <div className="flex h-[244px] items-center justify-center gap-2 text-xs text-muted-foreground">
                  <Spinner size="xs" />
                  <span>{t("folder.loadingDirs")}</span>
                </div>
              ) : !dirState || dirState.entries.length === 0 ? (
                <div className="flex h-[244px] items-center justify-center text-xs text-muted-foreground">
                  {t("folder.emptyDir")}
                </div>
              ) : (
                <div className="divide-y divide-border/35 p-1">
                  {dirState.entries.map((entry) => {
                    const isSelected =
                      !entry.isDrive &&
                      selectedPath.toLowerCase() === entry.path.toLowerCase();
                    return (
                      <div
                        key={entry.path}
                        className={cn(
                          "group flex items-center justify-between gap-1.5 rounded-lg px-2 py-1 transition-colors",
                          isSelected
                            ? "bg-foreground/[0.08] ring-1 ring-foreground/25"
                            : "hover:bg-sidebar-row-hover",
                        )}
                      >
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => {
                            if (entry.isDrive) {
                              void loadDirs(entry.path, { select: false });
                            } else {
                              selectEntryPath(entry.path);
                            }
                          }}
                          onDoubleClick={() => {
                            if (!entry.isDrive) {
                              void loadDirs(entry.path, { select: false });
                            }
                          }}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-0.5 text-left text-sm text-foreground outline-none"
                        >
                          {entry.isDrive ? (
                            <HardDriveIcon className="size-4 shrink-0 text-muted-foreground" />
                          ) : (
                            <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                          )}
                          <span className="truncate">{entry.name}</span>
                          {entry.isGitRepo ? (
                            <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              git
                            </span>
                          ) : null}
                          {entry.hasCrewDir ? (
                            <span className="shrink-0 rounded bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success-foreground">
                              .crew
                            </span>
                          ) : null}
                        </button>

                        {!entry.isDrive ? (
                          <button
                            type="button"
                            aria-label={t("folder.openFolderAria")}
                            title={t("folder.openFolderAria")}
                            onClick={(e) => {
                              e.stopPropagation();
                              void loadDirs(entry.path, { select: false });
                            }}
                            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-55 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100"
                          >
                            <ChevronRightIcon className="size-3.5" />
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </ScrollArea>
          </div>

          {/* Row 4: Fixed-height selection status strip */}
          <div className="flex min-h-[56px] flex-col justify-center gap-1 rounded-xl border border-border bg-[var(--surface-raised)] px-3.5 py-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span
                className="min-w-0 truncate font-mono font-medium text-foreground"
                title={displayedSelected || undefined}
              >
                {displayedSelected ? truncatePathStart(displayedSelected, 58) : t("folder.noSelectionTitle")}
              </span>
              {statusBadge ? <div className="shrink-0">{statusBadge}</div> : null}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <span className={statusMessage.tone}>{statusMessage.text}</span>
              {controller.confirmKind === "meetings" ? (
                <button
                  type="button"
                  disabled={!controller.canConfirm}
                  onClick={controller.requestBootstrap}
                  className="cursor-pointer font-medium text-foreground underline-offset-4 hover:underline"
                >
                  Set up Git for relays…
                </button>
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
