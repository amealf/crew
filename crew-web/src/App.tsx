import { Suspense, lazy, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  CompassIcon,
  FolderOpenIcon,
  PlusIcon,
  PowerOffIcon,
  ShieldAlertIcon,
  ZapIcon,
} from "lucide-react";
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
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Spinner } from "~/components/ui/spinner";
import { TooltipProvider } from "~/components/ui/tooltip";
import { CrewMark } from "~/components/common/CrewMark";
import { AppShell } from "~/components/layout/AppShell";
import { WorkspaceTopbar } from "~/components/layout/WorkspaceTopbar";
import { MeetingView } from "~/components/meeting/MeetingView";
import { useI18n } from "~/i18n";
import { formatApiError } from "~/i18n/formatters";
import { installAgentBridge } from "~/runtime/agent-bridge";
import { ApiError, api } from "~/runtime/api";
import { readInitialViewMode, useCrewStore } from "~/runtime/store";

const AgentConsole = lazy(() => import("~/components/agent/AgentConsole"));
const RelayView = lazy(() =>
  import("~/components/relay/RelayView").then((m) => ({ default: m.RelayView })),
);
const NewTaskDialog = lazy(() =>
  import("~/components/create/NewTaskDialog").then((m) => ({ default: m.NewTaskDialog })),
);
const DecisionsDialog = lazy(() =>
  import("~/components/common/DecisionsDialog").then((m) => ({ default: m.DecisionsDialog })),
);
const ProjectPickerDialog = lazy(() =>
  import("~/components/project/ProjectPickerDialog").then((m) => ({
    default: m.ProjectPickerDialog,
  })),
);
const OnboardingWizard = lazy(() =>
  import("~/components/onboarding/OnboardingWizard").then((m) => ({
    default: m.OnboardingWizard,
  })),
);
const SettingsDialog = lazy(() =>
  import("~/components/settings/SettingsDialog").then((m) => ({ default: m.SettingsDialog })),
);

