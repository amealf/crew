export interface SseHandlers {
  onJobStarted?: (data: { jobId: string; kind: string; targetId: string | null; startedAt: string }) => void;
  onJobLog?: (data: {
    jobId: string;
    targetId: string | null;
    time: string;
    line: string;
    event?: string;
    vars?: Record<string, unknown>;
  }) => void;
  onJobFinished?: (data: {
    jobId: string;
    kind: string;
    targetId: string | null;
    status: string;
    exitCode: number | null;
    error: string | null;
  }) => void;
  onMeetingUpdated?: (data: { meetingId: string; reason: string; fromController?: boolean; cwd?: string }) => void;
  onRunUpdated?: (data: { runId: string; status: string; round?: number; nextStep?: string; reason?: string }) => void;
  onProjectChanged?: (data: { cwd: string; projectName: string; reason?: string }) => void;
  onStatusChange?: (connected: boolean) => void;
}

export function subscribeEvents(handlers: SseHandlers, handoffSince?: number): () => void {
  const query = handoffSince ? "?handoffSince=" + Math.floor(handoffSince) : "";
  const source = new EventSource("/api/events" + query, { withCredentials: true });

  const parse = <T>(event: Event): T | null => {
    try {
      return JSON.parse((event as MessageEvent<string>).data) as T;
    } catch {
      return null;
    }
  };

  source.addEventListener("open", () => handlers.onStatusChange?.(true));
  source.addEventListener("error", () => handlers.onStatusChange?.(false));

  source.addEventListener("job.started", (ev) => {
    const data = parse<Parameters<NonNullable<SseHandlers["onJobStarted"]>>[0]>(ev);
    if (data) handlers.onJobStarted?.(data);
  });
  source.addEventListener("job.log", (ev) => {
    const data = parse<Parameters<NonNullable<SseHandlers["onJobLog"]>>[0]>(ev);
    if (data) handlers.onJobLog?.(data);
  });
  source.addEventListener("job.finished", (ev) => {
    const data = parse<Parameters<NonNullable<SseHandlers["onJobFinished"]>>[0]>(ev);
    if (data) handlers.onJobFinished?.(data);
  });
  source.addEventListener("meeting.updated", (ev) => {
    const data = parse<Parameters<NonNullable<SseHandlers["onMeetingUpdated"]>>[0]>(ev);
    if (data) handlers.onMeetingUpdated?.(data);
  });
  source.addEventListener("run.updated", (ev) => {
    const data = parse<Parameters<NonNullable<SseHandlers["onRunUpdated"]>>[0]>(ev);
    if (data) handlers.onRunUpdated?.(data);
  });
  source.addEventListener("project.changed", (ev) => {
    const data = parse<Parameters<NonNullable<SseHandlers["onProjectChanged"]>>[0]>(ev);
    if (data) handlers.onProjectChanged?.(data);
  });

  return () => {
    source.close();
  };
}
