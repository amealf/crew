import { api } from "./api";
import { useCrewStore, type ViewMode } from "./store";
import type { AgentSnapshot, AttachmentUploadInput } from "../types/crew";

async function sleep(ms: number) {
  await new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function waitForMeetingCompletion(meetingId: string, timeoutSec = 900): Promise<AgentSnapshot> {
  const deadline = Date.now() + Math.max(10, timeoutSec) * 1000;
  while (Date.now() < deadline) {
    const snap = await api.getAgentSnapshot({ meetingId });
    const round = snap.latestMeeting?.latestRound;
    if (!snap.latestMeeting?.activeJobId && round && round.status !== "running") {
      return snap;
    }
    await sleep(900);
  }
  throw new Error(`Timed out waiting for meeting ${meetingId} after ${timeoutSec}s.`);
}

function normalizeAttachmentPaths(paths?: string[]): AttachmentUploadInput[] | undefined {
  if (!Array.isArray(paths) || paths.length === 0) return undefined;
  const cleaned = paths.map((p) => String(p).trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned.map((p) => ({ path: p })) : undefined;
}

export interface CrewBrowserBridge {
  version: string;
  getState: (options?: { meetingId?: string; runId?: string }) => Promise<AgentSnapshot>;
  openProject: (dirPath: string) => Promise<AgentSnapshot>;
  ask: (options: {
    question: string;
    models?: string[];
    noSummary?: boolean;
    attachments?: string[];
    wait?: boolean;
    timeoutSec?: number;
  }) => Promise<{ meetingId: string; jobId: string; snapshot?: AgentSnapshot }>;
  followUp: (options: {
    meetingId?: string;
    question: string;
    to?: string;
    noSummary?: boolean;
    attachments?: string[];
    wait?: boolean;
    timeoutSec?: number;
  }) => Promise<{ meetingId: string; jobId: string; snapshot?: AgentSnapshot }>;
  decide: (options: {
    meetingId?: string;
    adopt?: string;
    text?: string;
    title?: string;
    round?: number;
  }) => Promise<unknown>;
  startRelay: (options: {
    goal: string;
    name?: string;
    designer?: string;
    builder?: string;
    reviewer?: string;
    includeDesign?: boolean;
    approveDesign?: boolean;
    humanReview?: boolean;
    maxRounds?: number;
    attachments?: string[];
  }) => Promise<unknown>;
  approveRun: (runId?: string) => Promise<unknown>;
  reviseRun: (runId: string, note: string) => Promise<unknown>;
  mergeRun: (runId?: string) => Promise<unknown>;
  switchView: (mode: ViewMode) => void;
}

declare global {
  interface Window {
    crew?: CrewBrowserBridge;
  }
}

export function installAgentBridge(): void {
  if (typeof window === "undefined") return;
  const bridge: CrewBrowserBridge = {
    version: "1.0",
    async getState(options) {
      return api.getAgentSnapshot(options);
    },
    async openProject(dirPath) {
      await useCrewStore.getState().selectProject(dirPath, { allowNonGit: true });
      return api.getAgentSnapshot();
    },
    async ask({ question, models, noSummary, attachments, wait = true, timeoutSec = 900 }) {
      const prefs = useCrewStore.getState().meta?.preferences;
      const effectiveNoSummary =
        typeof noSummary === "boolean" ? noSummary : prefs?.agentDefaultConductorMode !== false;
      const started = await api.createMeeting({
        question,
        ...(models?.length ? { participants: models } : {}),
        noSummary: effectiveNoSummary,
        attachments: normalizeAttachmentPaths(attachments),
      });
      await useCrewStore.getState().refreshLists();
      await useCrewStore.getState().selectItem({ kind: "meeting", id: started.meetingId });
      if (!wait) return started;
      const snapshot = await waitForMeetingCompletion(started.meetingId, timeoutSec);
      await useCrewStore.getState().refreshSelected();
      return { ...started, snapshot };
    },
    async followUp({ meetingId, question, to, noSummary, attachments, wait = true, timeoutSec = 900 }) {
      const store = useCrewStore.getState();
      const targetId =
        meetingId ||
        (store.selected?.kind === "meeting" ? store.selected.id : store.meetings[0]?.meetingId);
      if (!targetId) throw new Error("No active meeting found. Call window.crew.ask() first.");
      const effectiveNoSummary =
        typeof noSummary === "boolean"
          ? noSummary
          : store.meta?.preferences?.agentDefaultConductorMode !== false;
      const started = await api.askFollowUp(targetId, {
        question,
        ...(to && to !== "__all__" ? { to } : {}),
        noSummary: effectiveNoSummary,
        attachments: normalizeAttachmentPaths(attachments),
      });
      await store.refreshMeetings();
      if (!wait) return started;
      const snapshot = await waitForMeetingCompletion(targetId, timeoutSec);
      await useCrewStore.getState().refreshSelected();
      return { ...started, snapshot };
    },
    async decide({ meetingId, adopt, text, title, round }) {
      const store = useCrewStore.getState();
      const targetId =
        meetingId ||
        (store.selected?.kind === "meeting" ? store.selected.id : store.meetings[0]?.meetingId);
      if (!targetId) throw new Error("No meeting found to record a decision.");
      const res = await api.commitDecision(targetId, {
        ...(adopt ? { adopt } : {}),
        ...(text ? { text } : {}),
        ...(title ? { title } : {}),
        ...(round ? { round } : {}),
      });
      await store.refreshMeetings();
      await store.refreshSelected();
      return res;
    },
    async startRelay({
      goal,
      name,
      designer = "claude:claude-opus-5-5",
      builder = "codex:gpt-6.2-astra",
      reviewer = "codex:gpt-6.2-sol",
      includeDesign = true,
      approveDesign = true,
      humanReview = true,
      maxRounds = 2,
      attachments,
    }) {
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(2, 14);
      const taskName = name?.trim() || `agent-relay-${stamp}`;
      const res = await api.startRun({
        sheetDraft: {
          name: taskName,
          goal,
          designer,
          builder,
          reviewer,
          includeDesign,
          approveDesign,
          humanReview,
          maxRounds,
        },
        attachments: normalizeAttachmentPaths(attachments),
      });
      await useCrewStore.getState().refreshLists();
      if ("runId" in res) {
        await useCrewStore.getState().selectItem({ kind: "run", id: res.runId });
      }
      return res;
    },
    async approveRun(runId) {
      const store = useCrewStore.getState();
      const targetId =
        runId || (store.selected?.kind === "run" ? store.selected.id : store.runs[0]?.runId);
      if (!targetId) throw new Error("No relay run found to approve.");
      const res = await api.approveRun(targetId, { actor: "agent" });
      await store.refreshRuns();
      await store.refreshSelected();
      return res;
    },
    async reviseRun(runId, note) {
      const res = await api.reviseRun(runId, note, { actor: "agent" });
      await useCrewStore.getState().refreshRuns();
      await useCrewStore.getState().refreshSelected();
      return res;
    },
    async mergeRun(runId) {
      const store = useCrewStore.getState();
      const targetId =
        runId || (store.selected?.kind === "run" ? store.selected.id : store.runs[0]?.runId);
      if (!targetId) throw new Error("No relay run found to merge.");
      const res = await api.mergeRun(targetId, { actor: "agent" });
      await store.refreshRuns();
      await store.refreshSelected();
      return res;
    },
    switchView(mode) {
      useCrewStore.getState().setViewMode(mode);
    },
  };
  window.crew = bridge;
}