export function App() {
  const { t } = useI18n();
  const {
    ready,
    viewMode,
    authError,
    serverStopped,
    meta,
    selected,
    meetingDetail,
    runDetail,
    detailLoading,
    detailError,
    newDialogOpen,
    handoffMeetingId,
    decisionsDialogOpen,
    projectDialogOpen,
    onboardingOpen,
    finishSetup,
    hasCompletedWork,
    settingsOpen,
    stopDialogOpen,
    setViewMode,
    setNewDialogOpen,
    setDecisionsDialogOpen,
    setProjectDialogOpen,
    setOnboardingOpen,
    setSettingsOpen,
    setStopDialogOpen,
    selectProject,
    refreshMeta,
    shutdownServer,
    init,
  } = useCrewStore(
    useShallow((s) => ({
      ready: s.ready,
      viewMode: s.viewMode,
      authError: s.authError,
      serverStopped: s.serverStopped,
      meta: s.meta,
      selected: s.selected,
      meetingDetail: s.meetingDetail,
      runDetail: s.runDetail,
      detailLoading: s.detailLoading,
      detailError: s.detailError,
      newDialogOpen: s.newDialogOpen,
      handoffMeetingId: s.handoffMeetingId === s.meetingDetail?.meeting.meetingId ? s.handoffMeetingId : null,
      decisionsDialogOpen: s.decisionsDialogOpen,
      projectDialogOpen: s.projectDialogOpen,
      onboardingOpen: s.onboardingOpen,
      finishSetup: s.finishSetup,
      hasCompletedWork:
        s.meetings.some((meeting) => meeting.status === "done" && !meeting.partial) ||
        s.runs.some((run) => run.status === "approved"),
      settingsOpen: s.settingsOpen,
      stopDialogOpen: s.stopDialogOpen,
      setViewMode: s.setViewMode,
      setNewDialogOpen: s.setNewDialogOpen,
      setDecisionsDialogOpen: s.setDecisionsDialogOpen,
      setProjectDialogOpen: s.setProjectDialogOpen,
      setOnboardingOpen: s.setOnboardingOpen,
      setSettingsOpen: s.setSettingsOpen,
      setStopDialogOpen: s.setStopDialogOpen,
      selectProject: s.selectProject,
      refreshMeta: s.refreshMeta,
      shutdownServer: s.shutdownServer,
      init: s.init,
    })),
  );

  const [stopForce, setStopForce] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [autoStartError, setAutoStartError] = useState(false);
  const [autoStartBusy, setAutoStartBusy] = useState(false);
  const [autoStartDismissedLocal, setAutoStartDismissedLocal] = useState(false);

  useEffect(() => {
    installAgentBridge();
    const onPopState = () => {
      useCrewStore.setState({ viewMode: readInitialViewMode() });
    };
    window.addEventListener("popstate", onPopState);
    let cleanup: (() => void) | undefined;
    void init().then((fn) => {
      cleanup = fn;
    });
    return () => {
      window.removeEventListener("popstate", onPopState);
      cleanup?.();
    };
  }, [init, setViewMode]);

  useEffect(() => {
    if (stopDialogOpen) {
      setStopForce(false);
      setStopError(null);
    }
  }, [stopDialogOpen]);

  const handleConfirmStop = async () => {
    setStopError(null);
    setStopping(true);
    try {
      await shutdownServer(stopForce);
      setStopDialogOpen(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === "JOBS_RUNNING") {
        setStopForce(true);
        setStopError(t("sidebar.stopJobsRunning"));
      } else {
        setStopError(formatApiError(err, t, "sidebar.stopFailed"));
      }
    } finally {
      setStopping(false);
    }
  };

  const handleAutoStartChoice = async (enable: boolean) => {
    setAutoStartError(false);
    setAutoStartBusy(true);
    try {
      if (enable) {
        await api.setAutoStart(true);
      } else {
        await api.savePreferences({ autoStartPrompted: true });
      }
      setAutoStartDismissedLocal(true);
      await refreshMeta();
    } catch {
      setAutoStartError(true);
    } finally {
      setAutoStartBusy(false);
    }
  };

  if (!ready) {
    return (
      <div className="flex h-dvh items-center justify-center gap-2 bg-background text-sm text-muted-foreground">
        <Spinner size="sm" />
        <span>{t("app.connecting")}</span>
      </div>
    );
  }

  if (authError) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background p-6">
        <Alert variant="error" className="max-w-md bg-card">
          <ShieldAlertIcon />
          <AlertTitle>{t("app.authErrorTitle")}</AlertTitle>
          <AlertDescription className="pt-1">{authError}</AlertDescription>
        </Alert>
      </div>
    );
  }

  if (serverStopped) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background p-6">
        <Empty className="max-w-md">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <PowerOffIcon />
            </EmptyMedia>
            <EmptyTitle>{t("app.stoppedTitle")}</EmptyTitle>
            <EmptyDescription>{t("app.stoppedDesc")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const showAutoStartPrompt = Boolean(
    viewMode === "full" &&
      !onboardingOpen &&
      hasCompletedWork &&
      !autoStartDismissedLocal &&
      meta?.service?.supported &&
      !meta.service.enabled &&
      meta.preferences?.autoStartPrompted === false,
  );

  if (viewMode === "agent") {
    return (
      <TooltipProvider>
        <Suspense
          fallback={
            <div className="flex h-dvh items-center justify-center gap-2 bg-background text-sm text-muted-foreground">
              <Spinner size="sm" />
              <span>{t("app.loadingDetail")}</span>
            </div>
          }
        >
          <AgentConsole />
          {settingsOpen ? <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} /> : null}
        </Suspense>
      </TooltipProvider>
    );
  }

  const activeMeetingDetail =
    selected?.kind === "meeting" && meetingDetail?.meeting.meetingId === selected.id
      ? meetingDetail
      : null;
  const activeRunDetail =
    selected?.kind === "run" && runDetail?.state.runId === selected.id
      ? runDetail
      : null;
  const waitingForSelectedDetail = Boolean(
    selected && !detailError && !activeMeetingDetail && !activeRunDetail,
  );

  return (
    <TooltipProvider>
      <AppShell>
        {showAutoStartPrompt ? (
          <div
            data-testid="autostart-guidance-banner"
            className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-2.5 text-xs"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <ZapIcon className="size-4 shrink-0 text-success-foreground" />
              <div className="min-w-0">
                <span className="font-semibold text-foreground">{t("autostart.promptTitle")}</span>
                {autoStartError ? (
                  <span role="alert" className="ml-2 text-destructive">Couldn’t save this preference. Try again.</span>
                ) : (
                  <span className="ml-2 text-muted-foreground">{t("autostart.promptDesc")}</span>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                size="xs"
                data-testid="autostart-prompt-enable"
                disabled={autoStartBusy}
                onClick={() => void handleAutoStartChoice(true)}
              >
                {t("autostart.promptEnable")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                data-testid="autostart-prompt-dismiss"
                disabled={autoStartBusy}
                onClick={() => void handleAutoStartChoice(false)}
              >
                {t("autostart.promptLater")}
              </Button>
            </div>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-hidden">
          {detailLoading && !activeMeetingDetail && !activeRunDetail ? (
          <div className="flex h-full min-h-0 flex-col">
            <WorkspaceTopbar title={t("app.loadingDetail")} />
            <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner size="sm" />
              <span>{t("app.loadingDetail")}</span>
            </div>
          </div>
        ) : detailError ? (
          <div className="flex h-full min-h-0 flex-col">
            <WorkspaceTopbar title={t("app.detailErrorTitle")} />
            <div className="flex min-h-0 flex-1 items-center justify-center p-6">
              <Alert variant="error" className="max-w-lg">
                <AlertTitle>{t("app.detailErrorTitle")}</AlertTitle>
                <AlertDescription>{detailError}</AlertDescription>
              </Alert>
            </div>
          </div>
        ) : !meta?.hasProject ? (
          <div className="flex h-full min-h-0 flex-col">
            <WorkspaceTopbar title={t("app.selectProjectTitle")} />
            <div className="flex min-h-0 flex-1 items-center justify-center p-6">
              <Empty className="max-w-lg">
                <EmptyHeader>
                  <div className="mb-4 flex items-center justify-center text-muted-foreground/70">
                    <CrewMark className="size-8" />
                  </div>
                  <EmptyTitle>{t("app.selectProjectTitle")}</EmptyTitle>
                  <EmptyDescription>{t("app.selectProjectDesc")}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent className="flex-wrap justify-center gap-2">
                  <Button onClick={() => setOnboardingOpen(true)}>
                    <CompassIcon />
                    <span>{t("app.openWizardBtn")}</span>
                  </Button>
                  <Button variant="outline" onClick={() => setProjectDialogOpen(true)}>
                    <FolderOpenIcon />
                    <span>{t("app.chooseFolderBtn")}</span>
                  </Button>
                </EmptyContent>
                {meta?.recentProjects?.length ? (
                  <div className="mt-4 w-full space-y-1.5 text-left">
                    <div className="text-xs font-medium text-muted-foreground">
                      {t("app.recentProjectsLabel")}
                    </div>
                    {meta.recentProjects.slice(0, 4).map((p) => (
                      <button
                        key={p.cwd}
                        type="button"
                        onClick={() => void selectProject(p.cwd)}
                        className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2 text-xs hover:bg-[var(--surface-raised)]"
                      >
                        <span className="font-medium">{p.name}</span>
                        <span className="ml-3 truncate font-mono text-muted-foreground">{p.cwd}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </Empty>
            </div>
          </div>
        ) : activeMeetingDetail ? (
          <MeetingView key={activeMeetingDetail.meeting.meetingId} detail={activeMeetingDetail} />
        ) : activeRunDetail ? (
          <Suspense
            fallback={
              <div className="flex h-full min-h-0 items-center justify-center gap-2 text-sm text-muted-foreground">
                <Spinner size="sm" />
                <span>{t("app.loadingDetail")}</span>
              </div>
            }
          >
            <RelayView key={activeRunDetail.state.runId} detail={activeRunDetail} />
          </Suspense>
        ) : waitingForSelectedDetail ? (
          <div className="flex h-full min-h-0 flex-col">
            <WorkspaceTopbar title={t("app.loadingDetail")} />
            <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner size="sm" />
              <span>{t("app.loadingDetail")}</span>
            </div>
          </div>
        ) : (
          <div className="flex h-full min-h-0 flex-col">
            <WorkspaceTopbar title={t("app.emptySelectionTitle")} />
            <div className="flex min-h-0 flex-1 items-center justify-center p-6">
              <Empty className="max-w-md">
                <EmptyHeader>
                  <div className="mb-4 flex items-center justify-center text-muted-foreground/70">
                    <CrewMark className="size-8" />
                  </div>
                  <EmptyTitle>{t("app.emptySelectionTitle")}</EmptyTitle>
                  <EmptyDescription>{t("app.emptySelectionDesc")}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button onClick={() => setNewDialogOpen(true)}>
                    <PlusIcon />
                    <span>{t("app.newTaskBtn")}</span>
                  </Button>
                  <Button variant="outline" onClick={() => setOnboardingOpen(true)}>
                    <CompassIcon />
                    <span>{t("app.openWizardBtn")}</span>
                  </Button>
                </EmptyContent>
              </Empty>
            </div>
          </div>
        )}
        </div>
      </AppShell>

      <Suspense fallback={null}>
        {newDialogOpen ? (
          <NewTaskDialog
            open={newDialogOpen}
            onOpenChange={setNewDialogOpen}
            handoffMeetingId={handoffMeetingId}
          />
        ) : null}
        {decisionsDialogOpen ? (
          <DecisionsDialog open={decisionsDialogOpen} onOpenChange={setDecisionsDialogOpen} />
        ) : null}
        {projectDialogOpen ? (
          <ProjectPickerDialog open={projectDialogOpen} onOpenChange={setProjectDialogOpen} />
        ) : null}
        {onboardingOpen ? (
          <OnboardingWizard
            open={onboardingOpen}
            onOpenChange={setOnboardingOpen}
            onComplete={() => finishSetup("completed")}
            onLater={() => finishSetup("later")}
          />
        ) : null}
        {settingsOpen ? <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} /> : null}
      </Suspense>

      <AlertDialog open={stopDialogOpen} onOpenChange={setStopDialogOpen}>
        <AlertDialogPopup className="max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sidebar.stopDialogTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {stopError ? stopError : t("sidebar.stopDialogDesc")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={stopping} />}>
              {t("common.cancel")}
            </AlertDialogClose>
            <Button
              variant={stopForce ? "destructive" : "default"}
              disabled={stopping}
              onClick={() => void handleConfirmStop()}
            >
              {stopping
                ? t("sidebar.stopping")
                : stopForce
                  ? t("sidebar.forceStop")
                  : t("sidebar.confirmStop")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </TooltipProvider>
  );
}
