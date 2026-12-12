import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ArrowLeftIcon,
  BotIcon,
  CheckIcon,
  CopyIcon,
  FolderOpenIcon,
  PlayIcon,
  RefreshCwIcon,
  SettingsIcon,
  SquareIcon,
} from "lucide-react";
import { useI18n } from "~/i18n";
import { formatApiError } from "~/i18n/formatters";
import {
  MODEL_CATALOG,
  PRIMARY_TOOLS,
  RECOMMENDED_RELAY_ROLES,
  formatWorkerSpec,
} from "~/lib/models";
import { cn } from "~/lib/utils";
import { api } from "~/runtime/api";
import { useCrewStore } from "~/runtime/store";
import type { AgentSnapshot, AttachmentUploadInput, ToolName } from "~/types/crew";

type AgentMode = "ask" | "followup" | "relay";

const TOOL_LABELS: Record<ToolName, string> = {
  claude: "Claude",
  codex: "GPT (Codex)",
  agy: "Gemini (agy)",
  grok: "Grok",
  mock: "Mock",
};

function parseAttachmentPathsInput(raw: string): AttachmentUploadInput[] | undefined {
  const items = raw
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items.map((p) => ({ path: p })) : undefined;
}

export function AgentConsole() {
  const { locale, t } = useI18n();
  const isZh = locale === "zh";
  const { meta, jobs, meetings, runs, sseConnected, setViewMode, setSettingsOpen, selectProject, cancelJob, refreshLists } =
    useCrewStore(
      useShallow((s) => ({
        meta: s.meta,
        jobs: s.jobs,
        meetings: s.meetings,
        runs: s.runs,
        sseConnected: s.sseConnected,
        setViewMode: s.setViewMode,
        setSettingsOpen: s.setSettingsOpen,
        selectProject: s.selectProject,
        cancelJob: s.cancelJob,
        refreshLists: s.refreshLists,
      })),
    );

  const [snapshot, setSnapshot] = useState<AgentSnapshot | null>(null);
  const [loadingSnap, setLoadingSnap] = useState(false);
  const [selectedMeetingId, setSelectedMeetingId] = useState<string>("");
  const [selectedRunId, setSelectedRunId] = useState<string>("");
  const [cwdInput, setCwdInput] = useState<string>(meta?.cwd ?? "");
  const [switchingCwd, setSwitchingCwd] = useState(false);

  const [mode, setMode] = useState<AgentMode>("ask");
  const [enabledTools, setEnabledTools] = useState<Record<string, boolean>>({});
  const [toolModels, setToolModels] = useState<Record<string, string>>({});
  const [conductorMode, setConductorMode] = useState<boolean>(
    meta?.preferences?.agentDefaultConductorMode !== false,
  );
  const [followUpTarget, setFollowUpTarget] = useState<string>("__all__");

  // Relay fields
  const [designerTool, setDesignerTool] = useState<ToolName>(RECOMMENDED_RELAY_ROLES.designer.tool);
  const [designerModel, setDesignerModel] = useState<string>(RECOMMENDED_RELAY_ROLES.designer.model);
  const [builderTool, setBuilderTool] = useState<ToolName>(RECOMMENDED_RELAY_ROLES.builder.tool);
  const [builderModel, setBuilderModel] = useState<string>(RECOMMENDED_RELAY_ROLES.builder.model);
  const [reviewerTool, setReviewerTool] = useState<ToolName>(RECOMMENDED_RELAY_ROLES.reviewer.tool);
  const [reviewerModel, setReviewerModel] = useState<string>(RECOMMENDED_RELAY_ROLES.reviewer.model);
  const [includeDesign, setIncludeDesign] = useState(true);
  const [approveDesign, setApproveDesign] = useState(true);
  const [humanReview, setHumanReview] = useState(true);
  const [maxRounds, setMaxRounds] = useState("2");

  // Shared composer
  const [prompt, setPrompt] = useState("");
  const [attachmentsRaw, setAttachmentsRaw] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Results & Relay helpers
  const [showJson, setShowJson] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [reviseNote, setReviseNote] = useState("");
  const [relayBusy, setRelayBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);

  const snapshotRequest = useRef(0);
  useEffect(() => {
    setCwdInput(meta?.cwd ?? "");
  }, [meta?.cwd]);

  const loadSnapshot = useCallback(
    async (opts?: { meetingId?: string; runId?: string }) => {
      const request = ++snapshotRequest.current;
      setLoadingSnap(true);
      try {
        const next = await api.getAgentSnapshot({
          meetingId: opts?.meetingId ?? (selectedMeetingId || undefined),
          runId: opts?.runId ?? (selectedRunId || undefined),
        });
        if (request !== snapshotRequest.current) return;
        setSnapshot(next);
        if (!selectedMeetingId && next.latestMeeting?.meetingId) {
          setSelectedMeetingId(next.latestMeeting.meetingId);
        }
        if (!selectedRunId && next.latestRun?.runId) {
          setSelectedRunId(next.latestRun.runId);
        }
      } catch (err) {
        if (request === snapshotRequest.current) setActionError(formatApiError(err, t));
      } finally {
        if (request === snapshotRequest.current) setLoadingSnap(false);
      }
    },
    [selectedMeetingId, selectedRunId, t],
  );

  // Initial sync & live SSE reactive reload
  const jobsSig = jobs.map((j) => `${j.jobId}:${j.status}:${j.logs.length}`).join("|");
  const meetingsSig = meetings.map((m) => `${m.meetingId}:${m.status}:${m.updatedAt}`).join("|");
  const runsSig = runs.map((r) => `${r.runId}:${r.status}:${r.round}:${r.updatedAt}`).join("|");

  useEffect(() => {
    void loadSnapshot();
  }, [meta?.cwd, jobsSig, meetingsSig, runsSig, selectedMeetingId, selectedRunId, loadSnapshot]);

  useEffect(() => {
    if (meta?.preferences?.agentDefaultConductorMode !== undefined) {
      setConductorMode(meta.preferences.agentDefaultConductorMode !== false);
    }
  }, [meta?.preferences?.agentDefaultConductorMode]);

  // Pre-select installed tools cleanly on first snapshot load
  const [seededTools, setSeededTools] = useState(false);
  useEffect(() => {
    if (seededTools || !snapshot?.tools?.length) return;
    const installed = snapshot.tools.filter((item) => item.installed && item.tool !== "mock");
    if (!installed.length) return;
    setEnabledTools(Object.fromEntries(installed.map((item) => [item.tool, true])));
    setSeededTools(true);
  }, [seededTools, snapshot?.tools]);

  const installedMap = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const item of snapshot?.tools ?? []) {
      map.set(item.tool, item.installed);
    }
    return map;
  }, [snapshot?.tools]);

  const activeRunningJob = snapshot?.activeJobs?.[0] ?? null;
  const statusValue = snapshot?.status ?? "idle";

  const statusStyle = (() => {
    switch (statusValue) {
      case "running":
        return "border-l-blue-500 bg-card";
      case "partial":
      case "waiting_approval":
        return "border-l-amber-500 bg-card";
      case "error":
        return "border-l-destructive bg-card";
      case "done":
        return "border-l-emerald-600 bg-card";
      default:
        return "border-l-border bg-card";
    }
  })();

  const handleSwitchCwd = async (targetPath?: string) => {
    const next = (targetPath ?? cwdInput).trim();
    if (!next) return;
    setActionError(null);
    setActionNotice(null);
    setSwitchingCwd(true);
    try {
      await selectProject(next, { allowNonGit: true });
      setSelectedMeetingId("");
      setSelectedRunId("");
      await loadSnapshot({ meetingId: "", runId: "" });
      setActionNotice(isZh ? `已切换目录：${next}` : `Switched project to ${next}`);
    } catch (err) {
      setActionError(formatApiError(err, t));
    } finally {
      setSwitchingCwd(false);
    }
  };

  const handleSubmit = async () => {
    if (submitting || switchingCwd || !snapshot?.project) return;
    const text = prompt.trim();
    const attachments = parseAttachmentPathsInput(attachmentsRaw);
    if (!text && !attachments?.length) {
      setActionError(isZh ? "请输入指令内容或填写本地附件路径。" : "Enter a prompt or attachment path.");
      return;
    }
    setActionError(null);
    setActionNotice(null);
    setSubmitting(true);
    try {
      if (mode === "ask") {
        const specs = PRIMARY_TOOLS.filter((tool) => enabledTools[tool] && installedMap.get(tool)).map((tool) =>
          formatWorkerSpec(tool, toolModels[tool] ?? ""),
        );
        if (specs.length === 0) {
          throw new Error(isZh ? "请至少选择一个模型。" : "Select at least one model.");
        }
        const started = await api.createMeeting({
          question: text,
          participants: specs,
          noSummary: conductorMode,
          attachments,
        });
        setSelectedMeetingId(started.meetingId);
        setPrompt("");
        setAttachmentsRaw("");
        await refreshLists();
        await loadSnapshot({ meetingId: started.meetingId });
        setActionNotice(
          isZh
            ? `已并行发问（${started.meetingId}），顶部状态灯变为 DONE 时即可读取全部回答。`
            : `Dispatched to models (${started.meetingId}). Wait for STATUS: DONE.`,
        );
      } else if (mode === "followup") {
        const targetMeeting = selectedMeetingId || snapshot?.latestMeeting?.meetingId;
        if (!targetMeeting) {
          throw new Error(isZh ? "当前没有可追问的会审，请先切换到「多模型并行提问」。" : "No meeting to follow up.");
        }
        await api.askFollowUp(targetMeeting, {
          question: text,
          ...(followUpTarget !== "__all__" ? { to: followUpTarget } : {}),
          noSummary: conductorMode,
          attachments,
        });
        setPrompt("");
        setAttachmentsRaw("");
        await refreshLists();
        await loadSnapshot({ meetingId: targetMeeting });
        setActionNotice(isZh ? `已发送追问至会审 ${targetMeeting}。` : `Follow-up sent to ${targetMeeting}.`);
      } else {
        if (!snapshot?.project?.isGitRepo) {
          throw new Error(isZh ? "当前目录不是 Git 仓库，代码接力需要在 Git 仓库中运行。" : "Relay requires a Git repository.");
        }
        const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(2, 14);
        const roundsNum = Number(maxRounds);
        const started = await api.startRun({
          sheetDraft: {
            name: `agent-relay-${stamp}`,
            goal: text,
            designer: formatWorkerSpec(designerTool, designerModel),
            builder: formatWorkerSpec(builderTool, builderModel),
            reviewer: formatWorkerSpec(reviewerTool, reviewerModel),
            includeDesign,
            approveDesign,
            humanReview,
            maxRounds: Number.isFinite(roundsNum) && roundsNum > 0 ? roundsNum : 2,
          },
          attachments,
        });
        if ("runId" in started) {
          setSelectedRunId(started.runId);
          setPrompt("");
          setAttachmentsRaw("");
          await refreshLists();
          await loadSnapshot({ runId: started.runId });
          setActionNotice(isZh ? `已启动代码接力（${started.runId}）。` : `Started relay (${started.runId}).`);
        }
      }
    } catch (err) {
      setActionError(formatApiError(err, t));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyAllAnswers = async () => {
    const round = snapshot?.latestMeeting?.latestRound;
    if (!round) return;
    const parts: string[] = [
      `# Meeting ${snapshot?.latestMeeting?.meetingId} · Round ${round.n}`,
      `## Question\n${round.question}`,
    ];
    for (const ans of round.answers) {
      parts.push(`## ${ans.id} (${ans.status})\n${ans.text ?? ans.error ?? "(empty)"}`);
    }
    if (round.summary) {
      parts.push(`## Summary\n${round.summary}`);
    }
    try {
      await navigator.clipboard.writeText(parts.join("\n\n"));
      setCopiedAll(true);
      window.setTimeout(() => setCopiedAll(false), 1600);
    } catch {}
  };

  const handleDirectDecision = async (adoptId: string) => {
    const meetingId = snapshot?.latestMeeting?.meetingId;
    const roundNo = snapshot?.latestMeeting?.latestRound?.n;
    if (!meetingId) return;
    setActionError(null);
    try {
      const res = await api.commitDecision(meetingId, {
        adopt: adoptId,
        round: roundNo,
      });
      await refreshLists();
      await loadSnapshot({ meetingId });
      setActionNotice(
        isZh
          ? `已将 ${adoptId} 的观点写入 DECISIONS.md（${res.id ?? "已保存"}）。`
          : `Committed ${adoptId} to DECISIONS.md (${res.id ?? "saved"}).`,
      );
    } catch (err) {
      setActionError(formatApiError(err, t));
    }
  };

  const handleHandoffToOtherModel = (sourceId: string, text: string | null) => {
    if (!text) return;
    const snippet = text.length > 4000 ? `${text.slice(0, 4000)}\n...(truncated)` : text;
    setMode("followup");
    setPrompt(
      isZh
        ? `以下是 ${sourceId} 的观点，请针对它的方案指出遗漏、风险并给出你的补充或修正：\n\n${snippet}`
        : `Here is ${sourceId}'s response. Critique gaps or risks and propose improvements:\n\n${snippet}`,
    );
    setActionNotice(isZh ? `已将 ${sourceId} 的回答载入追问框，选择目标模型即可发问。` : `Loaded ${sourceId}'s answer into follow-up composer.`);
  };

  const handlePromoteToRelay = (sourceId: string, text: string | null) => {
    if (!text) return;
    setMode("relay");
    setPrompt(
      isZh
        ? `按以下已确认方案实现改动（来源：${sourceId}）：\n\n${text}`
        : `Implement the following agreed plan (from ${sourceId}):\n\n${text}`,
    );
    setActionNotice(isZh ? `已将 ${sourceId} 的方案转入代码接力目标框。` : `Loaded ${sourceId}'s plan into Relay goal.`);
  };

  const handleRelayAction = async (kind: "approve" | "revise" | "resume" | "merge") => {
    const runId = snapshot?.latestRun?.runId;
    if (!runId) return;
    if (kind === "revise" && !reviseNote.trim()) {
      setActionError(isZh ? "退回重做前请填写修改意见。" : "Enter revision feedback first.");
      return;
    }
    setActionError(null);
    setActionNotice(null);
    setRelayBusy(true);
    try {
      if (kind === "approve") {
        await api.approveRun(runId, { actor: "agent" });
        setActionNotice(isZh ? `已批准接力 ${runId}，继续执行下一步。` : `Approved ${runId}.`);
      } else if (kind === "revise") {
        await api.reviseRun(runId, reviseNote.trim(), { actor: "agent" });
        setReviseNote("");
        setActionNotice(isZh ? `已提交修改意见并退回重做 ${runId}。` : `Requested revision on ${runId}.`);
      } else if (kind === "resume") {
        await api.resumeRun(runId);
        setActionNotice(isZh ? `已恢复运行接力 ${runId}。` : `Resumed ${runId}.`);
      } else {
        await api.mergeRun(runId, { actor: "agent" });
        setActionNotice(isZh ? `已将 ${runId} 合并回原分支。` : `Merged ${runId}.`);
      }
      await refreshLists();
      await loadSnapshot({ runId });
    } catch (err) {
      setActionError(formatApiError(err, t));
    } finally {
      setRelayBusy(false);
    }
  };

  const latestRound = snapshot?.latestMeeting?.latestRound ?? null;
  const latestRun = snapshot?.latestRun ?? null;
  const canAgentApprove = snapshot?.preferences?.agentAutoApproveDesign !== false;
  const canAgentMerge = Boolean(snapshot?.preferences?.agentAllowMerge);
  const agentOriginUrl = typeof window !== "undefined" ? `${window.location.origin}/agent` : "http://127.0.0.1:4173/agent";

  return (
    <div
      data-testid="agent-console"
      data-crew-status={statusValue}
      className="min-h-dvh bg-background text-foreground"
    >
      <div className="mx-auto max-w-5xl space-y-5 px-4 py-5 sm:px-6">
        {/* Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3.5">
          <div className="flex items-center gap-2.5">
            <BotIcon className="size-5 text-foreground" />
            <h1 className="text-base font-semibold tracking-tight">
              {isZh ? "crew · AI 通用统筹台" : "crew · Universal AI Orchestration Console"}
            </h1>
            <span className="rounded-md border border-border bg-secondary/60 px-2 py-0.5 font-mono text-xs text-muted-foreground">
              /agent
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="agent-copy-url"
              onClick={() => {
                void navigator.clipboard.writeText(agentOriginUrl).catch(() => {});
                setCopiedUrl(true);
                window.setTimeout(() => setCopiedUrl(false), 1500);
              }}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground hover:bg-accent"
            >
              {copiedUrl ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
              <span>{copiedUrl ? (isZh ? "已复制地址" : "Copied") : agentOriginUrl}</span>
            </button>
            <button
              type="button"
              data-testid="agent-open-settings"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground hover:bg-accent"
            >
              <SettingsIcon className="size-3.5" />
              <span>{t("sidebar.settingsLabel")}</span>
            </button>
            <button
              type="button"
              data-testid="agent-switch-full"
              onClick={() => setViewMode("full")}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground hover:bg-accent"
            >
              <ArrowLeftIcon className="size-3.5" />
              <span>{isZh ? "返回完整工作台 (/)" : "Full Workbench (/)"}</span>
            </button>
          </div>
        </header>

        {/* Self-Describing Agent Guide */}
        <section data-testid="agent-guide" className="rounded-xl border border-border bg-card px-4 py-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              {isZh
                ? "给浏览器 Agent 的快速操作说明（也提供纯文本入口 /llms.txt 与页面脚本接口 window.crew）"
                : "Quick Guide for Browser Agents (plain text at /llms.txt and JS bridge at window.crew)"}
            </span>
            <button
              type="button"
              data-testid="agent-guide-toggle"
              onClick={() => setShowGuide((v) => !v)}
              className="cursor-pointer rounded px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {showGuide ? (isZh ? "收起" : "Hide") : (isZh ? "展开规则" : "Show Guide")}
            </button>
          </div>
          {showGuide ? (
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground leading-relaxed">
              <li>{isZh ? "直达固定地址 /agent 或 /agent?cwd=路径 即可工作，无需令牌登录。" : "Open /agent or /agent?cwd=PATH directly without token login."}</li>
              <li>{isZh ? "先看顶部状态灯 [data-crew-status]：running 时等待并点「刷新状态」，done 时读取下方汇总区，waiting_approval 时直接审批。" : "Check [data-crew-status]: wait while running, read results on done, check missing replies or summary on partial, and ask the user before approving a relay."}</li>
              <li>{isZh ? "外层主控 Agent 自行总结时，保持「外部总控模式」勾选以跳过重复总结并加速返回。" : "Keep Conductor Mode checked to skip redundant internal summaries."}</li>
              <li>{isZh ? "如需程序化调用，可直接执行 await window.crew.getState()、window.crew.ask(...) 或 window.crew.startRelay(...)。" : "Script-capable agents may call await window.crew.getState() or window.crew.ask(...)."}</li>
            </ol>
          ) : null}
        </section>

        {/* 1. Global Status Lamp */}
        <section
          data-testid="agent-status-lamp"
          data-crew-status={statusValue}
          className={cn(
            "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border border-l-4 px-4 py-3",
            statusStyle,
          )}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <span
              data-testid="agent-status-badge"
              className="rounded-full border border-border bg-secondary px-2.5 py-0.5 font-mono text-xs font-semibold uppercase tracking-wide text-foreground"
            >
              STATUS: {statusValue}
            </span>
            <span data-testid="agent-status-detail" className="text-sm font-medium text-foreground">
              {snapshot?.statusDetail ?? (isZh ? "正在同步状态…" : "Syncing state…")}
            </span>
            <span className="text-xs text-muted-foreground">
              · {sseConnected ? (isZh ? "实时推送在线" : "SSE Live") : (isZh ? "重连中" : "Reconnecting")}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {activeRunningJob ? (
              <button
                type="button"
                data-testid="agent-cancel-job"
                onClick={() => void cancelJob(activeRunningJob.jobId).then(() => loadSnapshot())}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-3 text-xs font-medium text-destructive-foreground hover:bg-destructive/20"
              >
                <SquareIcon className="size-3.5" />
                <span>{isZh ? "停止当前任务" : "Stop Job"}</span>
              </button>
            ) : null}
            <button
              type="button"
              data-testid="agent-refresh"
              disabled={loadingSnap}
              onClick={() => void loadSnapshot()}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-50"
            >
              <RefreshCwIcon className={cn("size-3.5", loadingSnap && "animate-spin")} />
              <span>{isZh ? "刷新状态" : "Refresh"}</span>
            </button>
          </div>
        </section>

        {actionError ? (
          <div
            role="alert"
            data-testid="agent-error-banner"
            className="rounded-xl border border-destructive/45 bg-destructive/10 px-4 py-2.5 text-sm text-destructive-foreground"
          >
            {actionError}
          </div>
        ) : null}
        {actionNotice ? (
          <div
            role="status"
            data-testid="agent-notice-banner"
            className="rounded-xl border border-emerald-600/35 bg-emerald-500/10 px-4 py-2.5 text-sm text-foreground"
          >
            {actionNotice}
          </div>
        ) : null}

        {/* 2. Project Directory Bar (Flat, NO OS Folder Picker) */}
        <section data-testid="agent-project-bar" className="space-y-2.5 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="agent-cwd-input" className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
              <FolderOpenIcon className="size-3.5" />
              <span>{isZh ? "工作目录（直接填路径切换，不唤起系统弹窗）" : "Workspace Folder (direct path, no OS dialog)"}</span>
            </label>
            {snapshot?.project ? (
              <span data-testid="agent-project-badge" className="rounded-md border border-border bg-background px-2 py-0.5 font-mono text-xs text-muted-foreground">
                {snapshot.project.isGitRepo
                  ? `Git · ${snapshot.project.branch ?? "HEAD"}${snapshot.project.isDirty ? " (dirty)" : ""}`
                  : isZh
                    ? "普通目录 · 支持只读会审"
                    : "Non-Git · Read-only meetings"}
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-2">
            <input
              id="agent-cwd-input"
              data-testid="agent-cwd-input"
              type="text"
              value={cwdInput}
              onChange={(e) => setCwdInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleSwitchCwd();
                }
              }}
              placeholder={isZh ? "粘贴文件夹完整路径，例如 D:\\my-project" : "Paste full folder path"}
              className="h-9 min-w-[260px] flex-1 rounded-lg border border-border bg-background px-3 font-mono text-xs text-foreground outline-none focus:border-ring"
            />
            <button
              type="button"
              data-testid="agent-cwd-submit"
              disabled={switchingCwd || !cwdInput.trim()}
              onClick={() => void handleSwitchCwd()}
              className="h-9 cursor-pointer rounded-lg border border-border bg-secondary px-4 text-xs font-semibold text-foreground hover:bg-accent disabled:opacity-50"
            >
              {switchingCwd ? (isZh ? "切换中…" : "Switching…") : (isZh ? "切换目录" : "Open Folder")}
            </button>
          </div>

          {snapshot?.recentProjects?.length ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11.5px] text-muted-foreground">{isZh ? "最近项目：" : "Recent:"}</span>
              {snapshot.recentProjects.slice(0, 6).map((p) => (
                <button
                  key={p.cwd}
                  type="button"
                  data-testid="agent-recent-project"
                  data-project-path={p.cwd}
                  onClick={() => void handleSwitchCwd(p.cwd)}
                  className={cn(
                    "cursor-pointer rounded-md border px-2 py-0.5 text-xs transition-colors",
                    snapshot.project?.cwd?.toLowerCase() === p.cwd.toLowerCase()
                      ? "border-foreground/35 bg-secondary font-medium text-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  {p.name}
                </button>
              ))}
            </div>
          ) : null}
        </section>

        {/* 3. Unified Dispatch Composer */}
        <section data-testid="agent-composer" className="space-y-3.5 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="radiogroup" aria-label={isZh ? "调度模式" : "Dispatch Mode"} className="flex flex-wrap gap-1.5">
              <button
                type="button"
                role="radio"
                aria-checked={mode === "ask"}
                data-testid="agent-mode-ask"
                onClick={() => setMode("ask")}
                className={cn(
                  "h-8 cursor-pointer rounded-lg border px-3 text-xs font-semibold transition-colors",
                  mode === "ask"
                    ? "border-foreground/40 bg-foreground text-background"
                    : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                {isZh ? "1. 多模型并行提问 (Ask)" : "1. Parallel Ask"}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === "followup"}
                data-testid="agent-mode-followup"
                onClick={() => setMode("followup")}
                className={cn(
                  "h-8 cursor-pointer rounded-lg border px-3 text-xs font-semibold transition-colors",
                  mode === "followup"
                    ? "border-foreground/40 bg-foreground text-background"
                    : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                {isZh ? "2. 定向追问当前会审 (Follow-up)" : "2. Follow-up"}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === "relay"}
                data-testid="agent-mode-relay"
                onClick={() => setMode("relay")}
                className={cn(
                  "h-8 cursor-pointer rounded-lg border px-3 text-xs font-semibold transition-colors",
                  mode === "relay"
                    ? "border-foreground/40 bg-foreground text-background"
                    : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                {isZh ? "3. 代码接力任务 (Relay)" : "3. Code Relay"}
              </button>
            </div>

            {mode !== "relay" ? (
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  data-testid="agent-conductor-mode"
                  checked={conductorMode}
                  onChange={(e) => setConductorMode(e.target.checked)}
                  className="size-3.5 accent-emerald-600"
                />
                <span>
                  {isZh
                    ? "外部总控模式（关闭内部总结，更快收齐原文）"
                    : "Conductor Mode (skip internal summary)"}
                </span>
              </label>
            ) : null}
          </div>

          {mode === "ask" && snapshot && !snapshot.tools.some((tool) => tool.installed) ? (
            <p className="text-xs text-muted-foreground">
              No local agent detected.{" "}
              <button
                className="cursor-pointer font-medium text-foreground underline underline-offset-2"
                onClick={() => {
                  setViewMode("full");
                  useCrewStore.getState().setOnboardingOpen(true);
                }}
              >Set up agents</button>
            </p>
          ) : null}
          {mode === "ask" ? (
            <div data-testid="agent-roster" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {PRIMARY_TOOLS.map((tool) => {
                const installed = installedMap.get(tool);
                const checked = Boolean(enabledTools[tool] && installed);
                const catalog = MODEL_CATALOG[tool] ?? [];
                return (
                  <div
                    key={tool}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-lg border px-3 py-2",
                      checked ? "border-emerald-600/45 bg-emerald-500/5" : "border-border bg-background",
                    )}
                  >
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                      <input
                        type="checkbox"
                        data-testid={`agent-model-${tool}`}
                        disabled={!installed}
                        checked={checked}
                        onChange={(e) =>
                          setEnabledTools((prev) => ({ ...prev, [tool]: e.target.checked }))
                        }
                        className="size-4 accent-emerald-600"
                      />
                      <span>{TOOL_LABELS[tool]}</span>
                      {installed === false ? (
                        <span className="text-[11px] text-muted-foreground">({isZh ? "未安装" : "missing"})</span>
                      ) : null}
                    </label>
                    <select
                      aria-label={`${TOOL_LABELS[tool]} model`}
                      data-testid={`agent-model-select-${tool}`}
                      disabled={!installed}
                      value={toolModels[tool] ?? ""}
                      onChange={(e) =>
                        setToolModels((prev) => ({ ...prev, [tool]: e.target.value }))
                      }
                      className="h-7 max-w-[190px] rounded-md border border-border bg-card px-2 text-xs text-foreground"
                    >
                      <option value="">{isZh ? "本机 CLI 默认" : "CLI default"}</option>
                      {catalog.map((opt) => (
                        <option key={opt.slug} value={opt.slug}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          ) : null}

          {mode === "followup" ? (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>{isZh ? "目标会审" : "Meeting"}</span>
                <select
                  data-testid="agent-followup-meeting"
                  value={selectedMeetingId || snapshot?.latestMeeting?.meetingId || ""}
                  onChange={(e) => setSelectedMeetingId(e.target.value)}
                  className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                >
                  {(snapshot?.meetings ?? []).map((m) => (
                    <option key={m.meetingId} value={m.meetingId}>
                      {m.title} ({m.roundCount}R)
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>{isZh ? "指定回答模型" : "Target Model"}</span>
                <select
                  data-testid="agent-followup-target"
                  value={followUpTarget}
                  onChange={(e) => setFollowUpTarget(e.target.value)}
                  className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                >
                  <option value="__all__">{isZh ? "全部参会模型" : "All participants"}</option>
                  {(snapshot?.latestMeeting?.participants ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}

          {mode === "relay" ? (
            <div className="space-y-2.5 rounded-lg border border-border bg-background p-3 text-xs">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {[
                  {
                    key: "designer",
                    label: isZh ? "设计者" : "Designer",
                    tool: designerTool,
                    setTool: setDesignerTool,
                    model: designerModel,
                    setModel: setDesignerModel,
                  },
                  {
                    key: "builder",
                    label: isZh ? "实现者" : "Builder",
                    tool: builderTool,
                    setTool: setBuilderTool,
                    model: builderModel,
                    setModel: setBuilderModel,
                  },
                  {
                    key: "reviewer",
                    label: isZh ? "审阅者" : "Reviewer",
                    tool: reviewerTool,
                    setTool: setReviewerTool,
                    model: reviewerModel,
                    setModel: setReviewerModel,
                  },
                ].map((role) => (
                  <div key={role.key} className="space-y-1">
                    <div className="font-medium text-muted-foreground">{role.label}</div>
                    <div className="flex gap-1">
                      <select
                        data-testid={`agent-relay-${role.key}-tool`}
                        value={role.tool}
                        onChange={(e) => {
                          const nextTool = e.target.value as ToolName;
                          role.setTool(nextTool);
                          role.setModel(MODEL_CATALOG[nextTool]?.[0]?.slug ?? "");
                        }}
                        className="h-8 rounded-md border border-border bg-card px-2 text-xs text-foreground"
                      >
                        {PRIMARY_TOOLS.map((tName) => (
                          <option key={tName} value={tName}>
                            {TOOL_LABELS[tName]}
                          </option>
                        ))}
                      </select>
                      <select
                        data-testid={`agent-relay-${role.key}-model`}
                        value={role.model}
                        onChange={(e) => role.setModel(e.target.value)}
                        className="h-8 min-w-0 flex-1 rounded-md border border-border bg-card px-2 text-xs text-foreground"
                      >
                        <option value="">{isZh ? "CLI 默认" : "Default"}</option>
                        {(MODEL_CATALOG[role.tool] ?? []).map((opt) => (
                          <option key={opt.slug} value={opt.slug}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input type="checkbox" checked={includeDesign} onChange={(e) => setIncludeDesign(e.target.checked)} />
                  <span>{isZh ? "包含设计阶段" : "Include design"}</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input type="checkbox" checked={approveDesign} onChange={(e) => setApproveDesign(e.target.checked)} />
                  <span>{isZh ? "设计后暂停审批" : "Approve design gate"}</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input type="checkbox" checked={humanReview} onChange={(e) => setHumanReview(e.target.checked)} />
                  <span>{isZh ? "每轮审阅确认" : "Human review gate"}</span>
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <span>{isZh ? "最大轮数" : "Max rounds"}</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={maxRounds}
                    onChange={(e) => setMaxRounds(e.target.value)}
                    className="h-7 w-14 rounded border border-border bg-card px-2 text-xs"
                  />
                </label>
              </div>
            </div>
          ) : null}

          <textarea
            data-testid="agent-prompt-input"
            aria-label={isZh ? "指令或问题描述" : "Prompt or Relay Goal"}
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={
              mode === "relay"
                ? isZh
                  ? "填写清晰的代码接力目标与验收条件…"
                  : "Describe the coding goal and acceptance checks…"
                : isZh
                  ? "输入要发给多个模型的问题或追问内容…"
                  : "Enter the question to dispatch across models…"
            }
            className="w-full rounded-lg border border-border bg-background p-3 text-sm leading-relaxed text-foreground outline-none focus:border-ring"
          />

          <div className="flex flex-wrap items-center gap-2">
            <input
              data-testid="agent-attachments-input"
              type="text"
              value={attachmentsRaw}
              onChange={(e) => setAttachmentsRaw(e.target.value)}
              placeholder={
                isZh
                  ? "可选附件：直接填本地文件绝对路径（多个用英文逗号隔开）"
                  : "Optional attachments: comma-separated local file paths"
              }
              className="h-9 min-w-[240px] flex-1 rounded-lg border border-border bg-background px-3 font-mono text-xs text-foreground outline-none focus:border-ring"
            />
            <button
              type="button"
              data-testid="agent-submit-btn"
              disabled={submitting || switchingCwd || !snapshot?.project ||
                (mode === "relay" && !snapshot.project.isGitRepo) ||
                (mode === "ask" && !PRIMARY_TOOLS.some((tool) => enabledTools[tool] && installedMap.get(tool)))}
              onClick={() => void handleSubmit()}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-700 px-5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <PlayIcon className="size-3.5" />
              <span>
                {submitting
                  ? isZh
                    ? "提交中…"
                    : "Submitting…"
                  : mode === "ask"
                    ? isZh
                      ? "并行发送给已选模型"
                      : "Dispatch to Models"
                    : mode === "followup"
                      ? isZh
                        ? "发送追问"
                        : "Send Follow-up"
                      : isZh
                        ? "启动代码接力"
                        : "Start Relay"}
              </span>
            </button>
          </div>
        </section>

        {/* 4. Consolidated Flat Meeting Results */}
        <section data-testid="agent-results" className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                {isZh ? "最新会审结果（一屏平铺展开）" : "Latest Meeting Answers (Flat View)"}
              </h2>
              {(snapshot?.meetings?.length ?? 0) > 1 ? (
                <select
                  aria-label={isZh ? "选择历史会审" : "Select meeting"}
                  data-testid="agent-select-meeting"
                  value={selectedMeetingId || snapshot?.latestMeeting?.meetingId || ""}
                  onChange={(e) => setSelectedMeetingId(e.target.value)}
                  className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                >
                  {(snapshot?.meetings ?? []).map((m) => (
                    <option key={m.meetingId} value={m.meetingId}>
                      {m.title} · {m.status}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {latestRound ? (
                <button
                  type="button"
                  data-testid="agent-copy-all"
                  onClick={() => void handleCopyAllAnswers()}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-accent"
                >
                  {copiedAll ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
                  <span>{copiedAll ? (isZh ? "已复制全部" : "Copied All") : (isZh ? "复制全部回答" : "Copy All")}</span>
                </button>
              ) : null}
              <button
                type="button"
                data-testid="agent-toggle-json"
                onClick={() => setShowJson((v) => !v)}
                className="inline-flex h-7 cursor-pointer items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-accent"
              >
                {showJson ? (isZh ? "收起 JSON 快照" : "Hide JSON") : (isZh ? "展开 JSON 快照" : "Show JSON Snapshot")}
              </button>
            </div>
          </div>

          {showJson && snapshot ? (
            <pre
              id="crew-agent-snapshot"
              data-testid="agent-json-snapshot"
              className="max-h-96 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap break-words"
            >
              {JSON.stringify(snapshot, null, 2)}
            </pre>
          ) : null}

          {!latestRound ? (
            <p className="py-4 text-xs text-muted-foreground">
              {isZh ? "当前项目尚无会审记录，可在上方输入问题发起首次并行提问。" : "No meetings yet. Submit a question above."}
            </p>
          ) : (
            <div className="space-y-3">
              <div className="rounded-lg border border-border/70 bg-background px-3.5 py-2.5 text-xs">
                <span className="font-semibold text-muted-foreground">
                  {isZh ? `第 ${latestRound.n} 轮问题：` : `Round ${latestRound.n} Question: `}
                </span>
                <span className="whitespace-pre-wrap text-foreground">{latestRound.question}</span>
              </div>

              {latestRound.answers.map((ans) => (
                <article
                  key={ans.id}
                  data-testid={`agent-answer-${ans.id}`}
                  data-answer-status={ans.status}
                  className="space-y-2 rounded-lg border border-border bg-background p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-foreground">{ans.id}</span>
                      <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                        {ans.status}
                        {ans.durationMs !== null ? ` · ${Math.round(ans.durationMs / 1000)}s` : ""}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-crew-action="followup-model"
                        data-model-id={ans.id}
                        onClick={() => {
                          setMode("followup");
                          setFollowUpTarget(ans.id);
                          setActionNotice(isZh ? `已切换为定向追问 ${ans.id}。` : `Targeting ${ans.id} for follow-up.`);
                        }}
                        className="cursor-pointer rounded border border-border bg-card px-2 py-0.5 text-[11.5px] text-foreground hover:bg-accent"
                      >
                        {isZh ? "定向追问" : "Follow-up"}
                      </button>
                      <button
                        type="button"
                        data-crew-action="handoff-model"
                        data-model-id={ans.id}
                        disabled={!ans.text}
                        onClick={() => handleHandoffToOtherModel(ans.id, ans.text)}
                        className="cursor-pointer rounded border border-border bg-card px-2 py-0.5 text-[11.5px] text-foreground hover:bg-accent disabled:opacity-45"
                      >
                        {isZh ? "转交给其他模型" : "Handoff"}
                      </button>
                      <button
                        type="button"
                        data-crew-action="commit-decision"
                        data-model-id={ans.id}
                        disabled={ans.status !== "ok"}
                        onClick={() => void handleDirectDecision(ans.id)}
                        className="cursor-pointer rounded border border-border bg-card px-2 py-0.5 text-[11.5px] text-foreground hover:bg-accent disabled:opacity-45"
                      >
                        {isZh ? "写入决议本" : "Write Decision"}
                      </button>
                      <button
                        type="button"
                        data-crew-action="promote-relay"
                        data-model-id={ans.id}
                        disabled={!ans.text || !snapshot?.project?.isGitRepo}
                        onClick={() => handlePromoteToRelay(ans.id, ans.text)}
                        className="cursor-pointer rounded border border-border bg-card px-2 py-0.5 text-[11.5px] text-foreground hover:bg-accent disabled:opacity-45"
                      >
                        {isZh ? "转成代码接力" : "To Relay"}
                      </button>
                    </div>
                  </div>
                  <div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                    {ans.text ?? ans.error ?? (ans.status === "pending" ? (isZh ? "生成中…" : "Thinking…") : (isZh ? "无输出" : "No output"))}
                  </div>
                </article>
              ))}

              {latestRound.summary ? (
                <article data-testid="agent-round-summary" className="space-y-1.5 rounded-lg border border-border bg-secondary/35 p-3.5">
                  <div className="text-xs font-semibold text-foreground">{isZh ? "本轮内部总结" : "Round Summary"}</div>
                  <div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                    {latestRound.summary}
                  </div>
                </article>
              ) : null}
            </div>
          )}
        </section>

        {/* 5. Inline Relay Control Panel (Zero Modals) */}
        {latestRun ? (
          <section data-testid="agent-relay-panel" className="space-y-3 rounded-xl border border-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-foreground">
                  {isZh ? "代码接力统筹与内联审批" : "Code Relay & Inline Approval"}
                </h2>
                <span className="rounded bg-secondary px-2 py-0.5 font-mono text-xs text-foreground">
                  {latestRun.status}
                  {latestRun.approvalStage ? ` · ${latestRun.approvalStage}` : ""}
                </span>
                {latestRun.branch ? (
                  <span className="rounded border border-border bg-background px-2 py-0.5 font-mono text-xs text-muted-foreground">
                    {latestRun.branch}
                  </span>
                ) : null}
              </div>

              {(snapshot?.runs?.length ?? 0) > 1 ? (
                <select
                  aria-label={isZh ? "选择接力记录" : "Select relay"}
                  data-testid="agent-select-run"
                  value={selectedRunId || latestRun.runId}
                  onChange={(e) => setSelectedRunId(e.target.value)}
                  className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                >
                  {(snapshot?.runs ?? []).map((r) => (
                    <option key={r.runId} value={r.runId}>
                      {r.title} · {r.status}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>

            <div className="text-xs text-muted-foreground">
              <strong className="text-foreground">{isZh ? "目标：" : "Goal: "}</strong>
              <span className="whitespace-pre-wrap">{latestRun.goal}</span>
            </div>

            {latestRun.designPreview ? (
              <details open={latestRun.status === "waiting_approval" && latestRun.approvalStage === "design"} className="rounded-lg border border-border bg-background p-3">
                <summary className="cursor-pointer text-xs font-semibold text-foreground">
                  {isZh ? "内联设计稿预览 (design.md)" : "Inline Design Preview (design.md)"}
                </summary>
                <pre data-testid="agent-relay-design" className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-foreground">
                  {latestRun.designPreview}
                </pre>
              </details>
            ) : null}

            {latestRun.reviewPreview ? (
              <details open={latestRun.status === "waiting_approval" && latestRun.approvalStage === "review"} className="rounded-lg border border-border bg-background p-3">
                <summary className="cursor-pointer text-xs font-semibold text-foreground">
                  {isZh ? "内联审阅结论预览 (review.md)" : "Inline Review Preview (review.md)"}
                </summary>
                <pre data-testid="agent-relay-review" className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-foreground">
                  {latestRun.reviewPreview}
                </pre>
              </details>
            ) : null}

            {latestRun.diffPreview ? (
              <details className="rounded-lg border border-border bg-background p-3">
                <summary className="cursor-pointer text-xs font-semibold text-foreground">
                  {isZh ? "代码改动预览 (diff)" : "Diff Preview"}
                </summary>
                <pre data-testid="agent-relay-diff" className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap font-mono text-[11.5px] leading-relaxed text-foreground">
                  {latestRun.diffPreview}
                </pre>
              </details>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {latestRun.status === "waiting_approval" ? (
                <>
                  <button
                    type="button"
                    data-testid="agent-relay-approve"
                    disabled={relayBusy || !canAgentApprove}
                    onClick={() => void handleRelayAction("approve")}
                    className="h-8 cursor-pointer rounded-lg bg-emerald-700 px-3.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-45"
                  >
                    {isZh ? "批准并继续" : "Approve & Continue"}
                  </button>
                  <input
                    data-testid="agent-relay-revise-input"
                    type="text"
                    value={reviseNote}
                    onChange={(e) => setReviseNote(e.target.value)}
                    placeholder={isZh ? "若需退回修改，直接填写修改意见…" : "Enter revision feedback…"}
                    className="h-8 min-w-[220px] flex-1 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
                  />
                  <button
                    type="button"
                    data-testid="agent-relay-revise"
                    disabled={relayBusy || !canAgentApprove || !reviseNote.trim()}
                    onClick={() => void handleRelayAction("revise")}
                    className="h-8 cursor-pointer rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-45"
                  >
                    {isZh ? "退回重做" : "Revise"}
                  </button>
                </>
              ) : null}

              {latestRun.status === "stopped" ? (
                <button
                  type="button"
                  data-testid="agent-relay-resume"
                  disabled={relayBusy}
                  onClick={() => void handleRelayAction("resume")}
                  className="h-8 cursor-pointer rounded-lg border border-border bg-secondary px-3.5 text-xs font-semibold text-foreground hover:bg-accent disabled:opacity-45"
                >
                  {isZh ? "继续运行" : "Resume Run"}
                </button>
              ) : null}

              {latestRun.status === "approved" && !latestRun.mergedAt ? (
                <button
                  type="button"
                  data-testid="agent-relay-merge"
                  disabled={relayBusy || !canAgentMerge}
                  title={
                    canAgentMerge
                      ? undefined
                      : isZh
                        ? "默认需要人工确认合并回主分支，可在「设置」中调整权限"
                        : "Merging to main requires human confirmation by default (toggle in Settings)"
                  }
                  onClick={() => void handleRelayAction("merge")}
                  className="h-8 cursor-pointer rounded-lg border border-border bg-background px-3.5 text-xs font-semibold text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {canAgentMerge
                    ? isZh
                      ? "合并回主分支"
                      : "Merge to Main"
                    : isZh
                      ? "合并回主分支（需人工确认）"
                      : "Merge to Main (Human-gated)"}
                </button>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

export default AgentConsole;
