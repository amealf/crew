import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  AlertCircleIcon,
  BookCheckIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Columns3Icon,
  CopyIcon,
  CornerDownRightIcon,
  FileTextIcon,
  FolderOpenIcon,
  GitCompareArrowsIcon,
  LayoutGridIcon,
  PanelRightIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { Alert, AlertDescription } from "~/components/ui/alert";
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
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { MarkdownView } from "~/components/common/MarkdownView";
import {
  DetailsRow,
  DetailsSection,
  FloatingDetailsCard,
} from "~/components/layout/FloatingDetailsCard";
import { WorkspaceTopbar } from "~/components/layout/WorkspaceTopbar";
import { useI18n } from "~/i18n";
import { formatApiError } from "~/i18n/formatters";
import { formatAttachmentSize } from "~/lib/attachments";
import {
  RECOMMENDED_RELAY_ROLES,
  formatParticipantDisplayName,
  formatWorkerSpec,
  reorderList,
} from "~/lib/models";
import { useFlipList } from "~/lib/useFlipList";
import { cn, extractSelectedTextInContainer, formatCrewLogPath } from "~/lib/utils";
import { api } from "~/runtime/api";
import { useCrewStore } from "~/runtime/store";
import type {
  AttachmentUploadInput,
  MeetingDetail,
  MeetingRound,
  ParticipantConfig,
  ToolName,
} from "~/types/crew";
import { DecisionEditor } from "./DecisionEditor";
import { meetingDraftKey, useDrafts, type DecisionDraft } from "./meetingDrafts";
import { useDecisionDraft } from "./useDecisionDraft";
import { useMeetingSelection } from "./useMeetingSelection";
import { MeetingComposer } from "./MeetingComposer";
import { ModelPickerPopover } from "./ModelPickerPopover";
import { ParticipantPane } from "./ParticipantPane";

function AnimatedRoundPanes({
  round,
  roundParticipants,
  answersMap,
  layout,
  expandedLevel,
  isRunning,
  updatingParticipants,
  activeParticipantIds,
  activeOrderIndex,
  activeCount,
  composerTarget,
  onFollowUpOnly,
  onAdopt,
  onSwitchModel,
  onRemoveParticipant,
  onMoveEarlier,
  onMoveLater,
}: {
  round: MeetingRound;
  roundParticipants: ParticipantConfig[];
  answersMap: Record<string, string | null>;
  layout: "grid" | "columns";
  expandedLevel: 0 | 1 | 2;
  isRunning: boolean;
  updatingParticipants: boolean;
  activeParticipantIds: Set<string>;
  activeOrderIndex: Map<string, number>;
  activeCount: number;
  composerTarget: string;
  onFollowUpOnly: (participantId: string) => void;
  onAdopt: (participantId: string, selectedText?: string) => void;
  onSwitchModel: (participant: ParticipantConfig) => void;
  onRemoveParticipant: (participantId: string) => void;
  onMoveEarlier: (participantId: string) => void;
  onMoveLater: (participantId: string) => void;
}) {
  const orderKey = roundParticipants.map((p) => p.id).join(",");
  const { registerItem } = useFlipList(orderKey, {
    durationMs: 220,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  });
  const membership = [...round.to].sort().join(",");
  const paneRefs = useMemo(
    () => new Map(round.to.map((id) => [id, registerItem(id)] as const)),
    [membership, registerItem],
  );
  const columnSlotClass =
    expandedLevel === 2
      ? "min-w-[420px] flex-1"
      : expandedLevel === 1
        ? "min-w-[380px] flex-1"
        : "min-w-[340px] flex-1";

  return (
    <div
      className={
        layout === "grid"
          ? "grid grid-cols-1 gap-3.5 lg:grid-cols-2"
          : "flex gap-3.5 overflow-x-auto pb-2"
      }
    >
      {roundParticipants.map((p) => {
        const activeMember = activeParticipantIds.has(p.id);
        const activeIdx = activeOrderIndex.get(p.id) ?? -1;
        const canReorderPane =
          activeMember && !isRunning && !updatingParticipants && activeCount > 1;
        return (
          <div
            key={p.id}
            ref={paneRefs.get(p.id)}
            className={layout === "columns" ? cn("flex", columnSlotClass) : "min-w-0"}
          >
            <ParticipantPane
              participant={p}
              includedInRound={round.to.includes(p.id)}
              answer={round.answers[p.id]}
              content={answersMap[p.id] ?? null}
              layout={layout}
              expandedLevel={expandedLevel}
              disabledActions={isRunning || updatingParticipants}
              isActiveParticipant={activeMember}
              isTargeted={composerTarget === p.id}
              canRemove={activeMember && activeCount > 1}
              canReorder={canReorderPane}
              canMoveEarlier={canReorderPane && activeIdx > 0}
              canMoveLater={canReorderPane && activeIdx >= 0 && activeIdx < activeCount - 1}
              onFollowUpOnly={onFollowUpOnly}
              onAdopt={onAdopt}
              onSwitchModel={onSwitchModel}
              onRemoveParticipant={onRemoveParticipant}
              onMoveEarlier={onMoveEarlier}
              onMoveLater={onMoveLater}
            />
          </div>
        );
      })}
    </div>
  );
}

function formatShortMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  const sec = Math.floor(ms / 1000);
  if (sec >= 60) return `${Math.floor(sec / 60)}m${sec % 60}s`;
  return `${sec}s`;
}

function inferToolFromId(id: string): ToolName {
  const lower = id.toLowerCase();
  if (lower.startsWith("codex")) return "codex";
  if (lower.startsWith("agy")) return "agy";
  if (lower.startsWith("grok")) return "grok";
  if (lower.startsWith("mock")) return "mock";
  return "claude";
}

