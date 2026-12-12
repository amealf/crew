import type {
  AgentSnapshot,
  AttachmentUploadInput,
  BootstrapResult,
  CorruptMeetingItem,
  CreateTaskPayload,
  DecisionCommitResult,
  DecisionEntry,
  DecisionPreview,
  DefaultsInfo,
  DryRunResult,
  EnvCheckResult,
  JobSummary,
  ListDirsResult,
  MeetingDetail,
  MeetingListItem,
  MetaInfo,
  ProjectInspectResult,
  ProjectOverviewEntry,
  RunDetail,
  RunListItem,
  ServiceAutoStartInfo,
  TaskListItem,
  UserPreferences,
} from "../types/crew";

let sessionToken: string | null = null;
const pendingApiRequests = new Set<Promise<unknown>>();

export async function waitForPendingApiRequests(timeoutMs = 3000): Promise<void> {
  if (pendingApiRequests.size === 0) return;
  await Promise.race([
    Promise.allSettled([...pendingApiRequests]),
    new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs)),
  ]);
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown> | null;
  constructor(
    status: number,
    message: string,
    code = "API_ERROR",
    details: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const execute = async (): Promise<T> => {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    if (sessionToken && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${sessionToken}`);
    }
    const res = await fetch(url, {
      credentials: "include",
      ...init,
      headers,
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    if (text) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        if (!res.ok) throw new ApiError(res.status, text || "Request failed");
      }
    }
    if (!res.ok) {
      const details =
        data.details && typeof data.details === "object" && !Array.isArray(data.details)
          ? (data.details as Record<string, unknown>)
          : null;
      throw new ApiError(
        res.status,
        typeof data.error === "string" ? data.error : `Request failed (${res.status})`,
        typeof data.code === "string" ? data.code : "API_ERROR",
        details,
      );
    }
    return data as T;
  };
  const promise = execute();
  const track =
    !url.startsWith("/api/server/shutdown") && !url.startsWith("/api/project/browse");
  if (!track) return promise;
  pendingApiRequests.add(promise);
  const cleanup = () => {
    pendingApiRequests.delete(promise);
  };
  promise.then(cleanup, cleanup);
  return promise;
}

export async function bootstrapAuth(): Promise<void> {
  const url = new URL(window.location.href);
  const token = url.searchParams.get("token");
  if (!token) return;
  sessionToken = token;
  await requestJson<{ ok: boolean }>("/api/auth/session", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
  url.searchParams.delete("token");
  const cleanUrl = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState({}, "", cleanUrl || "/");
}

export const api = {
  getBootstrap: (options?: { kind?: "meeting" | "run"; id?: string }) => {
    const params = new URLSearchParams();
    if (options?.kind && options?.id) {
      params.set("kind", options.kind);
      params.set("id", options.id);
    }
    const qs = params.toString();
    return requestJson<BootstrapResult>(qs ? `/api/bootstrap?${qs}` : "/api/bootstrap");
  },
  getAgentSnapshot: (options?: { meetingId?: string; runId?: string }) => {
    const params = new URLSearchParams();
    if (options?.meetingId) params.set("meetingId", options.meetingId);
    if (options?.runId) params.set("runId", options.runId);
    const qs = params.toString();
    return requestJson<AgentSnapshot>(qs ? `/api/agent/snapshot?${qs}` : "/api/agent/snapshot");
  },
  getAutoStart: () => requestJson<ServiceAutoStartInfo>("/api/service/autostart"),
  setAutoStart: (enabled: boolean) =>
    requestJson<{ ok: boolean; service: ServiceAutoStartInfo; preferences: UserPreferences }>(
      "/api/service/autostart",
      {
        method: "POST",
        body: JSON.stringify({ enabled }),
      },
    ),
  getMeta: () => requestJson<MetaInfo>("/api/meta"),
  getProjectsOverview: (options?: { excludeCurrent?: boolean }) =>
    requestJson<{ projects: ProjectOverviewEntry[] }>(
      options?.excludeCurrent
        ? "/api/projects/overview?excludeCurrent=1"
        : "/api/projects/overview",
    ),
  getEnv: (options?: { refresh?: boolean }) =>
    requestJson<EnvCheckResult>(options?.refresh ? "/api/env?refresh=1" : "/api/env"),
  browseProject: (initialPath?: string, signal?: AbortSignal) =>
    requestJson<{ cancelled: boolean; path: string | null }>("/api/project/browse", {
      method: "POST",
      body: JSON.stringify(initialPath ? { initialPath } : {}),
      signal,
    }),
  listDirs: (dirPath?: string) =>
    requestJson<ListDirsResult>("/api/project/list-dirs", {
      method: "POST",
      body: JSON.stringify(dirPath ? { path: dirPath } : {}),
    }),
  inspectProject: (dirPath: string) =>
    requestJson<ProjectInspectResult>("/api/project/inspect", {
      method: "POST",
      body: JSON.stringify({ path: dirPath }),
    }),
  selectProject: (dirPath: string, options?: { allowNonGit?: boolean }) =>
    requestJson<MetaInfo>("/api/project/select", {
      method: "POST",
      body: JSON.stringify({ path: dirPath, ...(options?.allowNonGit ? { allowNonGit: true } : {}) }),
    }),
  bootstrapProject: (dirPath: string) =>
    requestJson<{ ok: boolean; meta: MetaInfo; logs: string[] }>("/api/project/bootstrap", {
      method: "POST",
      body: JSON.stringify({ path: dirPath }),
    }),
  initProject: () =>
    requestJson<{ ok: boolean; logs: string[] }>("/api/project/init", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  gitPrepare: (action: "commit-crew" | "initial-commit" | "stash", message?: string) =>
    requestJson<{
      ok: boolean;
      meta: MetaInfo;
      result: {
        committed?: boolean;
        stashed?: boolean;
        files?: string[];
        stashTag?: string | null;
        stashCommit?: string | null;
      };
    }>(
      "/api/project/git-prepare",
      {
        method: "POST",
        body: JSON.stringify(message ? { action, message } : { action }),
      },
    ),
  switchBranch: (branch: string) =>
    requestJson<{ ok: boolean; meta: MetaInfo }>("/api/project/switch-branch", {
      method: "POST",
      body: JSON.stringify({ branch }),
    }),
  saveMeetingConfig: (payload: {
    participants: string[];
    summarizer?: string;
    timeoutMinutes?: number;
  }) =>
    requestJson<{ ok: boolean; path: string; config: DefaultsInfo["meetingConfig"] }>(
      "/api/config/meeting",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  savePreferences: (payload: Partial<UserPreferences>) =>
    requestJson<{ ok: boolean; preferences: UserPreferences }>("/api/config/preferences", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  saveDefaults: (payload: {
    participants?: string[];
    summarizer?: string;
    timeoutMinutes?: number;
    relayRoles?: {
      designer: string;
      builder: string;
      reviewer: string;
    };
  }) =>
    requestJson<{ ok: boolean } & DefaultsInfo>("/api/config/defaults", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  shutdownServer: (force = false) =>
    requestJson<{ ok: boolean }>("/api/server/shutdown", {
      method: "POST",
      body: JSON.stringify({ force }),
    }),
  getJobs: () => requestJson<{ jobs: JobSummary[] }>("/api/jobs"),
  cancelJob: (jobId: string) =>
    requestJson<{ ok: boolean; status: string }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST",
    }),

  getMeetings: () =>
    requestJson<{ meetings: MeetingListItem[]; corruptMeetings?: CorruptMeetingItem[] }>(
      "/api/meetings",
    ),
  getMeeting: (id: string, options?: { sinceRound?: number }) => {
    const base = `/api/meetings/${encodeURIComponent(id)}`;
    const url =
      options?.sinceRound && Number.isInteger(options.sinceRound) && options.sinceRound > 0
        ? `${base}?sinceRound=${options.sinceRound}`
        : base;
    return requestJson<MeetingDetail>(url);
  },
  getMeetingFile: (id: string, filePath: string) =>
    requestJson<{ path: string; content: string }>(
      `/api/meetings/${encodeURIComponent(id)}/file?path=${encodeURIComponent(filePath)}`,
    ),
  meetingAttachmentUrl: (id: string, filePath: string) =>
    `/api/meetings/${encodeURIComponent(id)}/attachment?path=${encodeURIComponent(filePath)}`,
  createMeeting: (payload: {
    question: string;
    participants?: string[];
    noSummary?: boolean;
    attachments?: AttachmentUploadInput[];
  }) =>
    requestJson<{ jobId: string; meetingId: string }>("/api/meetings", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateMeeting: (id: string, payload: { title: string }) =>
    requestJson<{ ok: boolean; meeting: MeetingDetail["meeting"] }>(
      `/api/meetings/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(payload) },
    ),
  updateMeetingParticipants: (
    id: string,
    payload: { participants: string[]; summarizer?: string },
  ) =>
    requestJson<{ ok: boolean; meeting: MeetingDetail["meeting"] }>(
      `/api/meetings/${encodeURIComponent(id)}/participants`,
      { method: "PATCH", body: JSON.stringify(payload) },
    ),
  deleteMeeting: (id: string) =>
    requestJson<{ ok: boolean; deleted: string }>(
      `/api/meetings/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  askFollowUp: (
    id: string,
    payload: {
      question: string;
      to?: string;
      noSummary?: boolean;
      attachments?: AttachmentUploadInput[];
    },
  ) =>
    requestJson<{ jobId: string; meetingId: string }>(
      `/api/meetings/${encodeURIComponent(id)}/ask`,
      { method: "POST", body: JSON.stringify(payload) },
    ),
  retryMeeting: (id: string) =>
    requestJson<{ jobId: string; meetingId: string }>(
      `/api/meetings/${encodeURIComponent(id)}/retry`,
      { method: "POST", body: JSON.stringify({}) },
    ),
  summarizeMeeting: (id: string, by?: string) =>
    requestJson<{ jobId: string; meetingId: string }>(
      `/api/meetings/${encodeURIComponent(id)}/summarize`,
      { method: "POST", body: JSON.stringify(by ? { by } : {}) },
    ),
  previewDecision: (
    id: string,
    payload: { adopt?: string; text?: string; title?: string; adoptedFrom?: string; round?: number },
  ) =>
    requestJson<DecisionPreview>(
      `/api/meetings/${encodeURIComponent(id)}/decide/preview`,
      { method: "POST", body: JSON.stringify(payload) },
    ),
  commitDecision: (
    id: string,
    payload: { adopt?: string; text?: string; title?: string; adoptedFrom?: string; round?: number },
  ) =>
    requestJson<DecisionCommitResult>(
      `/api/meetings/${encodeURIComponent(id)}/decide`,
      { method: "POST", body: JSON.stringify(payload) },
    ),
  getDecisions: () =>
    requestJson<{ exists: boolean; raw: string; entries: DecisionEntry[] }>("/api/decisions"),

  getRuns: () => requestJson<{ runs: RunListItem[] }>("/api/runs"),
  getRun: (id: string) => requestJson<RunDetail>(`/api/runs/${encodeURIComponent(id)}`),
  getRunFile: (id: string, filePath: string) =>
    requestJson<{ path: string; content: string; truncated: boolean }>(
      `/api/runs/${encodeURIComponent(id)}/file?path=${encodeURIComponent(filePath)}`,
    ),
  runShotUrl: (id: string, fileName: string) =>
    `/api/runs/${encodeURIComponent(id)}/shot/${encodeURIComponent(fileName)}`,
  runAttachmentUrl: (id: string, filePath: string) =>
    `/api/runs/${encodeURIComponent(id)}/attachment?path=${encodeURIComponent(filePath)}`,
  approveRun: (id: string, options?: { actor?: "agent" }) =>
    requestJson<{ jobId: string; runId: string }>(`/api/runs/${encodeURIComponent(id)}/approve`, {
      method: "POST",
      headers: options?.actor === "agent" ? { "X-Crew-Actor": "agent" } : undefined,
      body: JSON.stringify({}),
    }),
  reviseRun: (id: string, note: string, options?: { actor?: "agent" }) =>
    requestJson<{ jobId: string; runId: string }>(`/api/runs/${encodeURIComponent(id)}/revise`, {
      method: "POST",
      headers: options?.actor === "agent" ? { "X-Crew-Actor": "agent" } : undefined,
      body: JSON.stringify({ note }),
    }),
  resumeRun: (id: string, extendHours?: number) =>
    requestJson<{ jobId: string; runId: string }>(`/api/runs/${encodeURIComponent(id)}/resume`, {
      method: "POST",
      body: JSON.stringify(extendHours ? { extendHours } : {}),
    }),
  mergeRun: (id: string, options?: { actor?: "agent" }) =>
    requestJson<{ ok: boolean; state: RunDetail["state"]; merged: Record<string, unknown> }>(
      `/api/runs/${encodeURIComponent(id)}/merge`,
      {
        method: "POST",
        headers: options?.actor === "agent" ? { "X-Crew-Actor": "agent" } : undefined,
        body: JSON.stringify({}),
      },
    ),
  abandonRun: (id: string) =>
    requestJson<{ ok: boolean; state: RunDetail["state"] }>(
      `/api/runs/${encodeURIComponent(id)}/abandon`,
      { method: "POST", body: JSON.stringify({}) },
    ),
  restoreRunStash: (id: string) =>
    requestJson<{ ok: boolean; state: RunDetail["state"]; result: Record<string, unknown> }>(
      `/api/runs/${encodeURIComponent(id)}/restore-stash`,
      { method: "POST", body: JSON.stringify({}) },
    ),
  updateRun: (id: string, payload: { title: string }) =>
    requestJson<{ ok: boolean; state: RunDetail["state"] }>(
      `/api/runs/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(payload) },
    ),
  updateRunRoles: (
    id: string,
    payload: { designer?: string; builder?: string; reviewer?: string },
  ) =>
    requestJson<{ ok: boolean; taskSheet: RunDetail["taskSheet"] }>(
      `/api/runs/${encodeURIComponent(id)}/roles`,
      { method: "PATCH", body: JSON.stringify(payload) },
    ),
  deleteRun: (id: string) =>
    requestJson<{ ok: boolean; deleted: string }>(
      `/api/runs/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  getTasks: () => requestJson<{ tasks: TaskListItem[] }>("/api/tasks"),
  createTask: (payload: CreateTaskPayload) =>
    requestJson<{ ok: boolean; name: string; path: string; warnings: string[] }>("/api/tasks", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  startRun: (payload: {
    taskName?: string;
    dryRun?: boolean;
    sheetDraft?: Omit<CreateTaskPayload, "overwrite">;
    attachments?: AttachmentUploadInput[];
    stashedUserChanges?: {
      files?: string[];
      stashTag?: string | null;
      stashCommit?: string | null;
    };
  }) =>
    requestJson<{ jobId: string; runId: string; warnings: string[] } | DryRunResult>("/api/runs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getDefaults: () => requestJson<DefaultsInfo>("/api/config/defaults"),
};
