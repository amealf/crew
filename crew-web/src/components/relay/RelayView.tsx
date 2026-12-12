import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ArrowRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  Columns2Icon,
  CopyIcon,
  FileDiffIcon,
  FileTextIcon,
  FolderGit2Icon,
  FolderOpenIcon,
  GitBranchIcon,
  GitCompareArrowsIcon,
  HashIcon,
  HistoryIcon,
  ImageIcon,
  ListChecksIcon,
  Maximize2Icon,
  MessagesSquareIcon,
  PanelRightIcon,
  RotateCcwIcon,
  SparklesIcon,
  TerminalIcon,
  XCircleIcon,
  ZoomInIcon,
  ZoomOutIcon,
  MoreHorizontalIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "~/components/ui/collapsible";
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "~/components/ui/context-menu";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Label } from "~/components/ui/label";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { CopyCommandBar } from "~/components/common/CopyCommandBar";
import { MarkdownView } from "~/components/common/MarkdownView";
import { ProviderIcon } from "~/components/common/ProviderIcon";
import { WorkerModelPicker } from "~/components/common/WorkerModelPicker";
import {
  DetailsRow,
  DetailsSection,
  FloatingDetailsCard,
} from "~/components/layout/FloatingDetailsCard";
import { WorkspaceTopbar } from "~/components/layout/WorkspaceTopbar";
import { useI18n } from "~/i18n";
import { extractHumanReviewNote, formatApiError, formatRelayProgress } from "~/i18n/formatters";
import { formatAttachmentSize } from "~/lib/attachments";
import {
  ALL_TOOLS,
  formatWorkerSpec,
  getModelDisplayLabel,
  isValidAgyModel,
  resolveDetectedCliDefault,
} from "~/lib/models";
import { cn, extractSelectedTextInContainer, formatCrewLogPath } from "~/lib/utils";
import { api } from "~/runtime/api";
import { useCrewStore } from "~/runtime/store";
import type {
  CliDefaultModelsMap,
  RunDetail,
  RunRoundSummary,
  RunState,
  ToolName,
} from "~/types/crew";
import { DiffViewer } from "./DiffViewer";
import { RelayActionBar } from "./RelayActionBar";

type RelayStageTab = "result" | "design" | "round" | "diff" | "report";
type RoundStepFilter = "all" | "build" | "checks" | "review";

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "0s";
  const sec = Math.floor(ms / 1000);
  if (sec >= 3600) return `${Math.floor(sec / 3600)}h${Math.floor((sec % 3600) / 60)}m`;
  if (sec >= 60) return `${Math.floor(sec / 60)}m${sec % 60}s`;
  return `${sec}s`;
}

