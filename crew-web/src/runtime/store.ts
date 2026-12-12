import { create } from "zustand";
import { api, ApiError, bootstrapAuth, waitForPendingApiRequests } from "./api";
import { useLogStore } from "./log-store";
import { subscribeEvents } from "./sse";
import { ACTIVE_LOCALE, translate, type Locale } from "../i18n/messages";
import { formatDecisionToRelayDraft } from "../lib/relay-roles";
import type {
  CorruptMeetingItem,
  DecisionEntry,
  JobSummary,
  MeetingDetail,
  MeetingListItem,
  MetaInfo,
  NewRelayDraft,
  ProjectOverviewEntry,
  RunDetail,
  RunListItem,
  ToolName,
} from "../types/crew";

export function normalizeProjectKey(cwd: string | null | undefined): string {
  return (cwd ?? "").trim().replace(/[\\/]+$/, "").toLowerCase();
}

export type SelectedItem = { kind: "meeting"; id: string } | { kind: "run"; id: string };
export type SidebarSort = "updated" | "created" | "name";
export type ThemeMode = "light" | "dark";
export type ViewMode = "full" | "agent";

export function readInitialViewMode(): ViewMode {
  if (typeof window === "undefined") return "full";
  return /^\/agent(?:\/|$)/i.test(window.location.pathname) ? "agent" : "full";
}

interface CrewStore {
  ready: boolean;
  viewMode: ViewMode;
  authError: string | null;
  sseConnected: boolean;
  meta: MetaInfo | null;
  meetings: MeetingListItem[];
  corruptMeetings: CorruptMeetingItem[];
  runs: RunListItem[];
  projectOverviews: Record<string, ProjectOverviewEntry>;
  selected: SelectedItem | null;
  meetingDetail: MeetingDetail | null;
  runDetail: RunDetail | null;
  detailLoading: boolean;
  detailError: string | null;
  jobs: JobSummary[];
  sidebarSort: SidebarSort;
  searchQuery: string;
  theme: ThemeMode;
  locale: Locale;
  newDialogOpen: boolean;
  agentSetupTask: boolean;
  handoffMeetingId: string | null;
  newDialogInitialKind: "meeting" | "run";
  newDialogDraft: NewRelayDraft | null;
  decisionsDialogOpen: boolean;
  projectDialogOpen: boolean;
  onboardingOpen: boolean;
  settingsOpen: boolean;
  diagnosticsTarget: ToolName | "all" | null;
  sidebarSearchRequested: boolean;
  stopDialogOpen: boolean;
  serverStopped: boolean;
  sidebarOpen: boolean;
  detailsOpen: boolean;

  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setViewMode: (mode: ViewMode) => void;
  setSidebarSort: (sort: SidebarSort) => void;
  setSearchQuery: (query: string) => void;
  setNewDialogOpen: (open: boolean) => void;
  openNewDialog: (kind?: "meeting" | "run") => void;
  openNewRelayFromDecision: (entry: DecisionEntry) => void;
  setDecisionsDialogOpen: (open: boolean) => void;
  setProjectDialogOpen: (open: boolean) => void;
  setOnboardingOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  openDiagnostics: (tool?: ToolName) => void;
  requestSidebarSearch: () => void;
  finishSetup: (result: "completed" | "later") => void;
  setStopDialogOpen: (open: boolean) => void;
  setSidebarOpen: (open: boolean) => void;
  setDetailsOpen: (open: boolean) => void;

  init: () => Promise<() => void>;
  refreshMeta: () => Promise<void>;
  refreshMeetings: () => Promise<void>;
  refreshRuns: () => Promise<void>;
  refreshJobs: () => Promise<void>;
  refreshProjectOverviews: () => Promise<void>;
  refreshLists: () => Promise<void>;
  selectLatestItem: () => Promise<void>;
  selectItem: (item: SelectedItem | null) => Promise<void>;
  selectItemInProject: (dirPath: string, item: SelectedItem) => Promise<void>;
  openNewDialogInProject: (dirPath: string, kind?: "meeting" | "run") => Promise<void>;
  deleteItem: (item: SelectedItem) => Promise<void>;
  patchMeetingState: (meeting: MeetingDetail["meeting"]) => void;
  refreshSelected: () => Promise<void>;
  cancelJob: (jobId: string) => Promise<void>;
  selectProject: (dirPath: string, options?: { allowNonGit?: boolean }) => Promise<void>;
  bootstrapProject: (dirPath: string) => Promise<void>;
  initCurrentProject: () => Promise<void>;
  gitPrepare: (action: "commit-crew" | "initial-commit" | "stash") => Promise<void>;
  switchBranch: (branch: string) => Promise<void>;
  shutdownServer: (force?: boolean) => Promise<void>;
}