function scrollBehavior(): ScrollBehavior {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

function getSelectedTextInElement(el: HTMLElement | null): string {
  return extractSelectedTextInContainer(el);
}

export function MeetingView({ detail }: { detail: MeetingDetail }) {
  const { t } = useI18n();
  const { meeting, roundQuestions, roundAnswers, roundSummaries, decisionBlocks, activeJobId } =
    detail;
  const {
    meta,
    sidebarOpen,
    refreshMeetings,
    refreshLists,
    refreshSelected,
    selectItem,
    patchMeetingState,
    cancelJob,
    setDecisionsDialogOpen,
    openNewRelayFromDecision,
  } = useCrewStore(
    useShallow((s) => ({
      meta: s.meta,
      sidebarOpen: s.sidebarOpen,
      refreshMeetings: s.refreshMeetings,
      refreshLists: s.refreshLists,
      refreshSelected: s.refreshSelected,
      selectItem: s.selectItem,
      patchMeetingState: s.patchMeetingState,
      cancelJob: s.cancelJob,
      setDecisionsDialogOpen: s.setDecisionsDialogOpen,
      openNewRelayFromDecision: s.openNewRelayFromDecision,
    })),
  );

  const [layout, setLayout] = useState<"grid" | "columns">("grid");
  const detailsOpen = useCrewStore((s) => s.detailsOpen);
  const setDetailsOpen = useCrewStore((s) => s.setDetailsOpen);
  const [anchorRoundNo, setAnchorRoundNo] = useState<number>(meeting.rounds[0]?.n ?? 1);
  const draftKey = meetingDraftKey(meta?.cwd, meeting.meetingId);
  const composerTarget = useDrafts((s) => s.composers[draftKey]?.target ?? "__all__");
  const setComposerTarget = (target: string) =>
    useDrafts.getState().updateComposer(draftKey, (prev) => ({ ...prev, target }));
  const decision = useDecisionDraft(draftKey);
  const { draft, pending, setPending, undoLast } = decision;
  const [editorOpen, setEditorOpen] = useState(() => Boolean(draft.text || draft.title));
  const [decisionFlash, setDecisionFlash] = useState(false);
  const [draftToast, setDraftToast] = useState(false);
  const [committedToast, setCommittedToast] = useState<{ id: string } | null>(null);
  const [collapsedSummaries, setCollapsedSummaries] = useState<Record<number, boolean>>({});
  const [summarizerValue, setSummarizerValue] = useState(
    `${meeting.summarizer.tool}${meeting.summarizer.model ? `:${meeting.summarizer.model}` : ""}`,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [updatingParticipants, setUpdatingParticipants] = useState(false);
  const [previewOrder, setPreviewOrder] = useState<string[] | null>(null);
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);
  const [copiedLogs, setCopiedLogs] = useState(false);
  const [installedTools, setInstalledTools] = useState<Set<string> | undefined>(undefined);
  const [modelModal, setModelModal] = useState<
    { mode: "add" } | { mode: "swap"; participant: ParticipantConfig } | null
  >(null);
  const [draftInsert, setDraftInsert] = useState<{ id: number; text: string } | null>(null);
  const [imageModal, setImageModal] = useState<{ title: string; url: string } | null>(null);
  const [imageZoom, setImageZoom] = useState(1);
  const [ctxTextSelection, setCtxTextSelection] = useState("");
  const [summarySelection, setSummarySelection] = useMeetingSelection();

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const decisionSectionRef = useRef<HTMLElement | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const draftToastTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const prevRoundCountRef = useRef<number>(meeting.rounds.length);
  const draftSeqRef = useRef(0);

  const streamRef = useRef<HTMLDivElement | null>(null);
  const followingLatest = useRef(true);
  const ownFollowUp = useRef(false);
  const [newRound, setNewRound] = useState<number | null>(null);

  useEffect(() => {
    const stream = streamRef.current;
    const viewport = stream?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (!stream || !viewport) return;
    let frame = 0;
    const trackPosition = () => {
      frame = 0;
      const distance = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
      followingLatest.current = distance < 80;
      if (followingLatest.current) setNewRound(null);

      const sections = stream.querySelectorAll<HTMLElement>("[data-meeting-round]");
      if (!sections.length) return;
      const top = viewport.getBoundingClientRect().top + 36;
      let index = 0;
      if (distance <= 1 && viewport.scrollTop > 0) {
        index = sections.length - 1;
      } else {
        while (index + 1 < sections.length && sections[index + 1]!.getBoundingClientRect().top <= top) {
          index += 1;
        }
      }
      setAnchorRoundNo(Number(sections[index]!.dataset.meetingRound));
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(trackPosition);
    };
    trackPosition();
    viewport.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      viewport.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      if (draftToastTimerRef.current !== null) window.clearTimeout(draftToastTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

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

  const latestRoundNo = meeting.rounds.at(-1)?.n ?? 1;

  useEffect(() => {
    setSummarizerValue(
      `${meeting.summarizer.tool}${meeting.summarizer.model ? `:${meeting.summarizer.model}` : ""}`,
    );
  }, [meeting.summarizer.tool, meeting.summarizer.model]);

  useEffect(() => {
    if (meeting.rounds.length <= prevRoundCountRef.current) return;
    prevRoundCountRef.current = meeting.rounds.length;
    if (!ownFollowUp.current && !followingLatest.current) {
      setNewRound(latestRoundNo);
      return;
    }
    ownFollowUp.current = false;
    setNewRound(null);
    setAnchorRoundNo(latestRoundNo);
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(`meeting-round-${latestRoundNo}`)
        ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [meeting.rounds.length, latestRoundNo]);

  const latestRound = meeting.rounds.at(-1);
  const isRunning = Boolean(activeJobId) || latestRound?.status === "running";
  const isInterrupted = !isRunning && latestRound?.status === "interrupted";
  const canRetryLatest =
    Boolean(latestRound) &&
    !isRunning &&
    (latestRound?.status === "interrupted" ||
      latestRound?.to.some((id) =>
        ["pending", "failed", "timeout", "interrupted"].includes(
          latestRound.answers[id]?.status ?? "",
        ),
      ));
  const hasAnyAnswer = meeting.rounds.some((r) =>
    r.to.some((id) => r.answers[id]?.status === "ok"),
  );

  const effectiveOrder = previewOrder ?? optimisticOrder;
  const orderedActiveParticipants: ParticipantConfig[] = (() => {
    if (!effectiveOrder || effectiveOrder.length === 0) return meeting.participants;
    const byId = new Map(meeting.participants.map((p) => [p.id, p]));
    const ordered: ParticipantConfig[] = [];
    for (const id of effectiveOrder) {
      const found = byId.get(id);
      if (found) {
        ordered.push(found);
        byId.delete(id);
      }
    }
    for (const rest of byId.values()) {
      ordered.push(rest);
    }
    return ordered;
  })();

  const activeOrderIndex = new Map<string, number>();
  const activeToolOrderIndex = new Map<string, number>();
  orderedActiveParticipants.forEach((p, idx) => {
    activeOrderIndex.set(p.id, idx);
    if (!activeToolOrderIndex.has(p.tool)) {
      activeToolOrderIndex.set(p.tool, idx);
    }
  });

  const participantById = new Map<string, ParticipantConfig>();
  for (const p of meeting.participantHistory ?? []) {
    participantById.set(p.id, p);
  }
  for (const p of orderedActiveParticipants) {
    participantById.set(p.id, p);
  }
  const activeParticipantIds = new Set(orderedActiveParticipants.map((p) => p.id));

  const scrollToRound = (roundNo: number) => {
    if (window.matchMedia("(max-width: 1279px)").matches) setDetailsOpen(false);
    if (roundNo === latestRoundNo) setNewRound(null);
    setAnchorRoundNo(roundNo);
    document.getElementById(`meeting-round-${roundNo}`)
      ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  };

  const handleFollowUpOnly = (participantId: string) => {
    if (!activeParticipantIds.has(participantId)) return;
    setComposerTarget(composerTarget === participantId ? "__all__" : participantId);
    composerRef.current?.focus();
  };

  const handleLaunchGoal = async (goalText: string, attachments?: AttachmentUploadInput[]) => {
    const trimmed = goalText.trim();
    if (!meta?.isGitRepo) throw new Error(t("composer.goalNeedGitTooltip"));
    const defaults = await api.getDefaults();
    const current = useCrewStore.getState();
    if (
      current.meta?.cwd !== meta.cwd ||
      current.selected?.kind !== "meeting" ||
      current.selected.id !== meeting.meetingId
    ) {
      throw new Error("Meeting changed. Your goal is still saved as a draft.");
    }
    const roles =
      defaults.relayRoles ?? defaults.recommendedPreset?.relayRoles ?? RECOMMENDED_RELAY_ROLES;
    const installed = new Set(defaults.tools.filter((tool) => tool.installed).map((tool) => tool.tool));
    const missing = [...new Set(Object.values(roles).map((r) => r.tool)
      .filter((tool) => tool !== "mock" && !installed.has(tool)))];
    if (missing.length) {
      throw new Error("Choose installed agents in Settings → Default Models. Missing: " + missing.join(", ") + ".");
    }
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(2, 14);
    const words = trimmed
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 20)
      .replace(/-+$/, "");
    const taskName = words ? `goal-${words}-${stamp.slice(-6)}` : `goal-${stamp}`;
    const sheetDraft = {
      name: taskName,
      goal: trimmed,
      includeDesign: true,
      approveDesign: false,
      humanReview: false,
      maxRounds: 6,
      designer: formatWorkerSpec(roles.designer.tool, roles.designer.model ?? ""),
      builder: formatWorkerSpec(roles.builder.tool, roles.builder.model ?? ""),
      reviewer: formatWorkerSpec(roles.reviewer.tool, roles.reviewer.model ?? ""),
    };
    const res = await api.startRun({
      sheetDraft,
      ...(attachments?.length ? { attachments } : {}),
    });
    if (!("runId" in res)) throw new Error(t("composer.goalStartError"));
    const selected = useCrewStore.getState().selected;
    if (
      selected?.kind === "meeting" &&
      selected.id === meeting.meetingId &&
      useCrewStore.getState().meta?.cwd === meta.cwd
    ) {
      await Promise.allSettled([refreshLists(), selectItem({ kind: "run", id: res.runId })]);
    }
  };

  const resolveParticipantLabel = (id: string) => {
    if (id === "summary") return "Summary";
    const found = participantById.get(id);
    if (found) {
      return formatParticipantDisplayName(found, t("common.defaultModel"), meta?.defaultModels);
    }
    return id;
  };

  const copyText = (text: string) => {
    void navigator.clipboard.writeText(text).catch(() => {});
  };

  const handleQuoteText = (text: string) => {
    const quoted = text
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join("\n");
    setDraftInsert({ id: ++draftSeqRef.current, text: quoted });
  };

  const updateParticipantsSpecs = async (
    nextSpecs: string[],
    opts?: { swapFromId?: string; swapIndex?: number; removeId?: string },
  ) => {
    setActionError(null);
    setUpdatingParticipants(true);
    try {
      const res = await api.updateMeetingParticipants(meeting.meetingId, {
        participants: nextSpecs,
      });
      if (res.meeting) {
        patchMeetingState(res.meeting);
      }
      if (opts?.swapFromId && composerTarget === opts.swapFromId && opts.swapIndex !== undefined) {
        const replacementId = res.meeting.participants[opts.swapIndex]?.id;
        setComposerTarget(replacementId ?? "__all__");
      } else if (opts?.removeId && composerTarget === opts.removeId) {
        setComposerTarget("__all__");
      }
      void refreshMeetings();
      await refreshSelected();
    } catch (err) {
      const msg = formatApiError(err, t);
      setActionError(msg);
      throw err;
    } finally {
      setUpdatingParticipants(false);
    }
  };

  const handleAddParticipant = async (next: { tool: ToolName; model: string }) => {
    const currentSpecs = orderedActiveParticipants.map((p) => formatWorkerSpec(p.tool, p.model ?? ""));
    const candidateSpec = formatWorkerSpec(next.tool, next.model);
    if (currentSpecs.includes(candidateSpec)) {
      const msg = t("err.DUPLICATE_PARTICIPANT");
      setActionError(msg);
      throw new Error(msg);
    }
    await updateParticipantsSpecs([...currentSpecs, candidateSpec]);
  };

  const handleSwapParticipant = async (
    participantId: string,
    next: { tool: ToolName; model: string },
  ) => {
    const idx = orderedActiveParticipants.findIndex((p) => p.id === participantId);
    if (idx === -1) return;
    const candidateSpec = formatWorkerSpec(next.tool, next.model);
    const otherSpecs = orderedActiveParticipants
      .filter((_, i) => i !== idx)
      .map((p) => formatWorkerSpec(p.tool, p.model ?? ""));
    if (otherSpecs.includes(candidateSpec)) {
      const msg = t("err.DUPLICATE_PARTICIPANT");
      setActionError(msg);
      throw new Error(msg);
    }
    const nextSpecs = orderedActiveParticipants.map((p, i) =>
      i === idx ? candidateSpec : formatWorkerSpec(p.tool, p.model ?? ""),
    );
    await updateParticipantsSpecs(nextSpecs, { swapFromId: participantId, swapIndex: idx });
  };

  const handleRemoveParticipant = async (participantId: string) => {
    if (orderedActiveParticipants.length <= 1) return;
    const nextSpecs = orderedActiveParticipants
      .filter((p) => p.id !== participantId)
      .map((p) => formatWorkerSpec(p.tool, p.model ?? ""));
    await updateParticipantsSpecs(nextSpecs, { removeId: participantId });
  };

  const handleReorderParticipants = async (nextOrderIds: string[]) => {
    const serverIds = meeting.participants.map((p) => p.id);
    if (
      nextOrderIds.length !== serverIds.length ||
      nextOrderIds.every((id, i) => id === serverIds[i])
    ) {
      setPreviewOrder(null);
      return;
    }
    const byId = new Map(meeting.participants.map((p) => [p.id, p]));
    const nextSpecs = nextOrderIds
      .map((id) => byId.get(id))
      .filter((p): p is ParticipantConfig => Boolean(p))
      .map((p) => formatWorkerSpec(p.tool, p.model ?? ""));
    if (nextSpecs.length !== meeting.participants.length) {
      setPreviewOrder(null);
      return;
    }
    setOptimisticOrder(nextOrderIds);
    setPreviewOrder(null);
    try {
      await updateParticipantsSpecs(nextSpecs);
    } finally {
      setOptimisticOrder(null);
    }
  };

  const handleShiftParticipant = (participantId: string, delta: -1 | 1) => {
    const idx = orderedActiveParticipants.findIndex((p) => p.id === participantId);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= orderedActiveParticipants.length) return;
    const nextIds = reorderList(orderedActiveParticipants, idx, nextIdx).map((p) => p.id);
    void handleReorderParticipants(nextIds).catch(() => {});
  };

  const scrollToDecisionEditor = () => {
    setEditorOpen(true);
    window.requestAnimationFrame(() => {
      const section = decisionSectionRef.current;
      if (!section) return;
      section.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
      const ta = section.querySelector<HTMLTextAreaElement>("textarea");
      if (ta) {
        ta.focus({ preventScroll: true });
        const len = ta.value.length;
        ta.setSelectionRange(len, len);
      }
    });
  };

  const applyDecision = (incoming: DecisionDraft, replace = false) => {
    decision.apply(incoming, replace);
    setEditorOpen(true);
    setCommittedToast(null);
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    setDecisionFlash(true);
    flashTimerRef.current = window.setTimeout(() => setDecisionFlash(false), 1200);
    if (draftToastTimerRef.current !== null) window.clearTimeout(draftToastTimerRef.current);
    setDraftToast(true);
    draftToastTimerRef.current = window.setTimeout(() => setDraftToast(false), 6000);
  };

  const handleAdopt = async (targetId: string, roundNo: number, selectedText?: string) => {
    setActionError(null);
    try {
      const preview = await api.previewDecision(meeting.meetingId, { adopt: targetId, round: roundNo });
      const snippet = selectedText?.trim();
      const incoming = {
        title: preview.title,
        text: snippet || preview.rawContent || preview.content,
        sources: [{ id: targetId, round: roundNo }],
      };
      const existing = useDrafts.getState().decisions[draftKey];
      if (!snippet && (existing?.text.trim() || existing?.title.trim())) {
        setPending(incoming);
      } else {
        applyDecision(incoming);
      }
    } catch (err) {
      setActionError(formatApiError(err, t, "meeting.adoptFailed"));
    }
  };

  const undoDecision = undoLast && (() => {
    undoLast();
    setDraftToast(false);
  });
  const sourceLabels = draft.sources.map(({ id, round }) => `R${round} · ${resolveParticipantLabel(id)}`);
  const singleSource = draft.sources.length === 1 ? draft.sources[0] : null;

  const handleRetry = async () => {
    setActionError(null);
    setBusyAction(true);
    try {
      await api.retryMeeting(meeting.meetingId);
      await refreshMeetings();
      await refreshSelected();
    } catch (err) {
      setActionError(formatApiError(err, t, "meeting.retryFailed"));
    } finally {
      setBusyAction(false);
    }
  };

  const handleResummarize = async () => {
    setActionError(null);
    setBusyAction(true);
    try {
      await api.summarizeMeeting(meeting.meetingId, summarizerValue);
      await refreshMeetings();
      await refreshSelected();
    } catch (err) {
      setActionError(formatApiError(err, t, "meeting.resummarizeFailed"));
    } finally {
      setBusyAction(false);
    }
  };

  const summarizerChoices = [
    ...new Map(
      [meeting.summarizer, ...meeting.participants].map((item) => {
        const val = `${item.tool}${item.model ? `:${item.model}` : ""}`;
        return [
          val,
          {
            val,
            label: formatParticipantDisplayName(
              { id: val, tool: item.tool, model: item.model },
              t("common.defaultModel"),
              meta?.defaultModels,
            ),
          },
        ];
      }),
    ).values(),
  ];

  const fullLogPath = formatCrewLogPath(meta?.cwd, "meetings", meeting.meetingId);

  const handleCopyLogPath = async () => {
    try {
      await navigator.clipboard.writeText(fullLogPath);
      setCopiedLogs(true);
      window.setTimeout(() => setCopiedLogs(false), 1500);
    } catch {}
  };

  const expandedLevel = ((!sidebarOpen ? 1 : 0) + (!detailsOpen ? 1 : 0)) as 0 | 1 | 2;
  const contentContainerClass =
    expandedLevel === 2
      ? "w-full max-w-none space-y-6 px-6 pb-6 pt-2"
      : expandedLevel === 1
        ? "mx-auto w-full max-w-7xl space-y-6 px-6 pb-6 pt-2"
        : "mx-auto max-w-5xl space-y-6 px-5 pb-6 pt-2";

  const composerMaxWidth =
    expandedLevel === 2
      ? "w-full max-w-none px-6"
      : expandedLevel === 1
        ? "max-w-7xl px-6"
        : "max-w-5xl px-5";

  const summaryArticleClass =
    expandedLevel === 2
      ? "mx-auto w-full max-w-[815px] px-8 sm:px-14 transition-[max-width,padding] duration-200"
      : expandedLevel === 1
        ? "mx-auto w-full max-w-[750px] px-6 sm:px-12 transition-[max-width,padding] duration-200"
        : "mx-auto w-full max-w-[680px] px-5 sm:px-10 transition-[max-width,padding] duration-200";

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <WorkspaceTopbar
        title={meeting.title || meeting.meetingId}
        actions={
          <>
            <div
              role="group"
              aria-label={t("meeting.layoutGroupAria")}
              className="mr-0.5 inline-flex items-center gap-0.5 rounded-lg border border-border/75 bg-transparent p-0.5"
            >
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-pressed={layout === "grid"}
                    aria-label={t("meeting.gridAria")}
                    onClick={() => setLayout("grid")}
                    className={layout === "grid" ? "bg-foreground/[0.08] text-foreground" : undefined}
                  />
                }
              >
                <LayoutGridIcon className="size-[17px]" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{t("meeting.gridTooltip")}</TooltipPopup>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-pressed={layout === "columns"}
                    aria-label={t("meeting.columnsAria")}
                    onClick={() => setLayout("columns")}
                    className={layout === "columns" ? "bg-foreground/[0.08] text-foreground" : undefined}
                  />
                }
              >
                <Columns3Icon className="size-[17px]" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{t("meeting.columnsTooltip")}</TooltipPopup>
            </Tooltip>

            </div>

            {canRetryLatest ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon"
                      variant="ghost-muted"
                      aria-label={t("meeting.retryAria")}
                      disabled={busyAction}
                      onClick={() => void handleRetry()}
                    />
                  }
                >
                  <RotateCcwIcon className="size-[17px]" />
                </TooltipTrigger>
                <TooltipPopup side="bottom">{t("meeting.retryTooltip")}</TooltipPopup>
              </Tooltip>
            ) : null}

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon"
                    variant="ghost-muted"
                    aria-label={t("meeting.decisionsAria")}
                    onClick={() => setDecisionsDialogOpen(true)}
                  />
                }
              >
                <BookOpenIcon className="size-[17px]" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{t("meeting.decisionsTooltip")}</TooltipPopup>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon"
                    variant="ghost-muted"
                    aria-label={t("meeting.detailsAria")}
                    onClick={() => setDetailsOpen(!detailsOpen)}
                    className={detailsOpen ? "bg-foreground/[0.08] text-foreground" : undefined}
                  />
                }
              >
                <PanelRightIcon className="size-[17px]" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{t("meeting.detailsTooltip")}</TooltipPopup>
            </Tooltip>
          </>
        }
      />

      {/* Main Split: Center Continuous Conversation Stream + Optional Floating Details Card */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <ScrollArea className="flex-1 bg-background">
            <div ref={streamRef} className={contentContainerClass}>
              {actionError ? (
                <Alert variant="error">
                  <AlertDescription>{actionError}</AlertDescription>
                </Alert>
              ) : null}

              {/* Chronological Multi-Round Stream */}
              {meeting.rounds.map((round) => {
                const questionText = roundQuestions[round.n] ?? "";
                const answered = round.to.filter((id) => round.answers[id]?.status === "ok").length;
                const partial = round.status !== "running" && answered < round.to.length;
                const missingSummary = round.status === "done" && !round.noSummary && round.summary?.status !== "ok";
                const answersMap = roundAnswers[round.n] ?? {};
                const summaryText = roundSummaries[round.n] ?? null;
                const summaryOpen = !collapsedSummaries[round.n];
                const isLatestRound = round.n === latestRoundNo;
                const resolveOrderRank = (id: string): number | undefined => {
                  const direct = activeOrderIndex.get(id);
                  if (direct !== undefined) return direct;
                  const metaParticipant = participantById.get(id);
                  const tool = metaParticipant?.tool ?? inferToolFromId(id);
                  return activeToolOrderIndex.get(tool);
                };
                const roundParticipants = [...round.to]
                  .sort((a, b) => {
                    const ia = resolveOrderRank(a);
                    const ib = resolveOrderRank(b);
                    if (ia !== undefined && ib !== undefined && ia !== ib) return ia - ib;
                    if (ia !== undefined && ib === undefined) return -1;
                    if (ib !== undefined && ia === undefined) return 1;
                    return round.to.indexOf(a) - round.to.indexOf(b);
                  })
                  .map(
                    (id) =>
                      participantById.get(id) ?? {
                        id,
                        tool: inferToolFromId(id),
                        model: null,
                      },
                  );

                return (
                  <section
                    key={round.n}
                    id={`meeting-round-${round.n}`}
                    data-meeting-round={round.n}
                    className="scroll-mt-4 space-y-4"
                  >
                    {/* Round divider, then the question as a right-aligned chat bubble */}
                    <div
                      role="separator"
                      aria-label={t("meeting.roundN", { n: round.n })}
                      className="flex items-center gap-3 pt-1 text-[11.5px] font-medium text-muted-foreground"
                    >
                      <span className="h-px flex-1 bg-border/70" />
                      <span>{t("meeting.roundN", { n: round.n })}</span>
                      {partial ? (
                        <span className="text-warning-foreground" data-round-partial>
                          {answered} of {round.to.length} replied
                        </span>
                      ) : missingSummary ? (
                        <span className="text-warning-foreground">Summary unavailable</span>
                      ) : null}
                      <span className="h-px flex-1 bg-border/70" />
                    </div>
                    <div className="flex flex-col items-end gap-1.5">
                      {round.attachments && round.attachments.length > 0 ? (
                        <div
                          data-round-attachments={round.n}
                          className="flex max-w-[82%] flex-wrap justify-end gap-2"
                        >
                          {round.attachments.map((att) => {
                            const url = api.meetingAttachmentUrl(meeting.meetingId, att.path);
                            const sizeLabel = formatAttachmentSize(att.size);
                            if (att.kind === "image") {
                              return (
                                <button
                                  key={att.path}
                                  type="button"
                                  title={t("attach.previewImageTooltip")}
                                  onClick={() => {
                                    setImageZoom(1);
                                    setImageModal({ title: att.name, url });
                                  }}
                                  className="group relative overflow-hidden rounded-xl border border-border/80 bg-card transition-colors hover:border-foreground/30"
                                >
                                  <img
                                    src={url}
                                    alt={att.name}
                                    className="h-24 max-w-[180px] cursor-pointer object-cover"
                                  />
                                  <span className="block max-w-[180px] truncate px-2 py-1 text-left text-[11px] text-muted-foreground">
                                    {att.name}
                                  </span>
                                </button>
                              );
                            }
                            return (
                              <a
                                key={att.path}
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                                title={att.sourcePath || t("attach.openFileTooltip")}
                                className="inline-flex max-w-[260px] items-center gap-2 rounded-xl border border-border/80 bg-card px-2.5 py-1.5 text-xs text-foreground transition-colors hover:border-foreground/30 hover:bg-accent"
                              >
                                <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                <span className="truncate font-medium">{att.name}</span>
                                {sizeLabel ? (
                                  <span className="shrink-0 text-[11px] text-muted-foreground">
                                    {sizeLabel}
                                  </span>
                                ) : null}
                              </a>
                            );
                          })}
                        </div>
                      ) : null}

                      <ContextMenu
                        onOpenChange={(open) => {
                          if (open) {
                            const bubble = document.getElementById(`meeting-q-${round.n}`);
                            setCtxTextSelection(getSelectedTextInElement(bubble));
                          }
                        }}
                      >
                        <ContextMenuTrigger
                          render={
                            <div
                              id={`meeting-q-${round.n}`}
                              className="max-w-[82%] rounded-2xl bg-[var(--message-surface)] px-4 py-2.5 text-sm text-foreground"
                            />
                          }
                        >
                          <MarkdownView content={questionText} />
                        </ContextMenuTrigger>
                        <ContextMenuPopup>
                          {ctxTextSelection ? (
                            <>
                              <ContextMenuItem onClick={() => copyText(ctxTextSelection)}>
                                <CopyIcon />
                                <span>{t("ctx.copySelection")}</span>
                              </ContextMenuItem>
                              <ContextMenuSeparator />
                            </>
                          ) : null}
                          <ContextMenuItem onClick={() => copyText(questionText)}>
                            <CopyIcon />
                            <span>{t("ctx.copyQuestion")}</span>
                          </ContextMenuItem>
                          <ContextMenuItem onClick={() => handleQuoteText(questionText)}>
                            <CornerDownRightIcon />
                            <span>{t("ctx.quoteInFollowUp")}</span>
                          </ContextMenuItem>
                        </ContextMenuPopup>
                      </ContextMenu>
                    </div>

                    {/* Participant Panes (smooth FLIP reorder synced live with composer chips) */}
                    <AnimatedRoundPanes
                      round={round}
                      roundParticipants={roundParticipants}
                      answersMap={answersMap}
                      layout={layout}
                      expandedLevel={expandedLevel}
                      isRunning={isRunning}
                      updatingParticipants={updatingParticipants}
                      activeParticipantIds={activeParticipantIds}
                      activeOrderIndex={activeOrderIndex}
                      activeCount={orderedActiveParticipants.length}
                      composerTarget={composerTarget}
                      onFollowUpOnly={handleFollowUpOnly}
                      onAdopt={(id, selectedText) => void handleAdopt(id, round.n, selectedText)}
                      onSwitchModel={(member) => setModelModal({ mode: "swap", participant: member })}
                      onRemoveParticipant={(id) => void handleRemoveParticipant(id)}
                      onMoveEarlier={(id) => handleShiftParticipant(id, -1)}
                      onMoveLater={(id) => handleShiftParticipant(id, 1)}
                    />

                    {/* Round Summary — centered editorial article layout with responsive side margins */}
                    <Collapsible
                      open={summaryOpen}
                      onOpenChange={(o) =>
                        setCollapsedSummaries((prev) => ({ ...prev, [round.n]: !o }))
                      }
                    >
                      <div className="border-t border-border/60 pt-5 pb-3">
                        <div data-round-summary-article className={summaryArticleClass}>
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
                          <CollapsibleTrigger className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
                            {summaryOpen ? (
                              <ChevronDownIcon className="size-3.5" />
                            ) : (
                              <ChevronRightIcon className="size-3.5" />
                            )}
                            <span>{t("meeting.roundSummaryTitle", { n: round.n })}</span>
                            {round.summary ? (
                              <span
                                className={cn(
                                  "ml-1",
                                  round.summary.status === "ok"
                                    ? "text-success-foreground"
                                    : "text-warning-foreground",
                                )}
                              >
                                ·{" "}
                                {round.summary.status === "ok"
                                  ? formatParticipantDisplayName(
                                      {
                                        id: round.summary.by.tool,
                                        tool: round.summary.by.tool,
                                        model: round.summary.by.model,
                                      },
                                      t("common.defaultModel"),
                                      meta?.defaultModels,
                                    )
                                  : round.summary.status}
                              </span>
                            ) : round.noSummary ? (
                              <span>{t("meeting.summarySkipped")}</span>
                            ) : null}
                          </CollapsibleTrigger>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {round.summary?.status === "ok" && summaryText ? (
                              (() => {
                                const hasSumSel = summarySelection?.roundNo === round.n;
                                return (
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant={hasSumSel ? "default" : "outline"}
                                    disabled={isRunning}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => {
                                      const liveSel =
                                        extractSelectedTextInContainer(
                                          document.getElementById(`meeting-sum-${round.n}`),
                                        ) || (hasSumSel ? summarySelection.text : "");
                                      void handleAdopt(
                                        "summary",
                                        round.n,
                                        liveSel || undefined,
                                      );
                                      if (liveSel) {
                                        setSummarySelection(null);
                                        window.getSelection()?.removeAllRanges();
                                      }
                                    }}
                                  >
                                    <BookCheckIcon className="size-3.5" />
                                    <span>
                                      {hasSumSel
                                        ? t("pane.adoptSelection")
                                        : t("meeting.adoptSummary")}
                                    </span>
                                  </Button>
                                );
                              })()
                            ) : null}

                            {isLatestRound &&
                            round.to.some((id) => round.answers[id]?.status === "ok") ? (
                              <>
                                <Select
                                  value={summarizerValue}
                                  onValueChange={(v) => v && setSummarizerValue(v)}
                                >
                                  <SelectTrigger
                                    variant="ghost"
                                    size="xs"
                                    className="min-w-0 px-2 text-xs"
                                  >
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectPopup>
                                    {summarizerChoices.map((c) => (
                                      <SelectItem key={c.val} value={c.val}>
                                        {c.label}
                                      </SelectItem>
                                    ))}
                                  </SelectPopup>
                                </Select>
                                <Button
                                  size="xs"
                                  variant="ghost-muted"
                                  disabled={isRunning || busyAction || isInterrupted}
                                  onClick={() => void handleResummarize()}
                                >
                                  <RefreshCwIcon />
                                  <span>{t("meeting.resummarize")}</span>
                                </Button>
                              </>
                            ) : null}
                          </div>
                        </div>

                        <CollapsiblePanel>
                          <ContextMenu
                            onOpenChange={(open) => {
                              if (open) {
                                const el = document.getElementById(`meeting-sum-${round.n}`);
                                setCtxTextSelection(getSelectedTextInElement(el));
                              }
                            }}
                          >
                            <ContextMenuTrigger
                              render={
                                <div
                                  id={`meeting-sum-${round.n}`}
                                  data-summary-round={round.n}
                                  className="select-text cursor-text pt-1.5"
                                />
                              }
                            >
                              {summaryText ? (
                                <>
                                  {round.summaryRetryError?.error ? (
                                    <Alert variant="warning" className="mb-3">
                                      <AlertDescription>
                                        {t("meeting.summaryIncomplete", {
                                          error: round.summaryRetryError.error,
                                        })}
                                      </AlertDescription>
                                    </Alert>
                                  ) : null}
                                  <MarkdownView content={summaryText} variant="reader" />
                                </>
                              ) : round.summary?.error ? (
                                <Alert variant="warning">
                                  <AlertDescription>
                                    {t("meeting.summaryIncomplete", { error: round.summary.error })}
                                  </AlertDescription>
                                </Alert>
                              ) : (
                                <p className="text-sm text-muted-foreground">
                                  {round.status === "running"
                                    ? t("meeting.summaryWaiting")
                                    : t("meeting.summaryNone")}
                                </p>
                              )}
                            </ContextMenuTrigger>
                            <ContextMenuPopup>
                              {ctxTextSelection ? (
                                <>
                                  <ContextMenuItem onClick={() => copyText(ctxTextSelection)}>
                                    <CopyIcon />
                                    <span>{t("ctx.copySelection")}</span>
                                  </ContextMenuItem>
                                  <ContextMenuItem
                                    disabled={
                                      isRunning || round.summary?.status !== "ok" || !summaryText
                                    }
                                    onClick={() => {
                                      void handleAdopt("summary", round.n, ctxTextSelection);
                                      setSummarySelection(null);
                                      window.getSelection()?.removeAllRanges();
                                    }}
                                  >
                                    <BookCheckIcon />
                                    <span>{t("ctx.adoptSelection")}</span>
                                  </ContextMenuItem>
                                  <ContextMenuSeparator />
                                </>
                              ) : null}
                              <ContextMenuItem
                                disabled={!summaryText}
                                onClick={() => summaryText && copyText(summaryText)}
                              >
                                <CopyIcon />
                                <span>{t("ctx.copySummary")}</span>
                              </ContextMenuItem>
                              <ContextMenuItem
                                disabled={isRunning || round.summary?.status !== "ok" || !summaryText}
                                onClick={() => void handleAdopt("summary", round.n)}
                              >
                                <BookCheckIcon />
                                <span>{t("ctx.adoptSummary")}</span>
                              </ContextMenuItem>
                              {isLatestRound ? (
                                <>
                                  <ContextMenuSeparator />
                                  <ContextMenuItem
                                    disabled={isRunning || busyAction || isInterrupted}
                                    onClick={() => void handleResummarize()}
                                  >
                                    <RefreshCwIcon />
                                    <span>{t("ctx.resummarize")}</span>
                                  </ContextMenuItem>
                                </>
                              ) : null}
                              </ContextMenuPopup>
                            </ContextMenu>
                          </CollapsiblePanel>
                        </div>
                      </div>
                    </Collapsible>
                  </section>
                );
              })}

              {/* Collapsible Decision Editor */}
              <DecisionEditor
                open={editorOpen}
                onOpenChange={setEditorOpen}
                hasAnyAnswer={hasAnyAnswer}
                meetingId={meeting.meetingId}
                title={draft.title}
                text={draft.text}
                adoptedFrom={singleSource?.id ?? null}
                adoptedFromLabel={sourceLabels.join(", ")}
                adoptedRound={singleSource?.round ?? null}
                sourcesNote={sourceLabels.length > 1 ? sourceLabels.join(", ") : undefined}
                decisionBlocks={decisionBlocks}
                disabled={isRunning}
                sectionRef={decisionSectionRef}
                highlighted={decisionFlash}
                onTitleChange={(title) => decision.edit({ title })}
                onTextChange={(text) => decision.edit(text ? { text } : { text, sources: [] })}
                onUndo={undoDecision}
                onClear={() => {
                  decision.clear();
                  setDraftToast(false);
                }}
                onCommitted={async (res) => {
                  decision.clear();
                  setDraftToast(false);
                  setEditorOpen(false);
                  if (toastTimerRef.current !== null) {
                    window.clearTimeout(toastTimerRef.current);
                  }
                  setCommittedToast({ id: res.id ?? "DECISIONS.md" });
                  toastTimerRef.current = window.setTimeout(() => {
                    setCommittedToast(null);
                    toastTimerRef.current = null;
                  }, 8000);
                  await refreshMeetings();
                  await refreshSelected();
                }}
                onRunDecision={meta?.isGitRepo ? openNewRelayFromDecision : undefined}
              />
            </div>
          </ScrollArea>

          {newRound !== null ? (
            <Button
              className="mx-auto mb-2 shrink-0"
              variant="outline"
              size="xs"
              onClick={() => scrollToRound(newRound)}
            >
              New round · R{newRound} ↓
            </Button>
          ) : null}

          {/* Keep the reader in place when adding an excerpt. */}
          {draftToast && !committedToast ? (
            <div className={cn("mx-auto w-full shrink-0 pt-1", composerMaxWidth)}>
              <div
                data-decision-draft-toast
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2 text-xs text-foreground shadow-xs"
              >
                <div className="flex items-center gap-2 font-medium">
                  <BookCheckIcon className="size-4 shrink-0 text-success-foreground" />
                  <span role="status">Added to your decision draft</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {undoDecision ? (
                    <Button type="button" size="xs" variant="ghost-muted" onClick={undoDecision}>Undo</Button>
                  ) : null}
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-testid="decision-draft-jump-btn"
                    onClick={() => {
                      setDraftToast(false);
                      scrollToDecisionEditor();
                    }}
                  >
                    {t("decision.goToDraftBtn")}
                  </Button>
                  <button
                    type="button"
                    aria-label={t("common.close")}
                    onClick={() => setDraftToast(false)}
                    className="cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {/* Non-occluded Decision Saved Toast Banner safely above Composer */}
          {committedToast ? (
            (() => {
              const matchedDecision = decisionBlocks.find(
                (entry) => entry.record.id === committedToast.id,
              );
              return (
                <div className={cn("mx-auto w-full shrink-0 pt-1", composerMaxWidth)}>
                  <div
                    data-decision-toast
                    className="flex items-center justify-between gap-2 rounded-xl border border-success/40 bg-success-surface px-3.5 py-2 text-xs text-success-foreground"
                  >
                    <div className="flex items-center gap-2 font-medium">
                      <CheckCircle2Icon className="size-4 shrink-0" />
                      <span>{t("decision.toastSaved", { id: committedToast.id })}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {matchedDecision && meta?.isGitRepo ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          data-decision-toast-run-btn={matchedDecision.record.id}
                          onClick={() => {
                            setCommittedToast(null);
                            openNewRelayFromDecision(matchedDecision);
                          }}
                        >
                          <GitCompareArrowsIcon className="size-3.5" />
                          <span>{t("decision.runAsRelayBtn")}</span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => setDecisionsDialogOpen(true)}
                      >
                        {t("decision.viewDecisionsBtn")}
                      </Button>
                      <button
                        type="button"
                        aria-label={t("common.close")}
                        onClick={() => setCommittedToast(null)}
                        className="cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()
          ) : null}

          {/* Floating Bottom Composer */}
          <MeetingComposer
            meetingId={meeting.meetingId}
            participants={orderedActiveParticipants}
            installedTools={installedTools}
            target={composerTarget}
            onTargetChange={setComposerTarget}
            draftInsert={draftInsert}
            textareaRef={composerRef}
            activeJobId={activeJobId}
            isRunning={isRunning}
            isInterrupted={isInterrupted}
            updatingParticipants={updatingParticipants}
            expandedLevel={expandedLevel}
            onAddParticipant={handleAddParticipant}
            onSwapParticipant={handleSwapParticipant}
            onRemoveParticipant={handleRemoveParticipant}
            onPreviewOrderChange={setPreviewOrder}
            onReorderParticipants={handleReorderParticipants}
            canLaunchGoal={Boolean(meta?.isGitRepo)}
            onLaunchGoal={handleLaunchGoal}
            onSend={async (payload) => {
              const currentSelected = useCrewStore.getState().selected;
              if (
                currentSelected?.kind !== "meeting" ||
                currentSelected.id !== meeting.meetingId ||
                useCrewStore.getState().meta?.cwd !== meta?.cwd
              ) {
                throw new Error("Meeting changed. Your draft is still available.");
              }
              ownFollowUp.current = true;
              try {
                await api.askFollowUp(meeting.meetingId, payload);
              } catch (error) {
                ownFollowUp.current = false;
                throw error;
              }
              // Refresh errors must not invite a second send after the server accepted the first.
              void Promise.allSettled([refreshMeetings(), refreshSelected()]);
            }}
            onCancel={cancelJob}
          />
        </div>

        {/* Floating Right Details Card */}
        {detailsOpen ? (
          <FloatingDetailsCard>
            {/* Header: clean title + summary counts */}
            <div className="px-4 pt-3.5 pb-3">
              <h2
                className="line-clamp-3 text-[14.5px] leading-snug font-semibold text-foreground"
                title={meeting.title}
              >
                {meeting.title}
              </h2>

              <p className="mt-2 text-[12px] text-muted-foreground tabular-nums">
                {[
                  orderedActiveParticipants.length === 1
                    ? t("meeting.modelCountOne")
                    : t("meeting.modelCountMany", { count: orderedActiveParticipants.length }),
                  meeting.rounds.length === 1
                    ? t("sidebar.roundCountOne")
                    : t("sidebar.roundCountMany", { count: meeting.rounds.length }),
                  meeting.decisions.length === 1
                    ? t("sidebar.decisionCountOne")
                    : t("sidebar.decisionCountMany", { count: meeting.decisions.length }),
                ].join(" · ")}
              </p>
            </div>

            {/* Rounds: jump list with per-round visual completion status */}
            {meeting.rounds.length > 1 ? (
              <DetailsSection title={t("meeting.detailsRoundsJump")}>
                {meeting.rounds.map((r) => {
                  const questionText = (roundQuestions[r.n] ?? "").trim();
                  const questionLine =
                    questionText.split("\n").find((line) => line.trim())?.trim() ??
                    t("meeting.detailsRoundFallback", { n: r.n });
                  const roundRunning = r.status === "running";
                  const roundAnswered = r.to.filter((id) => r.answers[id]?.status === "ok").length;
                  const roundTotal = r.to.length;
                  const roundOk = r.status === "done" && roundAnswered === roundTotal && (r.noSummary || r.summary?.status === "ok");
                  return (
                    <DetailsRow
                      key={r.n}
                      active={anchorRoundNo === r.n}
                      title={questionText || undefined}
                      icon={
                        roundRunning ? (
                          <Spinner size="xs" />
                        ) : roundOk ? (
                          <CheckCircle2Icon className="size-3.5 text-success-foreground" />
                        ) : (
                          <AlertCircleIcon className="size-3.5 text-destructive-foreground" />
                        )
                      }
                      label={
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[11px] font-semibold text-foreground/85 tabular-nums">
                            R{r.n}
                          </span>
                          <span className="truncate">{questionLine}</span>
                        </span>
                      }
                      trailing={
                        <span className={cn("tabular-nums text-[12px]", !roundRunning && !roundOk ? "text-warning-foreground" : "text-muted-foreground")}>
                          {roundAnswered}/{roundTotal}
                        </span>
                      }
                      onClick={() => scrollToRound(r.n)}
                    />
                  );
                })}
              </DetailsSection>
            ) : null}

            {/* Committed Decisions in this meeting: hover row to launch as Relay */}
            {decisionBlocks.length > 0 ? (
              <DetailsSection
                title={t("decision.inspectorHeading", { count: decisionBlocks.length })}
              >
                {decisionBlocks.map((entry) => (
                  <div
                    key={entry.record.id}
                    data-inspector-decision={entry.record.id}
                    className="group relative flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors hover:bg-accent"
                  >
                    <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[11px] font-semibold text-foreground/85 tabular-nums">
                      {entry.record.id}
                    </span>
                    <span
                      className="min-w-0 flex-1 truncate text-foreground/90"
                      title={entry.record.title}
                    >
                      {entry.record.title}
                    </span>
                    {meta?.isGitRepo ? (
                      <div className="pointer-events-none shrink-0 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          data-inspector-decision-run-btn={entry.record.id}
                          title={t("decision.runAsRelayTooltip")}
                          onClick={() => openNewRelayFromDecision(entry)}
                          className="h-6 px-2 text-[11px]"
                        >
                          <GitCompareArrowsIcon className="size-3" />
                          <span>{t("decision.runAsRelayBtn")}</span>
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </DetailsSection>
            ) : null}

            {/* Footer: project files */}
            <div className="flex items-center gap-1 border-t border-border/65 px-2 py-2">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="flex-1 justify-start text-muted-foreground"
                onClick={() => setDecisionsDialogOpen(true)}
              >
                <BookOpenIcon className="size-3.5" />
                <span>{t("meeting.detailsDecisionsLink", { count: meeting.decisions.length })}</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="flex-1 justify-start text-muted-foreground"
                title={fullLogPath}
                onClick={() => void handleCopyLogPath()}
              >
                {copiedLogs ? (
                  <CheckIcon className="size-3.5 text-success-foreground" />
                ) : (
                  <FolderOpenIcon className="size-3.5" />
                )}
                <span>{copiedLogs ? t("common.copied") : t("meeting.detailsCopyLogs")}</span>
              </Button>
            </div>
          </FloatingDetailsCard>
        ) : null}
      </div>

      <Dialog open={Boolean(pending)} onOpenChange={(open) => !open && setPending(null)}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>How should we update your decision draft?</DialogTitle>
            <DialogDescription>
              Append keeps what you wrote. Replace starts a new draft with the selected text.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost-muted" onClick={() => setPending(null)}>{t("common.cancel")}</Button>
            <Button variant="outline" onClick={() => pending && applyDecision(pending, true)}>Replace</Button>
            <Button onClick={() => pending && applyDecision(pending)}>Append</Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Add / Swap Participant Model Modal */}
      <Dialog open={Boolean(modelModal)} onOpenChange={(o) => !o && setModelModal(null)}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {modelModal?.mode === "swap"
                ? t("meeting.switchModelTitle", { id: modelModal.participant.id })
                : t("meeting.addModelTitle")}
            </DialogTitle>
            {modelModal?.mode === "swap" ? (
              <DialogDescription>{t("meeting.switchModelDesc")}</DialogDescription>
            ) : null}
          </DialogHeader>
          <DialogPanel className="pt-2">
            {modelModal ? (
              <ModelPickerPopover
                mode={modelModal.mode}
                currentParticipant={modelModal.mode === "swap" ? modelModal.participant : undefined}
                existingParticipants={meeting.participants}
                installedTools={installedTools}
                onSelect={(next) => {
                  const targetModal = modelModal;
                  setModelModal(null);
                  if (targetModal.mode === "add") {
                    void handleAddParticipant(next).catch(() => {});
                  } else {
                    void handleSwapParticipant(targetModal.participant.id, next).catch(() => {});
                  }
                }}
                onCancel={() => setModelModal(null)}
              />
            ) : null}
          </DialogPanel>
        </DialogPopup>
      </Dialog>

      {/* Attachment Image Zoom Lightbox */}
      <Dialog open={Boolean(imageModal)} onOpenChange={(o) => !o && setImageModal(null)}>
        <DialogPopup variant="media" className="max-w-[92vw]">
          <div className="flex flex-col items-center gap-3">
            <div className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5 text-xs">
              <span className="font-mono font-medium">{imageModal?.title}</span>
              <Button
                size="icon-micro"
                variant="ghost"
                aria-label={t("relay.zoomOutAria")}
                onClick={() => setImageZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
              >
                <ZoomOutIcon />
              </Button>
              <span>{Math.round(imageZoom * 100)}%</span>
              <Button
                size="icon-micro"
                variant="ghost"
                aria-label={t("relay.zoomInAria")}
                onClick={() => setImageZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
              >
                <ZoomInIcon />
              </Button>
              <Button size="micro" variant="outline" onClick={() => setImageZoom(1)}>
                1:1
              </Button>
            </div>
            <div className="max-h-[80vh] max-w-[88vw] overflow-auto rounded-md border border-border bg-card p-2">
              {imageModal ? (
                <img
                  src={imageModal.url}
                  alt={imageModal.title}
                  style={{ width: `${imageZoom * 100}%`, maxWidth: "none" }}
                />
              ) : null}
            </div>
          </div>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