function relayDisplayTitle(goal: string | undefined, taskFallback: string): string {
  const firstLine = (goal ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine || taskFallback;
}

function toToolName(raw: string | null | undefined, fallback: ToolName): ToolName {
  return raw && (ALL_TOOLS as readonly string[]).includes(raw) ? (raw as ToolName) : fallback;
}

function resolveRoleModelLabel(
  tool: ToolName,
  model: string | null | undefined,
  defaultModels?: CliDefaultModelsMap,
): string {
  if (model && model.trim()) {
    return getModelDisplayLabel(tool, model.trim(), tool);
  }
  const detected = resolveDetectedCliDefault(tool, defaultModels);
  if (detected?.label) return detected.label;
  return tool;
}

function verdictPillClass(verdict: string | null | undefined): string {
  if (verdict === "APPROVED") {
    return "border-success/35 bg-success/12 text-success-foreground";
  }
  if (verdict === "BLOCKED") {
    return "border-destructive/35 bg-destructive/12 text-destructive-foreground";
  }
  if (verdict === "REVISE") {
    return "border-warning/40 bg-warning/12 text-warning-foreground";
  }
  return "border-border bg-secondary/60 text-muted-foreground";
}

function recommendInitialTab(
  state: RunState,
  hasDesign: boolean,
  roundNumbers: number[],
): { tab: RelayStageTab; round: number } {
  const latestRound = roundNumbers.at(-1) ?? Math.max(1, state.round || 1);
  if (state.status === "approved") {
    return { tab: "result", round: latestRound };
  }
  if (state.status === "waiting_approval" && (state.approvalStage ?? "design") === "design") {
    return { tab: "design", round: latestRound };
  }
  if (state.status === "waiting_approval" && state.approvalStage === "review") {
    return { tab: "round", round: latestRound };
  }
  if (roundNumbers.length > 0) {
    return { tab: "round", round: latestRound };
  }
  if (hasDesign || state.nextStep === "design" || state.nextStep === "approve") {
    return { tab: "design", round: latestRound };
  }
  return { tab: "result", round: latestRound };
}

function RoundStagePanel({
  detail,
  roundNo,
  summary,
  initialFilter = "all",
  defaultModels,
  onOpenDiff,
  onOpenShot,
  onOpenReader,
}: {
  detail: RunDetail;
  roundNo: number;
  summary: RunRoundSummary | undefined;
  initialFilter?: RoundStepFilter;
  defaultModels?: CliDefaultModelsMap;
  onOpenDiff: (roundNo: number) => void;
  onOpenShot: (url: string, title: string) => void;
  onOpenReader: (title: string, content: string) => void;
}) {
  const { t } = useI18n();
  const [stepFilter, setStepFilter] = useState<RoundStepFilter>(initialFilter);
  const [loadedKey, setLoadedKey] = useState("");
  const [buildOutput, setBuildOutput] = useState<string | null>(null);
  const [reviewText, setReviewText] = useState<string | null>(null);
  const [humanText, setHumanText] = useState<string | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [expandedCmds, setExpandedCmds] = useState<Record<number, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    setStepFilter(initialFilter);
  }, [roundNo, initialFilter]);

  const runId = detail.state.runId;
  const artifacts = detail.roundArtifacts[roundNo];
  const check = detail.checksByRound[roundNo] ?? null;
  const buildSteps = detail.steps.filter((s) => s.round === roundNo && s.step === "build");
  const latestBuildStep = buildSteps.at(-1);
  const reviewSteps = detail.steps.filter((s) => s.round === roundNo && s.step === "review");
  const latestReviewStep = reviewSteps.at(-1);

  const fetchSignature = `${runId}:${roundNo}:${artifacts?.reviewPath ?? ""}:${artifacts?.humanReviewPath ?? ""}:${latestBuildStep?.outputPath ?? ""}`;

  useEffect(() => {
    if (loadedKey === fetchSignature) return;
    let active = true;
    setLoadingFiles(true);
    Promise.all([
      latestBuildStep?.outputPath
        ? api.getRunFile(runId, latestBuildStep.outputPath).then((r) => r.content).catch(() => null)
        : Promise.resolve(null),
      artifacts?.reviewPath
        ? api.getRunFile(runId, artifacts.reviewPath).then((r) => r.content).catch(() => null)
        : Promise.resolve(null),
      artifacts?.humanReviewPath
        ? api.getRunFile(runId, artifacts.humanReviewPath).then((r) => r.content).catch(() => null)
        : Promise.resolve(null),
    ]).then(([b, r, h]) => {
      if (!active) return;
      setBuildOutput(b);
      setReviewText(r);
      setHumanText(h);
      setLoadedKey(fetchSignature);
      setLoadingFiles(false);
    });
    return () => {
      active = false;
    };
  }, [
    fetchSignature,
    loadedKey,
    runId,
    latestBuildStep?.outputPath,
    artifacts?.reviewPath,
    artifacts?.humanReviewPath,
  ]);

  const handleCopy = (id: string, text: string) => {
    void navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
  };

  const builderTool: ToolName = toToolName(
    latestBuildStep?.tool,
    detail.taskSheet?.roles.builder.tool ?? "codex",
  );
  const builderModelLabel = resolveRoleModelLabel(
    builderTool,
    latestBuildStep?.model ?? detail.taskSheet?.roles.builder.model,
    defaultModels,
  );
  const reviewerTool: ToolName = toToolName(
    latestReviewStep?.tool,
    detail.taskSheet?.roles.reviewer.tool ?? "claude",
  );
  const reviewerModelLabel = resolveRoleModelLabel(
    reviewerTool,
    latestReviewStep?.model ?? detail.taskSheet?.roles.reviewer.model,
    defaultModels,
  );

  const hasBuildSection = Boolean(latestBuildStep || buildOutput);
  const hasChecksSection = Boolean(check);
  const hasReviewSection = Boolean(reviewText !== null || summary?.verdict || summary?.checkOverride || humanText);

  const showBuild = stepFilter === "all" || stepFilter === "build";
  const showChecks = stepFilter === "all" || stepFilter === "checks";
  const showReview = stepFilter === "all" || stepFilter === "review";

  return (
    <div className="space-y-4" data-relay-round-panel={roundNo}>
      {/* Interactive sub-filter bar + quick Diff button */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border/70 bg-[var(--surface-raised)] p-1">
          {(
            [
              ["all", t("relay.filterAll")],
              ["build", t("relay.filterBuild")],
              ["checks", t("relay.filterChecks")],
              ["review", t("relay.filterReview")],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStepFilter(key)}
              className={cn(
                "cursor-pointer rounded-lg px-2.5 py-1 text-xs font-medium transition-colors",
                stepFilter === key
                  ? "bg-secondary text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {summary?.commit ? (
            <span className="hidden font-mono sm:inline">
              {summary.commit.slice(0, 8)} · {t("relay.changedFiles", { count: summary.changedFiles ?? 0 })}
            </span>
          ) : null}
          {artifacts?.diffPath ? (
            <Button size="xs" variant="outline" onClick={() => onOpenDiff(roundNo)}>
              <FileDiffIcon />
              <span>{t("relay.viewDiff")}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {loadingFiles ? (
        <div className="flex items-center gap-2 rounded-2xl border border-border/70 bg-[var(--surface-raised)] px-4 py-5 text-xs text-muted-foreground">
          <Spinner size="xs" />
          <span>{t("relay.loadingRound")}</span>
        </div>
      ) : null}

      {/* Step 1: Builder Card */}
      {showBuild && hasBuildSection ? (
        <section className="overflow-hidden rounded-2xl border border-border/80 bg-[var(--surface-raised)]">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary font-semibold text-foreground">
                1
              </span>
              <span className="font-semibold text-foreground">{t("relay.stepBuildTitle")}</span>
              <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary/70 px-2 py-0.5 text-foreground/90">
                <ProviderIcon tool={builderTool} className="size-3.5" />
                <span className="max-w-44 truncate">{builderModelLabel}</span>
              </span>
              {latestBuildStep?.durationMs !== null && latestBuildStep?.durationMs !== undefined ? (
                <span className="tabular-nums text-muted-foreground">
                  {formatDuration(latestBuildStep.durationMs)}
                </span>
              ) : null}
              {latestBuildStep?.retry ? (
                <span className="text-warning-foreground">{t("relay.retryTag")}</span>
              ) : null}
            </div>

            <div className="flex items-center gap-1">
              {buildOutput ? (
                <>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={t("relay.copyDoc")}
                    title={t("relay.copyDoc")}
                    onClick={() => handleCopy("build", buildOutput)}
                  >
                    {copiedId === "build" ? (
                      <CheckIcon className="size-3.5 text-success-foreground" />
                    ) : (
                      <CopyIcon className="size-3.5" />
                    )}
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={t("relay.readFullscreen")}
                    title={t("relay.readFullscreen")}
                    onClick={() =>
                      onOpenReader(
                        `${t("relay.roundHeading", { n: roundNo })} · ${t("relay.stepBuildTitle")} (${builderModelLabel})`,
                        buildOutput,
                      )
                    }
                  >
                    <Maximize2Icon className="size-3.5" />
                  </Button>
                </>
              ) : null}
            </div>
          </header>

          {buildOutput ? (
            <div className="px-4 py-3.5 text-sm text-foreground">
              <MarkdownView content={buildOutput} />
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Step 2: Checks & Screenshots Card */}
      {showChecks && hasChecksSection && check ? (
        <section className="overflow-hidden rounded-2xl border border-border/80 bg-[var(--surface-raised)]">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
            <div className="flex items-center gap-2 text-xs">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary font-semibold text-foreground">
                2
              </span>
              <span className="font-semibold text-foreground">{t("relay.stepChecksTitle")}</span>
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                  check.passed
                    ? "border-success/35 bg-success/12 text-success-foreground"
                    : "border-destructive/35 bg-destructive/12 text-destructive-foreground",
                )}
              >
                {check.passed ? (
                  <CheckCircle2Icon className="size-3" />
                ) : (
                  <XCircleIcon className="size-3" />
                )}
                <span>
                  {check.passed
                    ? t("relay.checksPassed").replace(/^·\s*/, "")
                    : t("relay.checksFailed").replace(/^·\s*/, "")}
                </span>
              </span>
            </div>
          </header>

          <div className="space-y-3 p-4">
            {check.commands.map((cmd, idx) => {
              const failed = cmd.exitCode !== 0;
              const isOpen = expandedCmds[idx] ?? failed;
              return (
                <div
                  key={idx}
                  className="overflow-hidden rounded-xl border border-border/80 bg-background/70"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <CopyCommandBar
                        command={cmd.cmd}
                        className="flex-1 border-0 bg-transparent p-0"
                      />
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-xs">
                      <span className="tabular-nums text-muted-foreground">
                        {formatDuration(cmd.durationMs)}
                      </span>
                      <span
                        className={cn(
                          "rounded px-1.5 py-0.5 font-mono text-[11px] font-medium",
                          cmd.exitCode === 0
                            ? "bg-success/12 text-success-foreground"
                            : "bg-destructive/12 text-destructive-foreground",
                        )}
                      >
                        exit {cmd.exitCode ?? "—"}
                      </span>
                      {cmd.outputTail ? (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedCmds((prev) => ({ ...prev, [idx]: !isOpen }))
                          }
                          className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground"
                        >
                          {isOpen ? t("relay.commandOutputHide") : t("relay.commandOutputShow")}
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {cmd.outputTail && isOpen ? (
                    <pre className="max-h-52 overflow-auto border-t border-border/60 bg-[var(--code-background)] p-3 font-mono text-xs leading-relaxed">
                      {cmd.outputTail}
                    </pre>
                  ) : null}
                </div>
              );
            })}

            {check.screenshots.length > 0 ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {check.screenshots.map((shot, idx) => {
                  const fileName = shot.path.split("/").pop() ?? "";
                  const shotUrl = api.runShotUrl(runId, fileName);
                  return shot.ok ? (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => onOpenShot(shotUrl, fileName)}
                      className="group cursor-pointer overflow-hidden rounded-xl border border-border/80 bg-card text-left transition-all hover:border-foreground/45"
                    >
                      <div className="flex items-center justify-between border-b border-border/60 px-3 py-1.5 text-xs">
                        <span className="flex items-center gap-1.5 font-mono text-foreground/90">
                          <ImageIcon className="size-3.5 text-muted-foreground" />
                          {fileName}
                        </span>
                        <span className="text-muted-foreground group-hover:text-foreground">
                          {t("relay.clickZoom")}
                        </span>
                      </div>
                      <img
                        src={shotUrl}
                        alt={fileName}
                        className="max-h-60 w-full object-cover object-top"
                      />
                    </button>
                  ) : (
                    <Alert key={idx} variant="warning">
                      <AlertTitle>{fileName || t("relay.shotSkipped")}</AlertTitle>
                      <AlertDescription>
                        {shot.reason ?? t("relay.shotNotGenerated")}
                      </AlertDescription>
                    </Alert>
                  );
                })}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Step 3: Reviewer Card */}
      {showReview && hasReviewSection ? (
        <section className="overflow-hidden rounded-2xl border border-border/80 bg-[var(--surface-raised)]">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary font-semibold text-foreground">
                3
              </span>
              <span className="font-semibold text-foreground">{t("relay.stepReviewTitle")}</span>
              <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary/70 px-2 py-0.5 text-foreground/90">
                <ProviderIcon tool={reviewerTool} className="size-3.5" />
                <span className="max-w-44 truncate">{reviewerModelLabel}</span>
              </span>
              {summary?.verdict ? (
                <span
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-[11px] font-semibold",
                    verdictPillClass(summary.verdict),
                  )}
                >
                  {summary.verdict}
                  {summary.requiredFixes
                    ? t("relay.requiredFixes", { count: summary.requiredFixes })
                    : ""}
                </span>
              ) : null}
            </div>

            <div className="flex items-center gap-1">
              {reviewText ? (
                <>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={t("relay.copyDoc")}
                    title={t("relay.copyDoc")}
                    onClick={() => handleCopy("review", reviewText)}
                  >
                    {copiedId === "review" ? (
                      <CheckIcon className="size-3.5 text-success-foreground" />
                    ) : (
                      <CopyIcon className="size-3.5" />
                    )}
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={t("relay.readFullscreen")}
                    title={t("relay.readFullscreen")}
                    onClick={() =>
                      onOpenReader(
                        `${t("relay.roundHeading", { n: roundNo })} · ${t("relay.stepReviewTitle")} (${reviewerModelLabel})`,
                        reviewText,
                      )
                    }
                  >
                    <Maximize2Icon className="size-3.5" />
                  </Button>
                </>
              ) : null}
            </div>
          </header>

          <div className="space-y-3 px-4 py-3.5">
            {summary?.checkOverride ? (
              <Alert variant="warning">
                <AlertDescription>{t("relay.checkOverrideNotice").replace(/^·\s*/, "")}</AlertDescription>
              </Alert>
            ) : null}
            {reviewText ? (
              <div className="text-sm text-foreground">
                <MarkdownView content={reviewText} />
              </div>
            ) : null}
            {humanText ? (
              <Alert variant="info">
                <AlertTitle>{t("relay.humanReviewTitle")}</AlertTitle>
                <AlertDescription className="pt-1">
                  <MarkdownView content={extractHumanReviewNote(humanText) || humanText} />
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}

export function RelayView({ detail }: { detail: RunDetail }) {
  const { t } = useI18n();
  const { state, taskSheet, hasDesign, hasReport, roundArtifacts, activeJobId } = detail;
  const {
    meta,
    sidebarOpen,
    refreshRuns,
    refreshMeta,
    refreshSelected,
    cancelJob,
    setProjectDialogOpen,
    openNewDialog,
  } = useCrewStore(
    useShallow((s) => ({
      meta: s.meta,
      sidebarOpen: s.sidebarOpen,
      refreshRuns: s.refreshRuns,
      refreshMeta: s.refreshMeta,
      refreshSelected: s.refreshSelected,
      cancelJob: s.cancelJob,
      setProjectDialogOpen: s.setProjectDialogOpen,
      openNewDialog: s.openNewDialog,
    })),
  );

  const availableDiffRounds = useMemo(
    () =>
      Object.entries(roundArtifacts)
        .filter(([, art]) => Boolean(art.diffPath))
        .map(([n]) => Number(n))
        .sort((a, b) => a - b),
    [roundArtifacts],
  );

  const isAwaitingDesign =
    state.status === "waiting_approval" && (state.approvalStage ?? "design") === "design";

  const roundNumbers = useMemo(
    () =>
      Array.from(
        new Set([
          ...state.rounds.map((r) => r.n),
          ...detail.steps
            .filter((s) => s.step !== "design" && s.step !== "initialize")
            .map((s) => s.round)
            .filter((n): n is number => Number.isInteger(n)),
          ...(state.round > 0 &&
          !isAwaitingDesign &&
          state.nextStep !== "design" &&
          state.nextStep !== "approve"
            ? [state.round]
            : []),
        ]),
      ).sort((a, b) => a - b),
    [state.rounds, detail.steps, state.round, isAwaitingDesign, state.nextStep],
  );

  const designStepsSignature = detail.steps
    .filter((s) => s.step === "design" && s.ok === true)
    .map((s) => `${s.dirName}:${s.durationMs ?? ""}`)
    .join(",");
  const latestDesignSig = `${state.runId}:${state.designVersion ?? 0}:${state.designUpdatedAt ?? ""}:${designStepsSignature}`;

  const initialStage = recommendInitialTab(state, hasDesign, roundNumbers);
  const [activeTab, setActiveTab] = useState<RelayStageTab>(initialStage.tab);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [prevNonDiffTab, setPrevNonDiffTab] = useState<RelayStageTab>(
    initialStage.tab === "diff" ? "result" : initialStage.tab,
  );
  const [selectedRound, setSelectedRound] = useState<number>(initialStage.round);
  const [roundStepFocus, setRoundStepFocus] = useState<RoundStepFilter>("all");
  const [goalExpanded, setGoalExpanded] = useState(false);
  const [compareShots, setCompareShots] = useState(false);

  const detailsOpen = useCrewStore((s) => s.detailsOpen);
  const setDetailsOpen = useCrewStore((s) => s.setDetailsOpen);
  const [diffRound, setDiffRound] = useState<number>(availableDiffRounds.at(-1) ?? 1);
  const [designText, setDesignText] = useState<string | null>(null);
  const [prevDesignOpen, setPrevDesignOpen] = useState(false);
  const [prevDesignText, setPrevDesignText] = useState<string | null>(null);
  const [reportText, setReportText] = useState<string | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [readerModal, setReaderModal] = useState<{ title: string; content: string } | null>(null);
  const [shotModal, setShotModal] = useState<{ url: string; title: string } | null>(null);
  const [shotZoom, setShotZoom] = useState(1);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [ctxSelection, setCtxSelection] = useState("");
  const [installedTools, setInstalledTools] = useState<Set<string> | undefined>(undefined);
  const [editingRoles, setEditingRoles] = useState(false);
  const [draftDesigner, setDraftDesigner] = useState<{ tool: ToolName; model: string }>({
    tool: "claude",
    model: "",
  });
  const [draftBuilder, setDraftBuilder] = useState<{ tool: ToolName; model: string }>({
    tool: "codex",
    model: "",
  });
  const [draftReviewer, setDraftReviewer] = useState<{ tool: ToolName; model: string }>({
    tool: "claude",
    model: "",
  });
  const [rolesSaving, setRolesSaving] = useState(false);
  const [rolesError, setRolesError] = useState<string | null>(null);

  const prevRunIdRef = useRef<string>(state.runId);
  const prevPhaseSigRef = useRef<string>(
    `${state.runId}:${state.status}:${state.approvalStage ?? ""}:${state.round}:${roundNumbers.length}`,
  );

  // Sync stage tab automatically when switching runs or advancing lifecycle stage
  useEffect(() => {
    const phaseSig = `${state.runId}:${state.status}:${state.approvalStage ?? ""}:${state.round}:${roundNumbers.length}`;
    if (prevRunIdRef.current !== state.runId) {
      prevRunIdRef.current = state.runId;
      prevPhaseSigRef.current = phaseSig;
      const next = recommendInitialTab(state, hasDesign, roundNumbers);
      setActiveTab(next.tab);
      setPrevNonDiffTab(next.tab);
      setSelectedRound(next.round);
      setRoundStepFocus("all");
      setGoalExpanded(false);
      setCompareShots(false);
      setDesignText(null);
      setReportText(null);
      setPrevDesignOpen(false);
      setPrevDesignText(null);
      setEditingRoles(false);
      setRolesError(null);
      return;
    }
    if (prevPhaseSigRef.current !== phaseSig) {
      prevPhaseSigRef.current = phaseSig;
      const next = recommendInitialTab(state, hasDesign, roundNumbers);
      setActiveTab(next.tab);
      setPrevNonDiffTab(next.tab);
      setSelectedRound(next.round);
      setRoundStepFocus("all");
    }
  }, [state.runId, state.status, state.approvalStage, state.round, hasDesign, roundNumbers]);

  useEffect(() => {
    let active = true;
    api
      .getDefaults()
      .then((res) => {
        if (!active) return;
        setInstalledTools(new Set(res.tools.filter((item) => item.installed).map((item) => item.tool)));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [meta?.cwd]);

  useEffect(() => {
    setDiffRound(availableDiffRounds.at(-1) ?? 1);
  }, [state.runId, availableDiffRounds]);

  // Fetch design.md whenever it exists or gets rewritten
  useEffect(() => {
    if (!hasDesign) {
      setDesignText(null);
      return;
    }
    let active = true;
    api
      .getRunFile(state.runId, "design.md")
      .then((res) => {
        if (active) setDesignText(res.content);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [state.runId, hasDesign, latestDesignSig]);

  const latestDesignRevision = state.designRevisions?.at(-1) ?? null;
  const designVersion = state.designVersion ?? 1;

  useEffect(() => {
    setPrevDesignText(null);
    if (!prevDesignOpen || !latestDesignRevision?.previousPath) return;
    let active = true;
    api
      .getRunFile(state.runId, latestDesignRevision.previousPath)
      .then((res) => {
        if (active) setPrevDesignText(res.content);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [state.runId, prevDesignOpen, latestDesignRevision?.previousPath]);

  const showReport =
    hasReport &&
    (state.status === "approved" ||
      state.status === "stopped" ||
      state.status === "error" ||
      state.rounds.length > 0);

  // Lazy-fetch REPORT.md when entering the Report tab
  useEffect(() => {
    if (activeTab !== "report" || !showReport) return;
    let active = true;
    setReportLoading(true);
    api
      .getRunFile(state.runId, "REPORT.md")
      .then((res) => {
        if (!active) return;
        setReportText(res.content);
        setReportLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setReportText(t("relay.noReport"));
        setReportLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeTab, showReport, state.runId, state.updatedAt]);

  const switchToTab = (tab: RelayStageTab, opts?: { round?: number; filter?: RoundStepFilter }) => {
    if (tab !== "diff") {
      setPrevNonDiffTab(tab);
    }
    if (opts?.round !== undefined) {
      setSelectedRound(opts.round);
    }
    setRoundStepFocus(opts?.filter ?? "all");
    setActiveTab(tab);
  };

  const openDiffForRound = (roundNo?: number) => {
    const targetRound = roundNo ?? availableDiffRounds.at(-1) ?? 1;
    setDiffRound(targetRound);
    if (activeTab !== "diff") {
      setPrevNonDiffTab(activeTab);
    }
    setActiveTab("diff");
  };

  const closeDiffTab = () => {
    setActiveTab(prevNonDiffTab === "diff" ? "result" : prevNonDiffTab);
  };

  const statusInfo = (() => {
    switch (state.status) {
      case "running":
        return {
          label: t("relay.statusRunning"),
          pillClass: "border-info/40 bg-info/12 text-info-foreground",
        };
      case "waiting_approval":
        return {
          label:
            state.approvalStage === "review"
              ? t("relay.statusReviewGate")
              : t("relay.statusDesignGate"),
          pillClass: "border-warning/40 bg-warning/12 text-warning-foreground",
        };
      case "approved":
        return {
          label: t("relay.statusApproved"),
          pillClass: "border-success/35 bg-success/12 text-success-foreground",
        };
      case "stopped":
        return {
          label: t("relay.statusStopped", { reason: state.stopReason ?? "" }),
          pillClass: "border-border bg-secondary text-muted-foreground",
        };
      case "error":
        return {
          label: t("relay.statusError"),
          pillClass: "border-destructive/35 bg-destructive/12 text-destructive-foreground",
        };
    }
  })();

  const progressLabel = formatRelayProgress(
    {
      status: state.status,
      approvalStage: state.approvalStage,
      round: state.round,
      nextStep: state.nextStep,
    },
    t,
  );
  const latestRound = state.rounds.find((r) => r.n === state.round) ?? state.rounds.at(-1);
  const latestRoundNo = roundNumbers.at(-1) ?? state.round ?? 1;
  const fullLogPath = formatCrewLogPath(meta?.cwd, "runs", state.runId);
  const isDiffActive = activeTab === "diff";
  const relayContentMaxWidth =
    !sidebarOpen && !detailsOpen
      ? "max-w-6xl"
      : !sidebarOpen || !detailsOpen
        ? "max-w-5xl"
        : "max-w-[920px]";

  // Aggregate metrics for Outcome Overview
  const totalChangedFiles = state.rounds.reduce((acc, r) => acc + (r.changedFiles ?? 0), 0);
  const latestCheck = detail.checksByRound[latestRoundNo] ?? null;
  const latestPassedCmds = latestCheck
    ? latestCheck.commands.filter((c) => c.exitCode === 0).length
    : 0;
  const latestTotalCmds = latestCheck ? latestCheck.commands.length : 0;

  const roundsWithShots = useMemo(
    () =>
      roundNumbers
        .map((n) => ({
          round: n,
          shots: (detail.checksByRound[n]?.screenshots ?? []).filter((s) => s.ok),
        }))
        .filter((entry) => entry.shots.length > 0),
    [roundNumbers, detail.checksByRound],
  );
  const latestShotsEntry = roundsWithShots.at(-1) ?? null;
  const firstShotsEntry = roundsWithShots.length >= 2 ? roundsWithShots[0]! : null;

  const showResultTab =
    state.status === "approved" ||
    state.status === "stopped" ||
    state.status === "error" ||
    roundNumbers.length > 0;
  const showDesignTab = hasDesign || isAwaitingDesign || state.nextStep === "design";

  const copyWithFeedback = (key: string, text: string) => {
    void navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
  };

  const canEditRoles = Boolean(
    taskSheet && state.status !== "running" && state.status !== "approved" && !activeJobId,
  );

  const openRoleEditor = () => {
    if (!taskSheet) return;
    setDraftDesigner({
      tool: taskSheet.roles.designer?.tool ?? "claude",
      model: taskSheet.roles.designer?.model ?? "",
    });
    setDraftBuilder({
      tool: taskSheet.roles.builder.tool,
      model: taskSheet.roles.builder.model ?? "",
    });
    setDraftReviewer({
      tool: taskSheet.roles.reviewer.tool,
      model: taskSheet.roles.reviewer.model ?? "",
    });
    setRolesError(null);
    setDetailsOpen(true);
    setEditingRoles(true);
  };

  const handleSaveRoles = async () => {
    if (!taskSheet) return;
    const activeList = [
      ...(taskSheet.roles.designer ? [draftDesigner] : []),
      draftBuilder,
      draftReviewer,
    ];
    if (activeList.some((r) => r.tool === "agy" && r.model.trim() && !isValidAgyModel(r.model))) {
      setRolesError(t("models.errAgyGeminiOnly"));
      return;
    }
    setRolesError(null);
    setRolesSaving(true);
    try {
      await api.updateRunRoles(state.runId, {
        ...(taskSheet.roles.designer
          ? { designer: formatWorkerSpec(draftDesigner.tool, draftDesigner.model) }
          : {}),
        builder: formatWorkerSpec(draftBuilder.tool, draftBuilder.model),
        reviewer: formatWorkerSpec(draftReviewer.tool, draftReviewer.model),
      });
      await refreshRuns();
      await refreshSelected();
      setEditingRoles(false);
    } catch (err) {
      setRolesError(formatApiError(err, t));
    } finally {
      setRolesSaving(false);
    }
  };

  const goalSummaryLine = relayDisplayTitle(taskSheet?.goal, state.task);
  const goalHasMore =
    Boolean(taskSheet?.goal && taskSheet.goal.trim().includes("\n")) ||
    Boolean(taskSheet?.review_checklist?.length);

  const designerRole = taskSheet?.roles.designer ?? null;
  const builderRole = taskSheet?.roles.builder ?? null;
  const reviewerRole = taskSheet?.roles.reviewer ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <WorkspaceTopbar
        title={state.title || goalSummaryLine}
        actions={
          <>
            <Popover open={moreMenuOpen} onOpenChange={setMoreMenuOpen}>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <PopoverTrigger
                      render={
                        <Button size="icon" variant="ghost-muted" aria-label={t("relay.moreActions")} />
                      }
                    />
                  }
                >
                  <MoreHorizontalIcon className="size-[18px]" />
                </TooltipTrigger>
                <TooltipPopup side="bottom">{t("relay.moreActions")}</TooltipPopup>
              </Tooltip>
              <PopoverPopup side="bottom" align="end" className="w-56 p-1">
                {[
                  {
                    key: "meeting",
                    icon: <MessagesSquareIcon className="size-4" />,
                    label: t("relay.discussMeeting"),
                    onClick: () => openNewDialog("meeting"),
                  },
                  {
                    key: "relay",
                    icon: <GitCompareArrowsIcon className="size-4" />,
                    label: t("relay.startNextRelay"),
                    onClick: () => openNewDialog("run"),
                  },
                  ...(state.branch
                    ? [
                        {
                          key: "branch",
                          icon: <GitBranchIcon className="size-4" />,
                          label: t("ctx.copyBranch"),
                          onClick: () => copyWithFeedback("branch", state.branch!),
                        },
                      ]
                    : []),
                  {
                    key: "logs",
                    icon: <FolderOpenIcon className="size-4" />,
                    label: t("ctx.copyLogPath"),
                    onClick: () => copyWithFeedback("logs", fullLogPath),
                  },
                ].map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      item.onClick();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-popover-foreground transition-colors hover:bg-accent [&_svg]:text-muted-foreground"
                  >
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </button>
                ))}
              </PopoverPopup>
            </Popover>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon"
                    variant={detailsOpen ? "secondary" : "ghost-muted"}
                    aria-label={t("relay.detailsAria")}
                    onClick={() => setDetailsOpen(!detailsOpen)}
                    className={detailsOpen ? "ring-1 ring-inset ring-foreground/15 text-foreground" : undefined}
                  />
                }
              >
                <PanelRightIcon className="size-[18px]" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{t("relay.detailsTooltip")}</TooltipPopup>
            </Tooltip>
          </>
        }
      />

      {/* Main Split: Workspace + Optional Collapsible Details Card */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <ScrollArea className="flex-1 bg-background">
            <div className={cn("mx-auto w-full space-y-4 px-5 pb-6 pt-2", relayContentMaxWidth)}>
              {/* 1. Compact Header Card: Goal + Status + Interactive AI Team Handoff */}
              <section
                data-relay-header
                className="pt-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-1 flex-col-reverse gap-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium",
                          statusInfo.pillClass,
                        )}
                      >
                        {state.status === "running" ? <Spinner size="xs" /> : null}
                        <span>{statusInfo.label}</span>
                      </span>
                      <span className="text-muted-foreground">{progressLabel}</span>
                      <span className="text-muted-foreground/60">·</span>
                      <span className="tabular-nums text-muted-foreground">
                        {formatDuration(state.elapsedMs)}
                      </span>
                    </div>

                    <ContextMenu
                      onOpenChange={(open) => {
                        if (open) {
                          const el = document.getElementById(`relay-goal-${state.runId}`);
                          setCtxSelection(extractSelectedTextInContainer(el));
                        }
                      }}
                    >
                      <ContextMenuTrigger
                        render={
                          <div
                            id={`relay-goal-${state.runId}`}
                            className="text-lg font-semibold leading-snug tracking-tight text-foreground"
                          />
                        }
                      >
                        {goalSummaryLine}
                      </ContextMenuTrigger>
                      <ContextMenuPopup>
                        {ctxSelection ? (
                          <>
                            <ContextMenuItem
                              onClick={() => copyWithFeedback("ctx", ctxSelection)}
                            >
                              <CopyIcon />
                              <span>{t("ctx.copySelection")}</span>
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                          </>
                        ) : null}
                        {taskSheet ? (
                          <ContextMenuItem
                            onClick={() => copyWithFeedback("goal", taskSheet.goal)}
                          >
                            <CopyIcon />
                            <span>{t("ctx.copyGoal")}</span>
                          </ContextMenuItem>
                        ) : null}
                        {state.branch ? (
                          <ContextMenuItem
                            onClick={() => copyWithFeedback("branch", state.branch!)}
                          >
                            <GitBranchIcon />
                            <span>{t("ctx.copyBranch")}</span>
                          </ContextMenuItem>
                        ) : null}
                        <ContextMenuItem onClick={() => copyWithFeedback("logs", fullLogPath)}>
                          <FolderOpenIcon />
                          <span>{t("ctx.copyLogPath")}</span>
                        </ContextMenuItem>
                      </ContextMenuPopup>
                    </ContextMenu>
                  </div>

                  {goalHasMore ? (
                    <button
                      type="button"
                      onClick={() => setGoalExpanded((v) => !v)}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <span>{goalExpanded ? t("relay.goalCollapse") : t("relay.goalExpand")}</span>
                      {goalExpanded ? (
                        <ChevronDownIcon className="size-3.5" />
                      ) : (
                        <ChevronRightIcon className="size-3.5" />
                      )}
                    </button>
                  ) : null}
                </div>

                {/* Expandable Full Goal + Review Checklist */}
                {goalExpanded && taskSheet ? (
                  <div className="mt-3 space-y-3 border-t border-border/60 pt-3 text-xs">
                    <div className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                      {taskSheet.goal}
                    </div>
                    {taskSheet.review_checklist && taskSheet.review_checklist.length > 0 ? (
                      <div className="space-y-1.5 rounded-xl border border-border/60 bg-background/60 p-3">
                        <div className="flex items-center gap-1.5 font-medium text-muted-foreground">
                          <ListChecksIcon className="size-3.5" />
                          <span>{t("relay.checklistTitle")}</span>
                        </div>
                        <ul className="m-0 list-none space-y-1 p-0">
                          {taskSheet.review_checklist.map((item, idx) => (
                            <li key={idx} className="flex items-start gap-2 text-foreground/90">
                              <CheckCircle2Icon
                                className={cn(
                                  "mt-0.5 size-3.5 shrink-0",
                                  state.status === "approved"
                                    ? "text-success-foreground"
                                    : "text-muted-foreground/70",
                                )}
                              />
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Visual AI Handoff Bar: Designer -> Builder -> Reviewer */}
                {builderRole && reviewerRole ? (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
                    {designerRole ? (
                      <>
                        <button
                          type="button"
                          disabled={!canEditRoles}
                          title={canEditRoles ? t("relay.roleEditHint") : undefined}
                          onClick={() => canEditRoles && openRoleEditor()}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-2.5 py-1 text-foreground/90",
                            canEditRoles
                              ? "cursor-pointer transition-colors hover:border-foreground/40 hover:bg-accent"
                              : "cursor-default",
                          )}
                        >
                          <ProviderIcon tool={designerRole.tool} className="size-3.5 shrink-0" />
                          <span className="text-muted-foreground">
                            {t("relay.roleShortDesign")}
                          </span>
                          <span className="font-medium">
                            {resolveRoleModelLabel(
                              designerRole.tool,
                              designerRole.model,
                              meta?.defaultModels,
                            )}
                          </span>
                        </button>
                        <ArrowRightIcon className="size-3 shrink-0 text-muted-foreground/60" />
                      </>
                    ) : null}

                    <button
                      type="button"
                      disabled={!canEditRoles}
                      title={canEditRoles ? t("relay.roleEditHint") : undefined}
                      onClick={() => canEditRoles && openRoleEditor()}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-2.5 py-1 text-foreground/90",
                        canEditRoles
                          ? "cursor-pointer transition-colors hover:border-foreground/40 hover:bg-accent"
                          : "cursor-default",
                      )}
                    >
                      <ProviderIcon tool={builderRole.tool} className="size-3.5 shrink-0" />
                      <span className="text-muted-foreground">{t("relay.roleShortBuild")}</span>
                      <span className="font-medium">
                        {resolveRoleModelLabel(
                          builderRole.tool,
                          builderRole.model,
                          meta?.defaultModels,
                        )}
                      </span>
                    </button>

                    <ArrowRightIcon className="size-3 shrink-0 text-muted-foreground/60" />

                    <button
                      type="button"
                      disabled={!canEditRoles}
                      title={canEditRoles ? t("relay.roleEditHint") : undefined}
                      onClick={() => canEditRoles && openRoleEditor()}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-2.5 py-1 text-foreground/90",
                        canEditRoles
                          ? "cursor-pointer transition-colors hover:border-foreground/40 hover:bg-accent"
                          : "cursor-default",
                      )}
                    >
                      <ProviderIcon tool={reviewerRole.tool} className="size-3.5 shrink-0" />
                      <span className="text-muted-foreground">{t("relay.roleShortReview")}</span>
                      <span className="font-medium">
                        {resolveRoleModelLabel(
                          reviewerRole.tool,
                          reviewerRole.model,
                          meta?.defaultModels,
                        )}
                      </span>
                    </button>
                  </div>
                ) : null}
              </section>

              {/* 2. Interactive Relay Pipeline Stepper */}
              <nav
                aria-label="Relay stages"
                role="tablist"
                data-relay-pipeline
                className="sticky top-0 z-10 -mx-5 flex items-center gap-5 overflow-x-auto border-b border-border/70 bg-background px-5 [scrollbar-width:none]"
              >
                {showResultTab ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "result"}
                    data-relay-tab="result"
                    onClick={() => switchToTab("result")}
                    className={cn(
                      "relative -mb-px inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 px-0.5 pt-1 pb-2.5 text-[13px] font-medium transition-colors outline-none focus-visible:text-foreground",
                      activeTab === "result"
                        ? "border-foreground text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <SparklesIcon
                      className={cn(
                        "size-3.5",
                        state.status === "approved"
                          ? "text-success-foreground"
                          : "text-muted-foreground",
                      )}
                    />
                    <span>{t("relay.tabResult")}</span>
                  </button>
                ) : null}

                {showDesignTab ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "design"}
                    data-relay-tab="design"
                    onClick={() => switchToTab("design")}
                    className={cn(
                      "relative -mb-px inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 px-0.5 pt-1 pb-2.5 text-[13px] font-medium transition-colors outline-none focus-visible:text-foreground",
                      activeTab === "design"
                        ? "border-foreground text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {isAwaitingDesign ? (
                      <span className="size-2 rounded-full bg-warning" />
                    ) : hasDesign ? (
                      <CheckCircle2Icon className="size-3.5 text-success-foreground" />
                    ) : (
                      <Spinner size="xs" />
                    )}
                    <span>{t("relay.tabDesign")}</span>
                    {designVersion > 1 ? (
                      <span className="rounded bg-info/15 px-1.5 py-0.2 text-[10px] font-semibold text-info-foreground">
                        v{designVersion}
                      </span>
                    ) : null}
                  </button>
                ) : null}

                {roundNumbers.map((n) => {
                  const rSum = state.rounds.find((r) => r.n === n);
                  const isActiveRound = activeTab === "round" && selectedRound === n;
                  const isRunningThisRound = state.status === "running" && state.round === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      role="tab"
                      aria-selected={isActiveRound}
                      data-relay-tab={`round-${n}`}
                      onClick={() => switchToTab("round", { round: n })}
                      className={cn(
                        "relative -mb-px inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 px-0.5 pt-1 pb-2.5 text-[13px] font-medium transition-colors outline-none focus-visible:text-foreground",
                        isActiveRound
                          ? "border-foreground text-foreground"
                          : "border-transparent text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {isRunningThisRound ? (
                        <Spinner size="xs" />
                      ) : rSum?.verdict === "APPROVED" ? (
                        <CheckCircle2Icon className="size-3.5 text-success-foreground" />
                      ) : rSum?.verdict === "REVISE" ? (
                        <RotateCcwIcon className="size-3.5 text-warning-foreground" />
                      ) : rSum?.verdict === "BLOCKED" ? (
                        <XCircleIcon className="size-3.5 text-destructive-foreground" />
                      ) : (
                        <span className="size-2 rounded-full bg-muted-foreground/50" />
                      )}
                      <span>{t("relay.roundHeading", { n })}</span>
                      {rSum?.verdict ? (
                        <span
                          className={cn(
                            "rounded-full border px-1.5 py-0 text-[10px] font-semibold leading-4",
                            verdictPillClass(rSum.verdict),
                          )}
                        >
                          {rSum.verdict}
                        </span>
                      ) : null}
                    </button>
                  );
                })}

                {availableDiffRounds.length > 0 ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "diff"}
                    data-relay-tab="diff"
                    onClick={() => openDiffForRound()}
                    className={cn(
                      "relative -mb-px inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 px-0.5 pt-1 pb-2.5 text-[13px] font-medium transition-colors outline-none focus-visible:text-foreground",
                      activeTab === "diff"
                        ? "border-foreground text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <FileDiffIcon className="size-3.5" />
                    <span>{t("relay.tabDiff")}</span>
                    <span className="rounded bg-background/70 px-1.5 text-[10px] text-muted-foreground">
                      {t("relay.detailsDiffRounds", { count: availableDiffRounds.length })}
                    </span>
                  </button>
                ) : null}

                {showReport ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "report"}
                    data-relay-tab="report"
                    onClick={() => switchToTab("report")}
                    className={cn(
                      "relative -mb-px inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 px-0.5 pt-1 pb-2.5 text-[13px] font-medium transition-colors outline-none focus-visible:text-foreground",
                      activeTab === "report"
                        ? "border-foreground text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <FileTextIcon className="size-3.5" />
                    <span>{t("relay.tabReport")}</span>
                  </button>
                ) : null}
              </nav>

              {/* 3. Active Stage Workspace */}
              {activeTab === "result" ? (
                <div className="space-y-4" data-relay-stage="result">
                  {/* 3 Interactive Outcome Cards */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {/* Checks tile */}
                    <button
                      type="button"
                      disabled={roundNumbers.length === 0}
                      onClick={() =>
                        roundNumbers.length > 0 &&
                        switchToTab("round", { round: latestRoundNo, filter: "checks" })
                      }
                      className="group flex cursor-pointer flex-col justify-between gap-2 rounded-2xl border border-border/80 bg-[var(--surface-raised)] p-3.5 text-left transition-colors hover:border-foreground/35 disabled:cursor-default disabled:opacity-60"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1.5 font-medium">
                          <TerminalIcon className="size-3.5" />
                          {t("relay.outcomeChecksTitle")}
                        </span>
                        {latestCheck ? (
                          latestCheck.passed ? (
                            <CheckCircle2Icon className="size-4 text-success-foreground" />
                          ) : (
                            <XCircleIcon className="size-4 text-destructive-foreground" />
                          )
                        ) : null}
                      </div>
                      <div className="text-sm font-semibold text-foreground">
                        {latestCheck && latestTotalCmds > 0
                          ? t("relay.outcomeChecksSummary", {
                              passed: latestPassedCmds,
                              total: latestTotalCmds,
                            })
                          : t("relay.outcomeChecksNone")}
                      </div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {latestCheck?.commands[0]?.cmd ?? "—"}
                      </div>
                    </button>

                    {/* Code Diff tile */}
                    <button
                      type="button"
                      disabled={availableDiffRounds.length === 0}
                      onClick={() => availableDiffRounds.length > 0 && openDiffForRound()}
                      className="group flex cursor-pointer flex-col justify-between gap-2 rounded-2xl border border-border/80 bg-[var(--surface-raised)] p-3.5 text-left transition-colors hover:border-foreground/35 disabled:cursor-default disabled:opacity-60"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1.5 font-medium">
                          <FileDiffIcon className="size-3.5" />
                          {t("relay.outcomeDiffTitle")}
                        </span>
                        <ArrowRightIcon className="size-3.5 transition-transform group-hover:translate-x-0.5" />
                      </div>
                      <div className="text-sm font-semibold text-foreground">
                        {availableDiffRounds.length > 0
                          ? t("relay.outcomeDiffSummary", {
                              files: totalChangedFiles,
                              rounds: availableDiffRounds.length,
                            })
                          : t("relay.noDiffYet")}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {availableDiffRounds.length > 0 ? t("relay.outcomeDiffAction") : "—"}
                      </div>
                    </button>

                    {/* Final Review Verdict tile */}
                    <button
                      type="button"
                      disabled={roundNumbers.length === 0}
                      onClick={() =>
                        roundNumbers.length > 0 &&
                        switchToTab("round", { round: latestRoundNo, filter: "review" })
                      }
                      className="group flex cursor-pointer flex-col justify-between gap-2 rounded-2xl border border-border/80 bg-[var(--surface-raised)] p-3.5 text-left transition-colors hover:border-foreground/35 disabled:cursor-default disabled:opacity-60"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1.5 font-medium">
                          <ListChecksIcon className="size-3.5" />
                          {t("relay.outcomeVerdictTitle")}
                        </span>
                        {latestRound?.verdict ? (
                          <span
                            className={cn(
                              "rounded-full border px-1.5 py-0 text-[10px] font-semibold",
                              verdictPillClass(latestRound.verdict),
                            )}
                          >
                            {latestRound.verdict}
                          </span>
                        ) : null}
                      </div>
                      <div className="text-sm font-semibold text-foreground">
                        {latestRound?.verdict
                          ? t("relay.outcomeVerdictSummary", {
                              round: latestRound.n,
                              verdict: latestRound.verdict,
                            })
                          : progressLabel}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {latestRound?.requiredFixes
                          ? t("relay.outcomeVerdictFixes", { count: latestRound.requiredFixes })
                          : t("relay.outcomeVerdictClean")}
                      </div>
                    </button>
                  </div>

                  {/* Visual Previews Gallery (Direct Screenshot Proof + Round Comparison Toggle) */}
                  {latestShotsEntry ? (
                    <section className="overflow-hidden rounded-2xl border border-border/80 bg-[var(--surface-raised)]">
                      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
                        <div className="flex items-center gap-2 text-xs">
                          <ImageIcon className="size-3.5 text-muted-foreground" />
                          <span className="font-semibold text-foreground">
                            {t("relay.visualResultTitle")}
                          </span>
                          <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            {t("relay.visualRoundLabel", { n: latestShotsEntry.round })}
                          </span>
                        </div>
                        {firstShotsEntry ? (
                          <Button
                            size="xs"
                            variant={compareShots ? "secondary" : "ghost-muted"}
                            onClick={() => setCompareShots((v) => !v)}
                          >
                            <Columns2Icon />
                            <span>
                              {compareShots
                                ? t("relay.singleRoundView")
                                : t("relay.compareRounds", {
                                    a: firstShotsEntry.round,
                                    b: latestShotsEntry.round,
                                  })}
                            </span>
                          </Button>
                        ) : null}
                      </header>

                      <div className="p-4">
                        {compareShots && firstShotsEntry ? (
                          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            {[firstShotsEntry, latestShotsEntry].map((entry) => (
                              <div key={entry.round} className="space-y-2.5">
                                <div className="text-xs font-medium text-muted-foreground">
                                  {t("relay.visualRoundLabel", { n: entry.round })}
                                </div>
                                <div className="space-y-2.5">
                                  {entry.shots.map((shot, idx) => {
                                    const fileName = shot.path.split("/").pop() ?? "";
                                    const shotUrl = api.runShotUrl(state.runId, fileName);
                                    return (
                                      <button
                                        key={idx}
                                        type="button"
                                        onClick={() => {
                                          setShotZoom(1);
                                          setShotModal({ url: shotUrl, title: fileName });
                                        }}
                                        className="group block w-full cursor-pointer overflow-hidden rounded-xl border border-border/80 bg-card text-left transition-colors hover:border-foreground/45"
                                      >
                                        <div className="flex items-center justify-between border-b border-border/60 px-2.5 py-1.5 text-xs">
                                          <span className="font-mono text-foreground/90">
                                            {fileName}
                                          </span>
                                          <span className="text-muted-foreground group-hover:text-foreground">
                                            {t("relay.clickZoom")}
                                          </span>
                                        </div>
                                        <img
                                          src={shotUrl}
                                          alt={fileName}
                                          className="max-h-52 w-full object-cover object-top"
                                        />
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            {latestShotsEntry.shots.map((shot, idx) => {
                              const fileName = shot.path.split("/").pop() ?? "";
                              const shotUrl = api.runShotUrl(state.runId, fileName);
                              return (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() => {
                                    setShotZoom(1);
                                    setShotModal({ url: shotUrl, title: fileName });
                                  }}
                                  className="group cursor-pointer overflow-hidden rounded-xl border border-border/80 bg-card text-left transition-colors hover:border-foreground/45"
                                >
                                  <div className="flex items-center justify-between border-b border-border/60 px-3 py-1.5 text-xs">
                                    <span className="flex items-center gap-1.5 font-mono text-foreground/90">
                                      <ImageIcon className="size-3.5 text-muted-foreground" />
                                      {fileName}
                                    </span>
                                    <span className="text-muted-foreground group-hover:text-foreground">
                                      {t("relay.clickZoom")}
                                    </span>
                                  </div>
                                  <img
                                    src={shotUrl}
                                    alt={fileName}
                                    className="max-h-60 w-full object-cover object-top"
                                  />
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </section>
                  ) : null}

                  {/* Clickable Relay Steps Journey */}
                  <section className="overflow-hidden rounded-2xl border border-border/80 bg-[var(--surface-raised)]">
                    <header className="flex items-center justify-between border-b border-border/60 px-4 py-2.5 text-xs font-semibold text-foreground">
                      <span>{t("relay.journeyTitle")}</span>
                    </header>
                    <div className="divide-y divide-border/55">
                      {hasDesign ? (
                        <button
                          type="button"
                          onClick={() => switchToTab("design")}
                          className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left text-xs transition-colors hover:bg-accent/55"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <CheckCircle2Icon className="size-4 shrink-0 text-success-foreground" />
                            <span className="font-medium text-foreground">
                              {t("relay.tabDesign")}
                            </span>
                            <span className="truncate text-muted-foreground">
                              {t("relay.journeyDesignDesc")}
                            </span>
                            {designVersion > 1 ? (
                              <span className="rounded bg-info/15 px-1.5 py-0.5 text-[10px] font-medium text-info-foreground">
                                v{designVersion}
                              </span>
                            ) : null}
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
                            <span>{t("relay.journeyOpen")}</span>
                            <ChevronRightIcon className="size-3.5" />
                          </span>
                        </button>
                      ) : null}

                      {roundNumbers.map((n) => {
                        const rSum = state.rounds.find((r) => r.n === n);
                        const rCheck = detail.checksByRound[n];
                        return (
                          <button
                            key={n}
                            type="button"
                            onClick={() => switchToTab("round", { round: n })}
                            className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left text-xs transition-colors hover:bg-accent/55"
                          >
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                              {rSum?.verdict === "APPROVED" ? (
                                <CheckCircle2Icon className="size-4 shrink-0 text-success-foreground" />
                              ) : rSum?.verdict === "REVISE" ? (
                                <RotateCcwIcon className="size-4 shrink-0 text-warning-foreground" />
                              ) : (
                                <ClockIcon className="size-4 shrink-0 text-muted-foreground" />
                              )}
                              <span className="font-medium text-foreground">
                                {t("relay.roundHeading", { n })}
                              </span>
                              {typeof rSum?.changedFiles === "number" ? (
                                <span className="text-muted-foreground">
                                  {t("relay.changedFiles", { count: rSum.changedFiles })}
                                </span>
                              ) : null}
                              {rCheck ? (
                                <span
                                  className={
                                    rCheck.passed
                                      ? "text-success-foreground"
                                      : "text-destructive-foreground"
                                  }
                                >
                                  {rCheck.passed
                                    ? t("relay.checksPassed")
                                    : t("relay.checksFailed")}
                                </span>
                              ) : null}
                              {rSum?.verdict ? (
                                <span
                                  className={cn(
                                    "rounded-full border px-1.5 py-0 text-[10px] font-semibold",
                                    verdictPillClass(rSum.verdict),
                                  )}
                                >
                                  {rSum.verdict}
                                  {rSum.requiredFixes
                                    ? t("relay.requiredFixes", { count: rSum.requiredFixes })
                                    : ""}
                                </span>
                              ) : null}
                            </div>
                            <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
                              <span>{t("relay.journeyOpen")}</span>
                              <ChevronRightIcon className="size-3.5" />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>

                </div>
              ) : activeTab === "design" ? (
                <section
                  data-relay-stage="design"
                  className="overflow-hidden rounded-2xl border border-border/80 bg-[var(--surface-raised)]"
                >
                  <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {designerRole ? (
                        <ProviderIcon tool={designerRole.tool} className="size-4" />
                      ) : null}
                      <span className="font-semibold text-foreground">
                        {t("relay.designDocTitle")}
                      </span>
                      {designerRole ? (
                        <span className="text-muted-foreground">
                          {resolveRoleModelLabel(
                            designerRole.tool,
                            designerRole.model,
                            meta?.defaultModels,
                          )}
                        </span>
                      ) : null}
                      {designVersion > 1 ? (
                        <span className="rounded bg-info/15 px-1.5 py-0.5 text-[11px] font-medium text-info-foreground">
                          {t("relay.designRevisedBadge", { version: designVersion })}
                        </span>
                      ) : null}
                    </div>

                    {designText ? (
                      <div className="flex items-center gap-1">
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={t("relay.copyDoc")}
                          title={t("relay.copyDoc")}
                          onClick={() => copyWithFeedback("design", designText)}
                        >
                          {copiedKey === "design" ? (
                            <CheckIcon className="size-3.5 text-success-foreground" />
                          ) : (
                            <CopyIcon className="size-3.5" />
                          )}
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={t("relay.readFullscreen")}
                          title={t("relay.readFullscreen")}
                          onClick={() =>
                            setReaderModal({
                              title: t("relay.designDocTitle"),
                              content: designText,
                            })
                          }
                        >
                          <Maximize2Icon className="size-3.5" />
                        </Button>
                      </div>
                    ) : null}
                  </header>

                  <div className="space-y-3 p-4">
                    {latestDesignRevision ? (
                      <Collapsible open={prevDesignOpen} onOpenChange={setPrevDesignOpen}>
                        <CollapsibleTrigger className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground">
                          <HistoryIcon className="size-3.5" />
                          <span>{t("relay.designPrevToggle")}</span>
                          {prevDesignOpen ? (
                            <ChevronDownIcon className="size-3.5" />
                          ) : (
                            <ChevronRightIcon className="size-3.5" />
                          )}
                        </CollapsibleTrigger>
                        <CollapsiblePanel>
                          <div className="mt-2 space-y-2.5 rounded-xl border border-border/70 bg-background/70 p-3 text-xs">
                            {latestDesignRevision.feedback ? (
                              <div>
                                <div className="mb-1 font-medium text-warning-foreground">
                                  {t("relay.designFeedbackLabel")}
                                </div>
                                <div className="whitespace-pre-wrap text-foreground">
                                  {latestDesignRevision.feedback}
                                </div>
                              </div>
                            ) : null}
                            {latestDesignRevision.previousPath ? (
                              <div className="border-t border-border/50 pt-2">
                                <div className="mb-1 font-medium text-muted-foreground">
                                  {t("relay.designPreviousLabel", { version: designVersion - 1 })}
                                </div>
                                {prevDesignText !== null ? (
                                  <MarkdownView content={prevDesignText} />
                                ) : (
                                  <Spinner size="xs" />
                                )}
                              </div>
                            ) : null}
                          </div>
                        </CollapsiblePanel>
                      </Collapsible>
                    ) : null}

                    {hasDesign ? (
                      <ContextMenu
                        onOpenChange={(open) => {
                          if (open) {
                            const el = document.getElementById(`relay-design-${state.runId}`);
                            setCtxSelection(extractSelectedTextInContainer(el));
                          }
                        }}
                      >
                        <ContextMenuTrigger render={<div id={`relay-design-${state.runId}`} />}>
                          {designText ? (
                            <MarkdownView content={designText} />
                          ) : (
                            <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
                              <Spinner size="sm" />
                              <span>{t("relay.designEmptyHint")}</span>
                            </div>
                          )}
                        </ContextMenuTrigger>
                        <ContextMenuPopup>
                          {ctxSelection ? (
                            <>
                              <ContextMenuItem
                                onClick={() => copyWithFeedback("ctx", ctxSelection)}
                              >
                                <CopyIcon />
                                <span>{t("ctx.copySelection")}</span>
                              </ContextMenuItem>
                              <ContextMenuSeparator />
                            </>
                          ) : null}
                          <ContextMenuItem
                            disabled={!designText}
                            onClick={() => designText && copyWithFeedback("design", designText)}
                          >
                            <CopyIcon />
                            <span>{t("ctx.copyDesign")}</span>
                          </ContextMenuItem>
                          {state.branch ? (
                            <ContextMenuItem
                              onClick={() => copyWithFeedback("branch", state.branch!)}
                            >
                              <GitBranchIcon />
                              <span>{t("ctx.copyBranch")}</span>
                            </ContextMenuItem>
                          ) : null}
                          {availableDiffRounds.length > 0 ? (
                            <ContextMenuItem onClick={() => openDiffForRound()}>
                              <FileDiffIcon />
                              <span>{t("ctx.viewDiff")}</span>
                            </ContextMenuItem>
                          ) : null}
                        </ContextMenuPopup>
                      </ContextMenu>
                    ) : (
                      <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
                        <Spinner size="sm" />
                        <span>{t("relay.designEmptyHint")}</span>
                      </div>
                    )}
                  </div>
                </section>
              ) : activeTab === "round" ? (
                <RoundStagePanel
                  key={`${state.runId}-${selectedRound}`}
                  detail={detail}
                  roundNo={selectedRound}
                  summary={state.rounds.find((r) => r.n === selectedRound)}
                  initialFilter={roundStepFocus}
                  defaultModels={meta?.defaultModels}
                  onOpenDiff={(r) => openDiffForRound(r)}
                  onOpenShot={(url, title) => {
                    setShotZoom(1);
                    setShotModal({ url, title });
                  }}
                  onOpenReader={(title, content) => setReaderModal({ title, content })}
                />
              ) : activeTab === "diff" ? (
                <div data-relay-stage="diff">
                  <DiffViewer
                    inline
                    runId={state.runId}
                    availableRounds={availableDiffRounds}
                    activeRound={diffRound}
                    onRoundChange={setDiffRound}
                    onClose={closeDiffTab}
                  />
                </div>
              ) : activeTab === "report" ? (
                <section
                  data-relay-stage="report"
                  className="overflow-hidden rounded-2xl border border-border/80 bg-[var(--surface-raised)]"
                >
                  <header className="flex items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                      <FileTextIcon className="size-4 text-muted-foreground" />
                      <span>{t("relay.reportModalTitle")}</span>
                    </div>
                    {reportText ? (
                      <div className="flex items-center gap-1">
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={t("relay.copyDoc")}
                          title={t("relay.copyDoc")}
                          onClick={() => copyWithFeedback("report", reportText)}
                        >
                          {copiedKey === "report" ? (
                            <CheckIcon className="size-3.5 text-success-foreground" />
                          ) : (
                            <CopyIcon className="size-3.5" />
                          )}
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={t("relay.readFullscreen")}
                          title={t("relay.readFullscreen")}
                          onClick={() =>
                            setReaderModal({
                              title: t("relay.reportModalTitle"),
                              content: reportText,
                            })
                          }
                        >
                          <Maximize2Icon className="size-3.5" />
                        </Button>
                      </div>
                    ) : null}
                  </header>
                  <div className="p-4">
                    {reportLoading ? (
                      <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
                        <Spinner size="sm" />
                      </div>
                    ) : reportText ? (
                      <MarkdownView content={reportText} />
                    ) : (
                      <p className="text-xs text-muted-foreground">{t("relay.noReport")}</p>
                    )}
                  </div>
                </section>
              ) : (
                <div className="rounded-2xl border border-border/70 bg-[var(--surface-raised)] px-4 py-6 text-xs text-muted-foreground">
                  {t("relay.runningEmptyHint")}
                </div>
              )}
            </div>
          </ScrollArea>

          {/* Bottom Contextual Action Bar */}
          <RelayActionBar
            state={state}
            latestRound={latestRound}
            activeJobId={activeJobId}
            currentBranch={meta?.branch}
            maxWidthClass={relayContentMaxWidth}
            onApprove={async () => {
              await api.approveRun(state.runId);
              await refreshRuns();
              await refreshSelected();
            }}
            onRevise={async (note) => {
              await api.reviseRun(state.runId, note);
              await refreshRuns();
              await refreshSelected();
            }}
            onResume={async (extendHours) => {
              await api.resumeRun(state.runId, extendHours);
              await refreshRuns();
              await refreshSelected();
            }}
            onMerge={async () => {
              await api.mergeRun(state.runId);
              await refreshMeta();
              await refreshRuns();
              await refreshSelected();
            }}
            onAbandon={async () => {
              await api.abandonRun(state.runId);
              await refreshMeta();
              await refreshRuns();
              await refreshSelected();
            }}
            onRestoreStash={async () => {
              await api.restoreRunStash(state.runId);
              await refreshMeta();
              await refreshRuns();
              await refreshSelected();
            }}
            onCancel={cancelJob}
          />
        </div>

        {/* Streamlined Collapsible Right Details Card */}
        {detailsOpen ? (
          <FloatingDetailsCard>
            <DetailsSection separated={false}>
              <DetailsRow
                icon={<FolderGit2Icon className="size-4" />}
                label={meta?.projectName ?? t("relay.detailsProjectFallback")}
                onClick={() => setProjectDialogOpen(true)}
              />
              {state.branch ? (
                <DetailsRow
                  icon={<GitBranchIcon className="size-4" />}
                  label={t("relay.detailsRelayBranch")}
                  title={state.branch}
                  trailing={
                    <span className="inline-block max-w-36 truncate font-mono text-xs">
                      {state.branch}
                    </span>
                  }
                />
              ) : null}
              {state.worktreePath ? (
                <DetailsRow
                  icon={
                    copiedKey === "worktree" ? (
                      <CheckIcon className="size-4 text-success-foreground" />
                    ) : (
                      <FolderGit2Icon className="size-4" />
                    )
                  }
                  label={t("relay.detailsWorktree")}
                  title={
                    meta?.cwd
                      ? `${meta.cwd}${meta.cwd.includes("\\") ? "\\" : "/"}${state.worktreePath.replaceAll("/", meta.cwd.includes("\\") ? "\\" : "/")}`
                      : state.worktreePath
                  }
                  trailing={
                    copiedKey === "worktree"
                      ? t("common.copied")
                      : state.worktreeStatus === "removed"
                        ? t("relay.worktreeRemoved")
                        : state.worktreeStatus === "cleanup_failed"
                          ? t("relay.worktreeCleanupFailed")
                          : state.worktreeStatus === "pending"
                            ? t("relay.worktreePending")
                            : t("relay.worktreeActive")
                  }
                  onClick={
                    state.worktreeStatus !== "removed"
                      ? () => {
                          const fullWt = meta?.cwd
                            ? `${meta.cwd}${meta.cwd.includes("\\") ? "\\" : "/"}${state.worktreePath!.replaceAll("/", meta.cwd.includes("\\") ? "\\" : "/")}`
                            : state.worktreePath!;
                          copyWithFeedback("worktree", fullWt);
                        }
                      : undefined
                  }
                />
              ) : null}
              <DetailsRow
                icon={<HashIcon className="size-4" />}
                label={t("relay.detailsTaskId")}
                title={state.task}
                trailing={
                  <span className="inline-block max-w-36 truncate font-mono text-xs">
                    {state.task}
                  </span>
                }
              />
              <DetailsRow
                icon={<ClockIcon className="size-4" />}
                label={t("relay.detailsElapsed")}
                trailing={formatDuration(state.elapsedMs)}
              />
              <DetailsRow
                icon={
                  copiedKey === "logs" ? (
                    <CheckIcon className="size-4 text-success-foreground" />
                  ) : (
                    <FolderOpenIcon className="size-4" />
                  )
                }
                label={t("relay.detailsLogPath")}
                trailing={copiedKey === "logs" ? t("common.copied") : ".crew/runs/…"}
                title={fullLogPath}
                onClick={() => copyWithFeedback("logs", fullLogPath)}
              />
            </DetailsSection>

            {state.attachments && state.attachments.length > 0 ? (
              <DetailsSection title={t("relay.detailsAttachments")}>
                {state.attachments.map((att) => {
                  const url = api.runAttachmentUrl(state.runId, att.path);
                  const sizeLabel = formatAttachmentSize(att.size);
                  return (
                    <DetailsRow
                      key={att.path}
                      icon={
                        att.kind === "image" ? (
                          <ImageIcon className="size-4" />
                        ) : (
                          <FileTextIcon className="size-4" />
                        )
                      }
                      label={att.name}
                      title={att.sourcePath || att.name}
                      trailing={sizeLabel || undefined}
                      onClick={
                        att.kind === "image"
                          ? () => {
                              setShotZoom(1);
                              setShotModal({ title: att.name, url });
                            }
                          : () => {
                              window.open(url, "_blank", "noopener,noreferrer");
                            }
                      }
                    />
                  );
                })}
              </DetailsSection>
            ) : null}

            {taskSheet && editingRoles ? (
              <DetailsSection title={t("relay.editRolesSection")}>
                {editingRoles ? (
                  <div className="space-y-2.5 px-1.5 py-1 text-xs" data-relay-roles-editor>
                    {taskSheet.roles.designer ? (
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">
                          {t("newTask.designerLabel")}
                        </Label>
                        <WorkerModelPicker
                          tool={draftDesigner.tool}
                          model={draftDesigner.model}
                          installedTools={installedTools}
                          ariaPrefix="relay-edit-designer"
                          onChange={setDraftDesigner}
                        />
                      </div>
                    ) : null}
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">
                        {t("newTask.builderLabel")}
                      </Label>
                      <WorkerModelPicker
                        tool={draftBuilder.tool}
                        model={draftBuilder.model}
                        installedTools={installedTools}
                        ariaPrefix="relay-edit-builder"
                        onChange={setDraftBuilder}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">
                        {t("newTask.reviewerLabel")}
                      </Label>
                      <WorkerModelPicker
                        tool={draftReviewer.tool}
                        model={draftReviewer.model}
                        installedTools={installedTools}
                        ariaPrefix="relay-edit-reviewer"
                        onChange={setDraftReviewer}
                      />
                    </div>
                    {rolesError ? (
                      <Alert variant="error">
                        <AlertDescription>{rolesError}</AlertDescription>
                      </Alert>
                    ) : null}
                    <div className="flex items-center justify-end gap-1.5 pt-1">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        disabled={rolesSaving}
                        onClick={() => {
                          setEditingRoles(false);
                          setRolesError(null);
                        }}
                      >
                        {t("common.cancel")}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        disabled={rolesSaving}
                        onClick={() => void handleSaveRoles()}
                      >
                        {rolesSaving ? t("relay.savingRoles") : t("relay.saveRolesBtn")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    {taskSheet.roles.designer ? (
                      <DetailsRow
                        icon={<ProviderIcon tool={taskSheet.roles.designer.tool} />}
                        label={t("relay.roleDesign", { tool: taskSheet.roles.designer.tool })}
                        trailing={
                          <span className="inline-block max-w-28 truncate text-xs">
                            {resolveRoleModelLabel(
                              taskSheet.roles.designer.tool,
                              taskSheet.roles.designer.model,
                              meta?.defaultModels,
                            )}
                          </span>
                        }
                        onClick={canEditRoles ? openRoleEditor : undefined}
                      />
                    ) : null}
                    <DetailsRow
                      icon={<ProviderIcon tool={taskSheet.roles.builder.tool} />}
                      label={t("relay.roleBuild", { tool: taskSheet.roles.builder.tool })}
                      trailing={
                        <span className="inline-block max-w-28 truncate text-xs">
                          {resolveRoleModelLabel(
                            taskSheet.roles.builder.tool,
                            taskSheet.roles.builder.model,
                            meta?.defaultModels,
                          )}
                        </span>
                      }
                      onClick={canEditRoles ? openRoleEditor : undefined}
                    />
                    <DetailsRow
                      icon={<ProviderIcon tool={taskSheet.roles.reviewer.tool} />}
                      label={t("relay.roleReview", { tool: taskSheet.roles.reviewer.tool })}
                      trailing={
                        <span className="inline-block max-w-28 truncate text-xs">
                          {resolveRoleModelLabel(
                            taskSheet.roles.reviewer.tool,
                            taskSheet.roles.reviewer.model,
                            meta?.defaultModels,
                          )}
                        </span>
                      }
                      onClick={canEditRoles ? openRoleEditor : undefined}
                    />
                    {canEditRoles ? (
                      <div className="px-1.5 pt-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          data-edit-relay-roles
                          onClick={openRoleEditor}
                          className="w-full"
                        >
                          {t("relay.editRolesBtn")}
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </DetailsSection>
            ) : null}
          </FloatingDetailsCard>
        ) : null}
      </div>

      {/* Fullscreen Document Reader Modal */}
      <Dialog open={Boolean(readerModal)} onOpenChange={(o) => !o && setReaderModal(null)}>
        <DialogPopup variant="reader">
          <DialogHeader variant="reader">
            <DialogTitle className="pr-10 text-[17px] font-semibold tracking-tight">
              {readerModal?.title}
            </DialogTitle>
          </DialogHeader>
          <DialogPanel variant="reader">
            <div className="mx-auto w-full max-w-[740px] select-text cursor-text">
              {readerModal ? <MarkdownView content={readerModal.content} variant="reader" /> : null}
            </div>
          </DialogPanel>
          <DialogFooter variant="reader">
            {readerModal ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => copyWithFeedback("reader", readerModal.content)}
              >
                {copiedKey === "reader" ? (
                  <CheckIcon className="size-3.5 text-success-foreground" />
                ) : (
                  <CopyIcon className="size-3.5" />
                )}
                <span>{copiedKey === "reader" ? t("common.copied") : t("relay.copyDoc")}</span>
              </Button>
            ) : null}
            <Button size="sm" onClick={() => setReaderModal(null)}>
              {t("common.close")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Screenshot Zoom Lightbox */}
      <Dialog open={Boolean(shotModal)} onOpenChange={(o) => !o && setShotModal(null)}>
        <DialogPopup variant="media" className="max-w-[92vw]">
          <div className="flex flex-col items-center gap-3">
            <div className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5 text-xs">
              <span className="font-mono font-medium">{shotModal?.title}</span>
              <Button
                size="icon-micro"
                variant="ghost"
                aria-label={t("relay.zoomOutAria")}
                onClick={() => setShotZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
              >
                <ZoomOutIcon />
              </Button>
              <span>{Math.round(shotZoom * 100)}%</span>
              <Button
                size="icon-micro"
                variant="ghost"
                aria-label={t("relay.zoomInAria")}
                onClick={() => setShotZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
              >
                <ZoomInIcon />
              </Button>
              <Button size="micro" variant="outline" onClick={() => setShotZoom(1)}>
                1:1
              </Button>
            </div>
            <div className="max-h-[80vh] max-w-[88vw] overflow-auto rounded-md border border-border bg-card p-2">
              {shotModal ? (
                <img
                  src={shotModal.url}
                  alt={shotModal.title}
                  style={{ width: `${shotZoom * 100}%`, maxWidth: "none" }}
                />
              ) : null}
            </div>
          </div>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