const SETUP_KEY = "crew-web:setup";

function shouldOfferSetup(): boolean {
  try {
    const result = localStorage.getItem(SETUP_KEY);
    return result !== "completed" && result !== "later";
  } catch {
    return true;
  }
}

function readStoredFlag(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // storage unavailable
  }
  return fallback;
}

function writeStoredFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // storage unavailable
  }
}

/** `#/meeting/<id>` or `#/run/<id>` keeps the open item across reloads and browser back/forward. */
export function parseSelectionHash(hash: string): SelectedItem | null {
  const m = /^#\/(meeting|run)\/(.+)$/.exec(hash);
  if (!m) return null;
  try {
    return { kind: m[1] as "meeting" | "run", id: decodeURIComponent(m[2]) };
  } catch {
    return null;
  }
}

function syncSelectionHash(item: SelectedItem | null, projectCwd?: string | null) {
  if (typeof window === "undefined") return;
  const next = item ? `#/${item.kind}/${encodeURIComponent(item.id)}` : "";
  const state = projectCwd ? { projectCwd } : null;
  if (window.location.hash === next || (!next && !window.location.hash)) {
    if (projectCwd && (!window.history.state || window.history.state.projectCwd !== projectCwd)) {
      window.history.replaceState(state, "", window.location.href);
    }
    return;
  }
  const url = `${window.location.pathname}${window.location.search}${next}`;
  if (!item || !window.location.hash) window.history.replaceState(state, "", url);
  else window.history.pushState(state, "", url);
}

function readInitialTheme(): ThemeMode {
  try {
    const stored = localStorage.getItem("crew-web:theme:v2");
    if (stored === "light" || stored === "dark") return stored;
    return "dark";
  } catch {
    return "dark";
  }
}

function applyThemeClass(theme: ThemeMode) {
  const root = document.documentElement;
  root.classList.add("no-transitions");
  root.classList.toggle("dark", theme === "dark");
  void root.offsetHeight;
  window.requestAnimationFrame(() => root.classList.remove("no-transitions"));
  try {
    localStorage.setItem("crew-web:theme:v2", theme);
  } catch {}
}

let activeSessionCleanup: (() => void) | null = null;
let clearScheduledRefresh: (() => void) | null = null;
let shuttingDown = false;
let metaSeq = 0;
let meetingsSeq = 0;
let runsSeq = 0;
let jobsSeq = 0;
let overviewsSeq = 0;
let selectedSeq = 0;
let suppressProjectChangeKey: string | null = null;
const inFlightPolls = new Set<Promise<unknown>>();

function syncActiveProjectOverview(
  prev: Record<string, ProjectOverviewEntry>,
  meta: MetaInfo | null,
  meetings: MeetingListItem[],
  runs: RunListItem[],
): Record<string, ProjectOverviewEntry> {
  if (!meta?.hasProject || !meta.cwd) return prev;
  const key = normalizeProjectKey(meta.cwd);
  if (!key) return prev;
  return {
    ...prev,
    [key]: {
      cwd: meta.cwd,
      name: meta.projectName || meta.cwd,
      branch: meta.branch,
      meetings,
      runs,
    },
  };
}

function trackPoll<T>(promise: Promise<T>): Promise<T> {
  inFlightPolls.add(promise);
  return promise.finally(() => {
    inFlightPolls.delete(promise);
  });
}

