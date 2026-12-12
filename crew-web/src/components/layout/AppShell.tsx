import { useEffect } from "react";
import { useCrewStore, parseSelectionHash } from "~/runtime/store";
import { TaskSidebar } from "./TaskSidebar";

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function anyDialogOpen(): boolean {
  return Boolean(document.querySelector('[role="dialog"], [role="alertdialog"]'));
}

/**
 * App-wide keyboard shortcuts. Ctrl+N / Ctrl+T are reserved by the browser, so "new" uses Alt+N.
 *   Alt+N   new meeting / relay        Ctrl+K  focus sidebar search
 *   Ctrl+B  show / hide the sidebar    Ctrl+,  open settings
 */
function useGlobalShortcuts() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const store = useCrewStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && !e.shiftKey && !e.altKey && key === "k") {
        if (anyDialogOpen()) return;
        e.preventDefault();
        store.requestSidebarSearch();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && key === "b") {
        if (anyDialogOpen()) return;
        e.preventDefault();
        store.setSidebarOpen(!store.sidebarOpen);
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && e.key === ",") {
        if (anyDialogOpen()) return;
        e.preventDefault();
        store.setSettingsOpen(true);
        return;
      }
      if (e.altKey && !mod && !e.shiftKey && (key === "n" || e.code === "KeyN")) {
        if (anyDialogOpen() || isTypingTarget(e.target)) return;
        e.preventDefault();
        if (store.meta?.hasProject) store.openNewDialog("meeting");
        else store.setProjectDialogOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

/** Browser back / forward moves between previously opened meetings and relays. */
function useHistoryNavigation() {
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const store = useCrewStore.getState();
      const target = parseSelectionHash(window.location.hash);
      if (!target) return;
      const stateCwd =
        event.state && typeof (event.state as { projectCwd?: unknown }).projectCwd === "string"
          ? (event.state as { projectCwd: string }).projectCwd
          : null;
      let targetCwd = stateCwd;
      if (!targetCwd) {
        for (const entry of Object.values(store.projectOverviews)) {
          const found =
            target.kind === "meeting"
              ? entry.meetings.some((m) => m.meetingId === target.id)
              : entry.runs.some((r) => r.runId === target.id);
          if (found) {
            targetCwd = entry.cwd;
            break;
          }
        }
      }
      if (
        store.selected?.kind === target.kind &&
        store.selected.id === target.id &&
        (!targetCwd || targetCwd.toLowerCase() === (store.meta?.cwd ?? "").toLowerCase())
      ) {
        return;
      }
      if (targetCwd) void store.selectItemInProject(targetCwd, target);
      else void store.selectItem(target);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
}

/** Browser tab title follows the open item so several crew tabs stay distinguishable. */
function useDocumentTitle() {
  const title = useCrewStore((s) => {
    if (s.selected?.kind === "meeting" && s.meetingDetail?.meeting.meetingId === s.selected.id) {
      return s.meetingDetail.meeting.title || s.selected.id;
    }
    if (s.selected?.kind === "run") {
      const run = s.runs.find((r) => r.runId === s.selected?.id);
      if (run) return run.title || run.goal.split(/\r?\n/).find((l) => l.trim())?.trim() || run.task;
    }
    return null;
  });
  const projectName = useCrewStore((s) => (s.meta?.hasProject ? s.meta.projectName : null));
  const locale = useCrewStore((s) => s.locale);
  useEffect(() => {
    const base = locale === "zh" ? "crew · 会审与接力工作台" : "crew · Workspace";
    const parts = [title, projectName].filter(Boolean);
    document.title = parts.length ? `${parts.join(" · ")} — crew` : base;
  }, [title, projectName, locale]);
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const sidebarOpen = useCrewStore((s) => s.sidebarOpen);
  const setSidebarOpen = useCrewStore((s) => s.setSidebarOpen);
  useGlobalShortcuts();
  useHistoryNavigation();
  useDocumentTitle();

  return (
    <div className="relative flex h-dvh w-full overflow-hidden bg-background text-foreground">
      {sidebarOpen ? <TaskSidebar onCollapse={() => setSidebarOpen(false)} /> : null}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {children}
      </main>
    </div>
  );
}