export const useCrewStore = create<CrewStore>((set, get) => ({
  ready: false,
  viewMode: readInitialViewMode(),
  authError: null,
  sseConnected: false,
  meta: null,
  meetings: [],
  corruptMeetings: [],
  runs: [],
  projectOverviews: {},
  selected: null,
  meetingDetail: null,
  runDetail: null,
  detailLoading: false,
  detailError: null,
  jobs: [],
  sidebarSort: "updated",
  searchQuery: "",
  theme: readInitialTheme(),
  locale: ACTIVE_LOCALE,
  newDialogOpen: false,
  agentSetupTask: false,
  handoffMeetingId: null,
  newDialogInitialKind: "meeting",
  newDialogDraft: null,
  decisionsDialogOpen: false,
  projectDialogOpen: false,
  onboardingOpen: false,
  settingsOpen: false,
  diagnosticsTarget: null,
  sidebarSearchRequested: false,
  stopDialogOpen: false,
  serverStopped: false,
  sidebarOpen: readStoredFlag("crew-web:sidebar-open", true),
  detailsOpen: readStoredFlag(
    "crew-web:details-open",
    typeof window !== "undefined" ? window.innerWidth >= 1280 : true,
  ),

  setTheme: (theme) => {
    applyThemeClass(theme);
    set({ theme });
  },
  toggleTheme: () => {
    const next = get().theme === "dark" ? "light" : "dark";
    applyThemeClass(next);
    set({ theme: next });
  },
  setViewMode: (viewMode) => {
    if (typeof window !== "undefined") {
      const targetPath = viewMode === "agent" ? "/agent" : "/";
      if (window.location.pathname !== targetPath) {
        const nextUrl = `${targetPath}${window.location.hash}`;
        window.history.pushState({ viewMode }, "", nextUrl);
      }
    }
    set({ viewMode });
  },
  setSidebarSort: (sidebarSort) => set({ sidebarSort }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setNewDialogOpen: (newDialogOpen) =>
    set((s) => ({
      newDialogOpen,
      newDialogDraft: newDialogOpen ? s.newDialogDraft : null,
      ...(!newDialogOpen ? { agentSetupTask: false, handoffMeetingId: null } : {}),
    })),
  openNewDialog: (kind = "meeting") =>
    set({ newDialogInitialKind: kind, newDialogDraft: null, newDialogOpen: true }),
  openNewRelayFromDecision: (entry) => {
    const draft = formatDecisionToRelayDraft(entry, get().locale);
    set({
      decisionsDialogOpen: false,
      newDialogDraft: draft,
      newDialogInitialKind: "run",
      newDialogOpen: true,
    });
  },
  setDecisionsDialogOpen: (decisionsDialogOpen) => set({ decisionsDialogOpen }),
  setProjectDialogOpen: (projectDialogOpen) => set({ projectDialogOpen }),
  setOnboardingOpen: (onboardingOpen) => set({ onboardingOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen, diagnosticsTarget: null }),
  openDiagnostics: (tool) => set({ settingsOpen: true, diagnosticsTarget: tool ?? "all" }),
  requestSidebarSearch: () => {
    if (!get().sidebarOpen) get().setSidebarOpen(true);
    set({ sidebarSearchRequested: true });
  },
  finishSetup: (result) => {
    try {
      localStorage.setItem(SETUP_KEY, result);
    } catch {
      // Setup can still be dismissed when browser storage is unavailable.
    }
    set((s) => ({
      onboardingOpen: false,
      ...(s.agentSetupTask && !s.newDialogOpen
        ? { newDialogOpen: result === "completed", agentSetupTask: result === "completed" }
        : {}),
    }));
  },
  setStopDialogOpen: (stopDialogOpen) => set({ stopDialogOpen }),
  setSidebarOpen: (sidebarOpen) => {
    writeStoredFlag("crew-web:sidebar-open", sidebarOpen);
    set({ sidebarOpen });
  },
  setDetailsOpen: (detailsOpen) => {
    writeStoredFlag("crew-web:details-open", detailsOpen);
    set({ detailsOpen });
  },

  refreshMeta: async () => {
    if (get().serverStopped || shuttingDown) return;
    const seq = ++metaSeq;
    const meta = await trackPoll(api.getMeta());
    if (get().serverStopped || shuttingDown || seq !== metaSeq) return;
    set((s) => ({
      meta,
      projectOverviews: syncActiveProjectOverview(s.projectOverviews, meta, s.meetings, s.runs),
    }));
  },

  refreshMeetings: async () => {
    if (get().serverStopped || shuttingDown) return;
    const seq = ++meetingsSeq;
    const meetingsRes = await trackPoll(api.getMeetings());
    if (get().serverStopped || shuttingDown || seq !== meetingsSeq) return;
    set((s) => ({
      meetings: meetingsRes.meetings,
      corruptMeetings: meetingsRes.corruptMeetings ?? [],
      projectOverviews: syncActiveProjectOverview(
        s.projectOverviews,
        s.meta,
        meetingsRes.meetings,
        s.runs,
      ),
    }));
  },

  refreshRuns: async () => {
    if (get().serverStopped || shuttingDown) return;
    const seq = ++runsSeq;
    const runsRes = await trackPoll(api.getRuns());
    if (get().serverStopped || shuttingDown || seq !== runsSeq) return;
    set((s) => ({
      runs: runsRes.runs,
      projectOverviews: syncActiveProjectOverview(
        s.projectOverviews,
        s.meta,
        s.meetings,
        runsRes.runs,
      ),
    }));
  },

  refreshJobs: async () => {
    if (get().serverStopped || shuttingDown) return;
    const seq = ++jobsSeq;
    const jobsRes = await trackPoll(api.getJobs());
    if (get().serverStopped || shuttingDown || seq !== jobsSeq) return;
    useLogStore.getState().hydrateFromJobs(jobsRes.jobs);
    set({ jobs: jobsRes.jobs });
  },

  refreshProjectOverviews: async () => {
    if (get().serverStopped || shuttingDown) return;
    const seq = ++overviewsSeq;
    try {
      const res = await trackPoll(
        api.getProjectsOverview({ excludeCurrent: Boolean(get().meta?.hasProject) }),
      );
      if (get().serverStopped || shuttingDown || seq !== overviewsSeq) return;
      const next: Record<string, ProjectOverviewEntry> = {};
      for (const proj of res.projects) {
        const key = normalizeProjectKey(proj.cwd);
        if (key) next[key] = proj;
      }
      set((s) => ({
        projectOverviews: syncActiveProjectOverview(next, s.meta, s.meetings, s.runs),
      }));
    } catch {
      // Ignore transient overview preload errors
    }
  },

  refreshLists: async () => {
    if (get().serverStopped || shuttingDown) return;
    await Promise.all([
      get().refreshMeta(),
      get().refreshMeetings(),
      get().refreshRuns(),
      get().refreshJobs(),
    ]);
  },

  selectLatestItem: async () => {
    const { meetings, runs } = get();
    const latestMeeting = meetings[0];
    const latestRun = runs[0];
    if (latestMeeting && latestRun) {
      const pick =
        Date.parse(latestMeeting.updatedAt) >= Date.parse(latestRun.updatedAt)
          ? ({ kind: "meeting", id: latestMeeting.meetingId } as const)
          : ({ kind: "run", id: latestRun.runId } as const);
      await get().selectItem(pick);
    } else if (latestMeeting) {
      await get().selectItem({ kind: "meeting", id: latestMeeting.meetingId });
    } else if (latestRun) {
      await get().selectItem({ kind: "run", id: latestRun.runId });
    } else {
      await get().selectItem(null);
    }
  },

  selectItem: async (item) => {
    const seq = ++selectedSeq;
    syncSelectionHash(item, get().meta?.cwd);
    if (!item) {
      set({
        selected: null,
        meetingDetail: null,
        runDetail: null,
        detailLoading: false,
        detailError: null,
      });
      return;
    }
    set((s) => ({
      selected: item,
      detailError: null,
      detailLoading: true,
      meetingDetail:
        item.kind === "meeting" && s.meetingDetail?.meeting.meetingId === item.id
          ? s.meetingDetail
          : null,
      runDetail:
        item.kind === "run" && s.runDetail?.state.runId === item.id ? s.runDetail : null,
    }));
    try {
      if (item.kind === "meeting") {
        const detail = await api.getMeeting(item.id);
        if (seq === selectedSeq && get().selected?.kind === "meeting" && get().selected?.id === item.id) {
          set({ meetingDetail: detail, runDetail: null, detailLoading: false });
        }
      } else {
        const detail = await api.getRun(item.id);
        if (seq === selectedSeq && get().selected?.kind === "run" && get().selected?.id === item.id) {
          set({ runDetail: detail, meetingDetail: null, detailLoading: false });
        }
      }
    } catch (error) {
      if (seq !== selectedSeq) return;
      set({
        detailLoading: false,
        detailError:
          error instanceof Error ? error.message : translate(get().locale, "app.detailErrorTitle"),
      });
    }
  },

  selectItemInProject: async (dirPath, item) => {
    const targetKey = normalizeProjectKey(dirPath);
    const activeKey = normalizeProjectKey(get().meta?.cwd);
    if (targetKey && targetKey !== activeKey) {
      suppressProjectChangeKey = targetKey;
      try {
        const meta = await api.selectProject(dirPath, { allowNonGit: true });
        useLogStore.getState().clearAll();
        const cached = get().projectOverviews[targetKey];
        set((s) => ({
          meta,
          meetings: cached?.meetings ?? [],
          runs: cached?.runs ?? [],
          selected: item,
          meetingDetail: null,
          runDetail: null,
          detailError: null,
          projectOverviews: syncActiveProjectOverview(
            s.projectOverviews,
            meta,
            cached?.meetings ?? [],
            cached?.runs ?? [],
          ),
        }));
      } finally {
        window.setTimeout(() => {
          if (suppressProjectChangeKey === targetKey) suppressProjectChangeKey = null;
        }, 500);
      }
      await Promise.all([get().selectItem(item), get().refreshLists()]);
      return;
    }
    await get().selectItem(item);
  },

  openNewDialogInProject: async (dirPath, kind = "meeting") => {
    const targetKey = normalizeProjectKey(dirPath);
    const activeKey = normalizeProjectKey(get().meta?.cwd);
    if (targetKey && targetKey !== activeKey) {
      suppressProjectChangeKey = targetKey;
      try {
        const meta = await api.selectProject(dirPath, { allowNonGit: true });
        useLogStore.getState().clearAll();
        const cached = get().projectOverviews[targetKey];
        set((s) => ({
          meta,
          meetings: cached?.meetings ?? [],
          runs: cached?.runs ?? [],
          selected: null,
          meetingDetail: null,
          runDetail: null,
          detailError: null,
          projectOverviews: syncActiveProjectOverview(
            s.projectOverviews,
            meta,
            cached?.meetings ?? [],
            cached?.runs ?? [],
          ),
        }));
        void get().refreshLists();
      } finally {
        window.setTimeout(() => {
          if (suppressProjectChangeKey === targetKey) suppressProjectChangeKey = null;
        }, 500);
      }
    }
    set({ newDialogInitialKind: kind, newDialogDraft: null, newDialogOpen: true });
  },

  deleteItem: async (item) => {
    const curSel = get().selected;
    if (item.kind === "meeting") {
      await api.deleteMeeting(item.id);
      await get().refreshMeetings();
    } else {
      await api.deleteRun(item.id);
      await get().refreshRuns();
    }
    if (curSel?.kind === item.kind && curSel?.id === item.id) {
      await get().selectLatestItem();
    }
  },

  patchMeetingState: (nextMeeting) => {
    set((s) => {
      if (!s.meetingDetail || s.meetingDetail.meeting.meetingId !== nextMeeting.meetingId) {
        return s;
      }
      return {
        meetingDetail: {
          ...s.meetingDetail,
          meeting: nextMeeting,
        },
        meetings: s.meetings.map((item) =>
          item.meetingId === nextMeeting.meetingId
            ? {
                ...item,
                participants: nextMeeting.participants,
                summarizer: nextMeeting.summarizer,
                title: nextMeeting.title,
                updatedAt: nextMeeting.updatedAt,
              }
            : item,
        ),
      };
    });
  },

  refreshSelected: async () => {
    if (get().serverStopped || shuttingDown) return;
    const current = get().selected;
    if (!current) return;
    const seq = ++selectedSeq;
    try {
      if (current.kind === "meeting") {
        const existing = get().meetingDetail;
        const canIncremental = Boolean(
          existing &&
            existing.meeting.meetingId === current.id &&
            existing.meeting.rounds.length > 0,
        );
        const sinceRound = canIncremental
          ? existing!.meeting.rounds[existing!.meeting.rounds.length - 1]!.n
          : undefined;
        const detail = await trackPoll(
          api.getMeeting(current.id, sinceRound ? { sinceRound } : undefined),
        );
        if (seq === selectedSeq && get().selected?.kind === "meeting" && get().selected?.id === current.id) {
          set((s) => {
            if (
              sinceRound &&
              s.meetingDetail &&
              s.meetingDetail.meeting.meetingId === current.id
            ) {
              return {
                meetingDetail: {
                  ...detail,
                  roundQuestions: {
                    ...s.meetingDetail.roundQuestions,
                    ...detail.roundQuestions,
                  },
                  roundAnswers: {
                    ...s.meetingDetail.roundAnswers,
                    ...detail.roundAnswers,
                  },
                  roundSummaries: {
                    ...s.meetingDetail.roundSummaries,
                    ...detail.roundSummaries,
                  },
                },
                detailError: null,
              };
            }
            return { meetingDetail: detail, detailError: null };
          });
        }
      } else {
        const detail = await trackPoll(api.getRun(current.id));
        if (seq === selectedSeq && get().selected?.kind === "run" && get().selected?.id === current.id) {
          set({ runDetail: detail, detailError: null });
        }
      }
    } catch {
      // Keep stale view on transient refresh failure
    }
  },

  cancelJob: async (jobId) => {
    await api.cancelJob(jobId);
    await get().refreshJobs();
    const sel = get().selected;
    if (sel?.kind === "meeting") await get().refreshMeetings();
    else if (sel?.kind === "run") await get().refreshRuns();
    await get().refreshSelected();
  },

  selectProject: async (dirPath, options) => {
    const targetKey = normalizeProjectKey(dirPath);
    suppressProjectChangeKey = targetKey;
    try {
      const meta = await api.selectProject(dirPath, options);
      useLogStore.getState().clearAll();
      const cached = get().projectOverviews[targetKey];
      set((s) => ({
        meta,
        meetings: cached?.meetings ?? [],
        runs: cached?.runs ?? [],
        selected: null,
        meetingDetail: null,
        runDetail: null,
        detailError: null,
        projectOverviews: syncActiveProjectOverview(
          s.projectOverviews,
          meta,
          cached?.meetings ?? [],
          cached?.runs ?? [],
        ),
      }));
      await get().refreshLists();
      void get().refreshProjectOverviews();
    } finally {
      window.setTimeout(() => {
        if (suppressProjectChangeKey === targetKey) suppressProjectChangeKey = null;
      }, 500);
    }
  },

  bootstrapProject: async (dirPath) => {
    const res = await api.bootstrapProject(dirPath);
    useLogStore.getState().clearAll();
    set({
      meta: res.meta,
      selected: null,
      meetingDetail: null,
      runDetail: null,
      detailError: null,
    });
    await get().refreshLists();
    void get().refreshProjectOverviews();
    await get().selectLatestItem();
  },

  initCurrentProject: async () => {
    await api.initProject();
    await get().refreshMeta();
  },

  gitPrepare: async (action) => {
    const res = await api.gitPrepare(action);
    set({ meta: res.meta });
  },

  switchBranch: async (branch) => {
    const res = await api.switchBranch(branch);
    set({ meta: res.meta });
  },

  shutdownServer: async (force = false) => {
    shuttingDown = true;
    clearScheduledRefresh?.();
    if (inFlightPolls.size > 0) {
      await Promise.race([
        Promise.allSettled([...inFlightPolls]),
        new Promise((resolve) => window.setTimeout(resolve, 1500)),
      ]);
    }
    await waitForPendingApiRequests(3000);
    try {
      await api.shutdownServer(force);
    } catch (error) {
      shuttingDown = false;
      throw error;
    }
    activeSessionCleanup?.();
    activeSessionCleanup = null;
    set({
      serverStopped: true,
      sseConnected: false,
      projectDialogOpen: false,
      onboardingOpen: false,
      newDialogOpen: false,
      newDialogDraft: null,
      decisionsDialogOpen: false,
      settingsOpen: false,
      stopDialogOpen: false,
    });
  },

  init: async () => {
    shuttingDown = false;
    applyThemeClass(get().theme);
    try {
      await bootstrapAuth();
      const params = new URLSearchParams(window.location.search);
      const full = get().viewMode === "full";
      const setupAgents = full && params.get("setup") === "agents";
      const startMeeting = full && !setupAgents && params.get("new") === "meeting";
      const requestedCwd = params.get("cwd")?.trim();
      let invalidFolder = false;
      if (requestedCwd) {
        try {
          await api.selectProject(requestedCwd, { allowNonGit: true });
        } catch {
          invalidFolder = true;
        }
      }
      const fromHash = parseSelectionHash(window.location.hash);
      const boot = await api.getBootstrap(fromHash ? { kind: fromHash.kind, id: fromHash.id } : undefined);
      // Consume launcher hints only after a successful bootstrap. Reloading should resume the workspace.
      if (setupAgents || startMeeting || requestedCwd) {
        if (setupAgents) params.delete("setup");
        if (startMeeting) params.delete("new");
        if (requestedCwd) params.delete("cwd");
        const search = params.toString() ? "?" + params : "";
        window.history.replaceState({}, "", window.location.pathname + search + window.location.hash);
      }
      if (startMeeting && !invalidFolder) get().finishSetup("completed");
      useLogStore.getState().hydrateFromJobs(boot.jobs);
      const nextOverviews = syncActiveProjectOverview({}, boot.meta, boot.meetings, boot.runs);
      set({
        meta: boot.meta,
        meetings: boot.meetings,
        corruptMeetings: boot.corruptMeetings ?? [],
        runs: boot.runs,
        jobs: boot.jobs,
        projectOverviews: nextOverviews,
        selected: boot.selected,
        meetingDetail: boot.meetingDetail,
        runDetail: boot.runDetail,
        detailLoading: false,
        detailError: null,
        newDialogOpen: startMeeting && !invalidFolder,
        newDialogInitialKind: "meeting",
        agentSetupTask: (setupAgents || startMeeting) && !invalidFolder,
        handoffMeetingId: null,
        projectDialogOpen: full && invalidFolder,
        onboardingOpen: !invalidFolder && (setupAgents ||
          (full && !startMeeting && !boot.meta.hasProject && shouldOfferSetup())),
        ready: true,
        authError: null,
      });
      if (boot.selected && boot.meta.hasProject) {
        syncSelectionHash(boot.selected, boot.meta.cwd);
      }
      // Prefetch other recent projects in the background without delaying active workspace load
      void get().refreshProjectOverviews();
    } catch (error) {
      const msg =
        error instanceof ApiError && error.status === 401
          ? translate(get().locale, "app.authErrorToken")
          : error instanceof Error
            ? error.message
            : translate(get().locale, "app.connError");
      set({ ready: true, authError: msg });
      return () => {};
    }

    let refreshTimer: number | null = null;
    const pending = {
      meta: false,
      meetings: false,
      runs: false,
      jobs: false,
      selected: false,
    };
    const clearRefreshTimer = () => {
      if (refreshTimer !== null) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
    };
    clearScheduledRefresh = clearRefreshTimer;

    const scheduleParts = (parts: Partial<typeof pending>) => {
      if (get().serverStopped || shuttingDown) return;
      if (parts.meta) pending.meta = true;
      if (parts.meetings) pending.meetings = true;
      if (parts.runs) pending.runs = true;
      if (parts.jobs) pending.jobs = true;
      if (parts.selected) pending.selected = true;
      if (refreshTimer !== null) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        if (get().serverStopped || shuttingDown) return;
        const snapshot = { ...pending };
        pending.meta = false;
        pending.meetings = false;
        pending.runs = false;
        pending.jobs = false;
        pending.selected = false;
        if (snapshot.meta) void get().refreshMeta();
        if (snapshot.meetings) void get().refreshMeetings();
        if (snapshot.runs) void get().refreshRuns();
        if (snapshot.jobs) void get().refreshJobs();
        if (snapshot.selected) void get().refreshSelected();
      }, 180);
    };

    const unsubSse = subscribeEvents({
      onStatusChange: (sseConnected) => set({ sseConnected }),
      onJobStarted: ({ kind, targetId }) => {
        if (targetId) {
          useLogStore.getState().resetTarget(targetId);
        }
        const isMeeting = kind.startsWith("meeting");
        const isRun = kind.startsWith("run");
        scheduleParts({
          jobs: true,
          meetings: isMeeting,
          runs: isRun,
        });
      },
      onJobLog: ({ targetId, time, line, event, vars }) => {
        if (!targetId) return;
        useLogStore.getState().appendLog(targetId, { time, line, event, vars });
      },
      onJobFinished: ({ kind, targetId }) => {
        const sel = get().selected;
        const isMeeting = kind.startsWith("meeting");
        const isRun = kind.startsWith("run");
        const matchesSelected = Boolean(
          sel && (!targetId || sel.id === targetId),
        );
        scheduleParts({
          jobs: true,
          meetings: isMeeting,
          runs: isRun,
          selected: matchesSelected,
          meta: isRun,
        });
      },
      onMeetingUpdated: ({ meetingId, reason, fromController, cwd }) => {
        // Only the new-task tab follows an external assistant. Other tabs keep their place.
        if (reason === "created" && fromController && get().agentSetupTask && get().newDialogOpen) {
          void (async () => {
            if (normalizeProjectKey(get().meta?.cwd) !== normalizeProjectKey(cwd)) await get().refreshMeta();
            const state = get();
            if (!state.agentSetupTask || !state.newDialogOpen || state.viewMode !== "full" ||
                normalizeProjectKey(state.meta?.cwd) !== normalizeProjectKey(cwd)) return;
            // A faster progress refresh may finish loading the detail before selectItem.
            set({ handoffMeetingId: meetingId, agentSetupTask: false });
            await state.selectItem({ kind: "meeting", id: meetingId });
          })().catch(() => scheduleParts({ meta: true, meetings: true }));
        }
        const sel = get().selected;
        const matchesSelected = Boolean(
          sel && sel.kind === "meeting" && (!meetingId || sel.id === meetingId),
        );
        if (reason === "deleted" && matchesSelected) {
          void get()
            .refreshMeetings()
            .then(() => get().selectLatestItem());
          return;
        }
        scheduleParts({
          meetings: true,
          selected: matchesSelected,
        });
      },
      onRunUpdated: ({ runId, status, reason }) => {
        const sel = get().selected;
        const matchesSelected = Boolean(
          sel && sel.kind === "run" && (!runId || sel.id === runId),
        );
        if (reason === "deleted" && matchesSelected) {
          void get()
            .refreshRuns()
            .then(() => get().selectLatestItem());
          return;
        }
        scheduleParts({
          runs: true,
          selected: matchesSelected,
          meta: status === "approved" || status === "stopped" || status === "error",
        });
      },
      onProjectChanged: ({ cwd, reason }) => {
        if (get().serverStopped || shuttingDown) return;
        const incomingKey = normalizeProjectKey(cwd);
        const prevKey = normalizeProjectKey(get().meta?.cwd);
        if (suppressProjectChangeKey && incomingKey === suppressProjectChangeKey) {
          suppressProjectChangeKey = null;
          return;
        }
        if ((reason === "select" || reason === "bootstrap") && incomingKey !== prevKey) {
          useLogStore.getState().clearAll();
          set({
            selected: null,
            meetingDetail: null,
            runDetail: null,
            detailError: null,
          });
          void get().refreshLists();
          void get().refreshProjectOverviews();
        } else {
          scheduleParts({
            meta: true,
            meetings: true,
            runs: true,
            jobs: reason !== "meeting-config" && reason !== "defaults-updated",
          });
        }
      },
    }, get().agentSetupTask && get().newDialogOpen ? performance.timeOrigin : undefined);

    let lastFocusAt = 0;
    const onFocus = () => {
      if (get().serverStopped || shuttingDown) return;
      const now = Date.now();
      if (now - lastFocusAt < 5000) return;
      lastFocusAt = now;
      scheduleParts({
        meta: true,
        meetings: true,
        runs: true,
        selected: Boolean(get().selected),
      });
    };
    window.addEventListener("focus", onFocus);

    const teardown = () => {
      unsubSse();
      window.removeEventListener("focus", onFocus);
      clearRefreshTimer();
      if (clearScheduledRefresh === clearRefreshTimer) clearScheduledRefresh = null;
      if (activeSessionCleanup === teardown) activeSessionCleanup = null;
    };

    activeSessionCleanup = teardown;
    return teardown;
  },
}));
