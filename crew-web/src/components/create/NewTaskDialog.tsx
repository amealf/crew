import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  BookCheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeIcon,
  FileTextIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GitCompareArrowsIcon,
  GripVerticalIcon,
  MessagesSquareIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  TargetIcon,
  XIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "~/components/ui/collapsible";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { AttachmentControls, AttachmentDraftChips } from "~/components/common/AttachmentStrip";
import type { ParticipantDraftRow } from "~/components/common/ParticipantListEditor";
import { ProviderIcon } from "~/components/common/ProviderIcon";
import { WorkerModelPicker } from "~/components/common/WorkerModelPicker";
import { ModelPickerPopover } from "~/components/meeting/ModelPickerPopover";
import { useI18n } from "~/i18n";
import { formatApiError } from "~/i18n/formatters";
import {
  MAX_ATTACHMENTS,
  extractClipboardFiles,
  readFilesAsAttachmentDrafts,
  serializeAttachmentDrafts,
} from "~/lib/attachments";
import {
  RECOMMENDED_RELAY_MAX_ROUNDS,
  RECOMMENDED_RELAY_ROLES,
  computeDropIndex,
  formatParticipantDisplayName,
  formatWorkerSpec,
  isValidAgyModel,
  reorderList,
} from "~/lib/models";
import {
  RELAY_ROLE_FOCUS_IDS,
  RELAY_TEAM_PRESET_IDS,
  getRoleFocusPrompt,
  getTeamPresetRoleDefaults,
  inferTeamPresetFromFocuses,
  isDefaultRolePrompt,
  isKnownTeamPreset,
  normalizeRoleFocus,
  type RelayRoleFocusId,
  type RelayRoleSlot,
  type RelayTeamPresetId,
} from "~/lib/relay-roles";
import { resolveInitialParticipants } from "~/lib/initialParticipants";
import { cn } from "~/lib/utils";
import { ApiError, api } from "~/runtime/api";
import { useCrewStore } from "~/runtime/store";
import type {
  AttachmentDraft,
  DefaultsInfo,
  DryRunResult,
  ParticipantConfig,
  TaskListItem,
  TaskRoleConfig,
  ToolName,
} from "~/types/crew";

interface RoleSelection {
  tool: ToolName;
  model: string;
  focus: RelayRoleFocusId;
  prompt: string;
}

interface GitRecoveryState {
  code: "DIRTY_WORKTREE" | "NO_INITIAL_COMMIT";
  files: string[];
  crewFiles: string[];
  userFiles: string[];
}

function autoTaskSlug(goal: string): string {
  const words = goal
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T]/g, "")
    .slice(2, 14);
  return words ? `${words}-${stamp.slice(-6)}` : `relay-${stamp}`;
}

// A folder change refreshes defaults, but must not overwrite a choice made in this dialog.
function useDraftChoice<T>(initial: T, hasEdits: React.RefObject<boolean>) {
  const [value, setValue] = useState(initial);
  const edited = useRef(false);
  const choose = (next: React.SetStateAction<T>) => {
    edited.current = true;
    hasEdits.current = true;
    setValue(next);
  };
  const load = (next: T, reset = false) => {
    if (reset) edited.current = false;
    if (!edited.current) setValue(next);
  };
  return [value, choose, load] as const;
}

export function NewTaskDialog({
  open,
  onOpenChange,
  handoffMeetingId,
}: {
  open: boolean;
  handoffMeetingId?: string | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { locale, t } = useI18n();
  const {
    meta,
    newDialogInitialKind,
    newDialogDraft,
    onboardingOpen,
    projectDialogOpen,
    setProjectDialogOpen,
    refreshMeetings,
    refreshLists,
    refreshMeta,
    selectItem,
  } = useCrewStore(
    useShallow((s) => ({
      meta: s.meta,
      onboardingOpen: s.onboardingOpen,
      projectDialogOpen: s.projectDialogOpen,
      setProjectDialogOpen: s.setProjectDialogOpen,
      newDialogInitialKind: s.newDialogInitialKind,
      newDialogDraft: s.newDialogDraft,
      refreshMeetings: s.refreshMeetings,
      refreshLists: s.refreshLists,
      refreshMeta: s.refreshMeta,
      selectItem: s.selectItem,
    })),
  );
  const [kind, setKind] = useState<"meeting" | "run">(newDialogInitialKind);
  const hasProject = Boolean(meta?.hasProject && meta.cwd);
  const folderButtonRef = useRef<HTMLButtonElement>(null);
  const handledHandoff = useRef<string | null>(null);
  const hasEdits = useRef(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rowSeqRef = useRef(0);
  const nextRowKey = () => `p-${++rowSeqRef.current}`;

  // Shared defaults
  const [defaults, setDefaults] = useState<DefaultsInfo | null>(null);

  // Meeting state
  const [participants, setParticipants, loadParticipants] = useDraftChoice<ParticipantDraftRow[]>([], hasEdits);
  const [question, setQuestion] = useState("");
  const [meetingAttachments, setMeetingAttachments] = useState<AttachmentDraft[]>([]);
  const [meetingDragOver, setMeetingDragOver] = useState(false);
  const [openSwapKey, setOpenSwapKey] = useState<string | null>(null);
  const [addModelOpen, setAddModelOpen] = useState(false);
  const [dragChipKey, setDragChipKey] = useState<string | null>(null);
  const [chipDropIndicator, setChipDropIndicator] = useState<{
    key: string;
    edge: "before" | "after";
  } | null>(null);

  // One-step Relay state
  const initialFullstack = getTeamPresetRoleDefaults("fullstack", locale);
  const [tasks, setTasks] = useState<TaskListItem[]>([]);
  const [presetKey, setPresetKey] = useState<string>("__custom__");
  const [decisionSource, setDecisionSource] = useState<{ id: string; title: string } | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [relayName, setRelayName] = useState("");
  const [relayGoal, setRelayGoal] = useState("");
  const [relayAttachments, setRelayAttachments] = useState<AttachmentDraft[]>([]);
  const [relayDragOver, setRelayDragOver] = useState(false);
  const [includeDesign, setIncludeDesign, loadDesign] = useDraftChoice(true, hasEdits);
  const [approveDesign, setApproveDesign, loadApproval] = useDraftChoice(true, hasEdits);
  const [humanReview, setHumanReview, loadReview] = useDraftChoice(true, hasEdits);
  const [maxRounds, setMaxRounds, loadRounds] = useDraftChoice(String(RECOMMENDED_RELAY_MAX_ROUNDS), hasEdits);
  const [designerRole, setDesignerRole, loadDesigner] = useDraftChoice<RoleSelection>({
    ...RECOMMENDED_RELAY_ROLES.designer,
    ...initialFullstack.designer,
  }, hasEdits);
  const [builderRole, setBuilderRole, loadBuilder] = useDraftChoice<RoleSelection>({
    ...RECOMMENDED_RELAY_ROLES.builder,
    ...initialFullstack.builder,
  }, hasEdits);
  const [reviewerRole, setReviewerRole, loadReviewer] = useDraftChoice<RoleSelection>({
    ...RECOMMENDED_RELAY_ROLES.reviewer,
    ...initialFullstack.reviewer,
  }, hasEdits);
  const [expandedPrompts, setExpandedPrompts] = useState<Partial<Record<RelayRoleSlot, boolean>>>({});
  const [checkCmds, setCheckCmds, loadChecks] = useDraftChoice("", hasEdits);
  const [dryRunResult, setDryRunResult] = useState<DryRunResult | null>(null);
  const [gitRecovery, setGitRecovery] = useState<GitRecoveryState | null>(null);

  const resolveInitialMeetingParticipants = (defRes: DefaultsInfo) => {
    const lastMeeting = defRes.lastUsed?.meeting;
    const meetingYamlMs = defRes.projectConfigMtimes?.meetingYamlMs ?? null;
    const useLastMeeting = Boolean(
      lastMeeting?.participants?.length &&
        (meetingYamlMs === null ||
          (lastMeeting.updatedAtMs !== null && lastMeeting.updatedAtMs >= meetingYamlMs)),
    );
    if (useLastMeeting && lastMeeting) {
      return lastMeeting.participants.map((p) => ({
        key: nextRowKey(),
        tool: p.tool,
        model: p.model ?? "",
      }));
    }
    return resolveInitialParticipants(defRes).map((p) => ({ ...p, key: nextRowKey() }));
  };

  const applyRelayDefaults = (
    defRes: DefaultsInfo,
    reset = false,
  ) => {
    const fallbackRoles =
      defRes.relayRoles ?? defRes.recommendedPreset?.relayRoles ?? RECOMMENDED_RELAY_ROLES;
    const fallbackMaxRounds = String(
      defRes.recommendedPreset?.maxRounds ?? RECOMMENDED_RELAY_MAX_ROUNDS,
    );
    const lastRelay = defRes.lastUsed?.relay;
    const defaultsJsonMs = defRes.projectConfigMtimes?.defaultsJsonMs ?? null;
    const useLastRelay = Boolean(
      lastRelay?.roles &&
        (defaultsJsonMs === null ||
          (lastRelay.updatedAtMs !== null && lastRelay.updatedAtMs >= defaultsJsonMs)),
    );
    const defaultPreset: RelayTeamPresetId =
      useLastRelay && lastRelay?.rolePreset && isKnownTeamPreset(lastRelay.rolePreset)
        ? lastRelay.rolePreset
        : "fullstack";
    const presetDefaults = getTeamPresetRoleDefaults(defaultPreset, locale);

    const resolveRoleMeta = (
      slot: RelayRoleSlot,
      savedRole?: TaskRoleConfig,
    ): { focus: RelayRoleFocusId; prompt: string } => {
      if (savedRole?.focus || savedRole?.prompt) {
        const focus = normalizeRoleFocus(savedRole.focus);
        const prompt =
          typeof savedRole.prompt === "string" && savedRole.prompt.trim()
            ? savedRole.prompt
            : getRoleFocusPrompt(slot, focus, locale);
        return { focus, prompt };
      }
      return presetDefaults[slot];
    };

    const previous = useLastRelay ? lastRelay : null;
    const role = (slot: RelayRoleSlot): RoleSelection => {
      const saved = previous?.roles[slot];
      const chosen = saved ?? fallbackRoles[slot];
      return {
        tool: chosen.tool,
        model: chosen.model ?? "",
        ...resolveRoleMeta(slot, saved),
      };
    };
    loadDesigner(role("designer"), reset);
    loadBuilder(role("builder"), reset);
    loadReviewer(role("reviewer"), reset);
    loadDesign(previous?.includeDesign ?? true, reset);
    loadApproval(previous?.approveDesign ?? true, reset);
    loadReview(previous?.humanReview ?? true, reset);
    loadRounds(previous?.maxRounds ? String(previous.maxRounds) : fallbackMaxRounds, reset);
    loadChecks("", reset);
    if (reset) setRelayName("");
  };

  // App sends a handoff only when an external meeting replaces the agent setup screen.
  // Consume it once so clearing an edited draft later cannot dismiss the dialog.
  useEffect(() => {
    if (!open || !handoffMeetingId || handledHandoff.current === handoffMeetingId) return;
    handledHandoff.current = handoffMeetingId;
    if (
      submitting || hasEdits.current || projectDialogOpen || onboardingOpen || newDialogDraft ||
      question || relayGoal || relayName || meetingAttachments.length || relayAttachments.length
    ) return;
    onOpenChange(false);
  }, [
    open, handoffMeetingId, submitting, projectDialogOpen, onboardingOpen, newDialogDraft,
    question, relayGoal, relayName, meetingAttachments.length, relayAttachments.length, onOpenChange,
  ]);

  useEffect(() => {
    if (!open) return;
    const draft = newDialogDraft;
    setKind(draft ? "run" : newDialogInitialKind);
    setError(null);
    setDryRunResult(null);
    setGitRecovery(null);
    setPresetKey("__custom__");
    setAdvancedOpen(false);
    setExpandedPrompts({});
    if (draft) {
      setDecisionSource({ id: draft.sourceDecisionId, title: draft.sourceDecisionTitle });
      setRelayGoal(draft.goal);
      setRelayName(draft.name);
    } else {
      setDecisionSource(null);
      setRelayGoal("");
      setRelayName("");
    }
    setOpenSwapKey(null);
    setAddModelOpen(false);
    setDragChipKey(null);
    setChipDropIndicator(null);
    setMeetingAttachments([]);
    setRelayAttachments([]);
    setMeetingDragOver(false);
    setRelayDragOver(false);
  }, [open, newDialogInitialKind, newDialogDraft]);

  useEffect(() => {
    if (!open || onboardingOpen) return;
    let active = true;
    setDefaults(null);
    setError(null);
    setTasks([]);
    setPresetKey("__custom__");
    setDryRunResult(null);
    setGitRecovery(null);
    setLoading(true);
    Promise.all([api.getDefaults(), hasProject ? api.getTasks() : Promise.resolve({ tasks: [] })])
      .then(([defRes, tasksRes]) => {
        if (!active) return;
        setDefaults(defRes);
        loadParticipants(resolveInitialMeetingParticipants(defRes));
        applyRelayDefaults(defRes);
        setTasks(tasksRes.tasks.filter((item) => item.valid && item.sheet));
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(formatApiError(err, t, "newTask.loadError"));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, onboardingOpen, meta?.cwd, hasProject]);

  const installedToolSet = useMemo(() => {
    if (!defaults) return undefined;
    return new Set<string>(defaults.tools.filter((item) => item.installed).map((item) => item.tool));
  }, [defaults]);

  const activeDefaultModels = defaults?.defaultModels ?? meta?.defaultModels;

  const participantConfigs = useMemo<ParticipantConfig[]>(
    () =>
      participants.map((p) => ({
        id: p.key,
        tool: p.tool,
        model: p.model.trim() ? p.model.trim() : null,
      })),
    [participants],
  );

  const missingSelectedTools = useMemo(() => {
    if (!installedToolSet) return [];
    return [
      ...new Set(
        participants
          .map((p) => p.tool)
          .filter((tool) => tool !== "mock" && !installedToolSet.has(tool)),
      ),
    ];
  }, [participants, installedToolSet]);

  const relayNeedsGit = hasProject && !meta?.isGitRepo;
  const missingRelayTools = [...new Set(
    [...(includeDesign ? [designerRole] : []), builderRole, reviewerRole]
      .map((role) => role.tool)
      .filter((tool) => tool !== "mock" && installedToolSet && !installedToolSet.has(tool)),
  )];
  const relayBlocked = !hasProject || loading || relayNeedsGit || missingRelayTools.length > 0 || !defaults;
  const meetingBlocked = !hasProject || !defaults || participants.length === 0 || missingSelectedTools.length > 0;
  const activeTeamPreset = useMemo(
    () =>
      inferTeamPresetFromFocuses(
        designerRole.focus,
        builderRole.focus,
        reviewerRole.focus,
        includeDesign,
      ),
    [designerRole.focus, builderRole.focus, reviewerRole.focus, includeDesign],
  );

  const handleApplyTeamPreset = (presetId: RelayTeamPresetId) => {
    const next = getTeamPresetRoleDefaults(presetId, locale);
    setDesignerRole((prev) => ({ ...prev, ...next.designer }));
    setBuilderRole((prev) => ({ ...prev, ...next.builder }));
    setReviewerRole((prev) => ({ ...prev, ...next.reviewer }));
    setDryRunResult(null);
  };

  const updateRoleSelection = (
    slot: RelayRoleSlot,
    updater: (prev: RoleSelection) => RoleSelection,
  ) => {
    setDryRunResult(null);
    if (slot === "designer") setDesignerRole(updater);
    else if (slot === "builder") setBuilderRole(updater);
    else setReviewerRole(updater);
  };

  const handleRoleFocusChange = (slot: RelayRoleSlot, nextFocus: RelayRoleFocusId) => {
    updateRoleSelection(slot, (prev) => ({
      ...prev,
      focus: nextFocus,
      prompt: nextFocus === "custom" ? prev.prompt : getRoleFocusPrompt(slot, nextFocus, locale),
    }));
    if (nextFocus === "custom") {
      setExpandedPrompts((prev) => ({ ...prev, [slot]: true }));
    }
  };

  const handleSelectPreset = (key: string | null) => {
    if (!key) return;
    setPresetKey(key);
    setDryRunResult(null);
    setGitRecovery(null);
    setError(null);
    setDecisionSource(null);
    if (key === "__custom__") {
      if (defaults) applyRelayDefaults(defaults, true);
      setRelayGoal("");
      return;
    }
    const preset = tasks.find((item) => item.name === key);
    if (!preset?.sheet) return;
    const sheet = preset.sheet;
    setRelayName(preset.name);
    setRelayGoal(sheet.goal);
    setIncludeDesign(Boolean(sheet.roles.designer));
    setApproveDesign(sheet.flow.includes("approve"));
    setHumanReview(sheet.human_review ?? true);
    setMaxRounds(sheet.stop_when?.max_rounds ? String(sheet.stop_when.max_rounds) : "");
    setDesignerRole(
      sheet.roles.designer
        ? {
            tool: sheet.roles.designer.tool,
            model: sheet.roles.designer.model ?? "",
            focus: normalizeRoleFocus(sheet.roles.designer.focus),
            prompt: sheet.roles.designer.prompt ?? "",
          }
        : {
            tool: defaults?.relayRoles?.designer?.tool ?? "claude",
            model: "",
            ...getTeamPresetRoleDefaults("fullstack", locale).designer,
          },
    );
    setBuilderRole({
      tool: sheet.roles.builder.tool,
      model: sheet.roles.builder.model ?? "",
      focus: normalizeRoleFocus(sheet.roles.builder.focus),
      prompt: sheet.roles.builder.prompt ?? "",
    });
    setReviewerRole({
      tool: sheet.roles.reviewer.tool,
      model: sheet.roles.reviewer.model ?? "",
      focus: normalizeRoleFocus(sheet.roles.reviewer.focus),
      prompt: sheet.roles.reviewer.prompt ?? "",
    });
    setCheckCmds((sheet.checks?.commands ?? []).join("\n"));
  };

  const appendDialogFiles = async (targetKind: "meeting" | "relay", files: FileList | File[]) => {
    if (submitting) return;
    hasEdits.current = true;
    const currentCount =
      targetKind === "meeting" ? meetingAttachments.length : relayAttachments.length;
    const { drafts, error: readErr } = await readFilesAsAttachmentDrafts(files, currentCount);
    if (drafts.length) {
      if (targetKind === "meeting") {
        setMeetingAttachments((prev) => [...prev, ...drafts].slice(0, MAX_ATTACHMENTS));
      } else {
        setRelayAttachments((prev) => [...prev, ...drafts].slice(0, MAX_ATTACHMENTS));
        setDryRunResult(null);
      }
    }
    if (readErr === "MAX_COUNT") {
      setError(t("attach.errMaxCount", { max: MAX_ATTACHMENTS }));
    } else if (readErr === "MAX_SIZE") {
      setError(t("attach.errMaxSize"));
    }
  };

  const handleCreateMeeting = async () => {
    setError(null);
    if (!hasProject) {
      folderButtonRef.current?.focus();
      return;
    }
    if (submitting || loading) return;
    if (!question.trim() && meetingAttachments.length === 0) {
      setError(t("newTask.errQuestion"));
      return;
    }
    if (meetingBlocked) {
      setError(t("newTask.errParticipants"));
      return;
    }
    if (participants.some((p) => p.tool === "agy" && p.model.trim() && !isValidAgyModel(p.model))) {
      setError(t("models.errAgyGeminiOnly"));
      return;
    }
    const specs = participants.map((p) => formatWorkerSpec(p.tool, p.model));
    if (new Set(specs).size !== specs.length) {
      setError(t("models.errDuplicateParticipant"));
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.createMeeting({
        question: question.trim(),
        participants: specs,
        noSummary: false,
        ...(meetingAttachments.length
          ? { attachments: serializeAttachmentDrafts(meetingAttachments) }
          : {}),
      });
      setQuestion("");
      setMeetingAttachments([]);
      onOpenChange(false);
      await refreshMeetings();
      await selectItem({ kind: "meeting", id: res.meetingId });
    } catch (err) {
      setError(formatApiError(err, t, "newTask.errCreateMeeting"));
    } finally {
      setSubmitting(false);
    }
  };

  const activePreset = useMemo(
    () => (presetKey !== "__custom__" ? tasks.find((item) => item.name === presetKey) ?? null : null),
    [presetKey, tasks],
  );

  const isPresetUnchanged = (): boolean => {
    if (!activePreset?.sheet) return false;
    const sheet = activePreset.sheet;
    if (relayName.trim() !== activePreset.name) return false;
    if (relayGoal.trim() !== sheet.goal.trim()) return false;
    const presetHasDesign = Boolean(sheet.roles.designer);
    if (includeDesign !== presetHasDesign) return false;
    if (approveDesign !== sheet.flow.includes("approve")) return false;
    if (humanReview !== (sheet.human_review ?? true)) return false;
    const presetMaxRounds = sheet.stop_when?.max_rounds ? String(sheet.stop_when.max_rounds) : "";
    if (maxRounds.trim() !== presetMaxRounds) return false;
    if (includeDesign) {
      if (
        designerRole.tool !== (sheet.roles.designer?.tool ?? "") ||
        designerRole.model.trim() !== (sheet.roles.designer?.model ?? "").trim() ||
        designerRole.focus !== normalizeRoleFocus(sheet.roles.designer?.focus) ||
        designerRole.prompt.trim() !== (sheet.roles.designer?.prompt ?? "").trim()
      ) {
        return false;
      }
    }
    if (
      builderRole.tool !== sheet.roles.builder.tool ||
      builderRole.model.trim() !== (sheet.roles.builder.model ?? "").trim() ||
      builderRole.focus !== normalizeRoleFocus(sheet.roles.builder.focus) ||
      builderRole.prompt.trim() !== (sheet.roles.builder.prompt ?? "").trim()
    ) {
      return false;
    }
    if (
      reviewerRole.tool !== sheet.roles.reviewer.tool ||
      reviewerRole.model.trim() !== (sheet.roles.reviewer.model ?? "").trim() ||
      reviewerRole.focus !== normalizeRoleFocus(sheet.roles.reviewer.focus) ||
      reviewerRole.prompt.trim() !== (sheet.roles.reviewer.prompt ?? "").trim()
    ) {
      return false;
    }
    const normCmds = checkCmds
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .join("\n");
    const presetCmds = (sheet.checks?.commands ?? []).map((s) => s.trim()).filter(Boolean).join("\n");
    return normCmds === presetCmds;
  };

  const buildRelayTaskDraft = () => {
    if (!relayGoal.trim()) {
      setError(t("newTask.errSheetGoal"));
      return null;
    }
    const activeRoles = [
      ...(includeDesign ? [designerRole] : []),
      builderRole,
      reviewerRole,
    ];
    if (activeRoles.some((r) => r.tool === "agy" && r.model.trim() && !isValidAgyModel(r.model))) {
      setError(t("models.errAgyGeminiOnly"));
      return null;
    }
    let parsedMaxRounds: number | null = null;
    if (maxRounds.trim()) {
      if (!/^\d+$/.test(maxRounds.trim()) || Number(maxRounds.trim()) <= 0) {
        setError(t("newTask.errMaxRounds"));
        return null;
      }
      parsedMaxRounds = Number(maxRounds.trim());
    }
    const serializeRole = (role: RoleSelection): TaskRoleConfig => ({
      tool: role.tool,
      ...(role.model.trim() ? { model: role.model.trim() } : {}),
      ...(role.focus ? { focus: role.focus } : {}),
      ...(role.prompt.trim() ? { prompt: role.prompt.trim() } : {}),
    });
    const chosenName = relayName.trim() || autoTaskSlug(relayGoal.trim());
    const baseSheet = activePreset?.sheet;
    return {
      name: chosenName,
      goal: relayGoal.trim(),
      ...(activeTeamPreset ? { rolePreset: activeTeamPreset } : {}),
      includeDesign,
      approveDesign,
      humanReview,
      maxRounds: parsedMaxRounds,
      ...(baseSheet?.stop_when?.max_hours !== undefined
        ? { maxHours: baseSheet.stop_when.max_hours }
        : {}),
      designer: includeDesign ? serializeRole(designerRole) : undefined,
      builder: serializeRole(builderRole),
      reviewer: serializeRole(reviewerRole),
      commands: checkCmds
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
      ...(baseSheet?.checks?.screenshots?.length
        ? { screenshots: baseSheet.checks.screenshots }
        : {}),
      ...(baseSheet?.review_checklist?.length
        ? { checklist: baseSheet.review_checklist }
        : {}),
    };
  };

  const launchRelay = async (
    stashedUserChanges?: {
      files?: string[];
      stashTag?: string | null;
      stashCommit?: string | null;
    },
  ) => {
    setGitRecovery(null);
    const preset = isPresetUnchanged() ? activePreset : null;
    const draft = preset ? null : buildRelayTaskDraft();
    if (!preset && !draft) return;
    try {
      const serialized = relayAttachments.length
        ? serializeAttachmentDrafts(relayAttachments)
        : undefined;
      const res = await api.startRun({
        ...(draft ? { sheetDraft: draft, taskName: draft.name } : { taskName: preset?.name }),
        ...(serialized ? { attachments: serialized } : {}),
        ...(stashedUserChanges ? { stashedUserChanges } : {}),
      });
      if ("runId" in res) {
        setRelayAttachments([]);
        onOpenChange(false);
        await refreshLists();
        await selectItem({ kind: "run", id: res.runId });
      }
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === "DIRTY_WORKTREE" || err.code === "NO_INITIAL_COMMIT")
      ) {
        const d = err.details ?? {};
        const files = Array.isArray(d.files) ? (d.files as string[]) : [];
        const crewFiles = Array.isArray(d.crewFiles) ? (d.crewFiles as string[]) : [];
        const userFiles = Array.isArray(d.userFiles) ? (d.userFiles as string[]) : [];
        setGitRecovery({
          code: err.code,
          files,
          crewFiles,
          userFiles,
        });
        return;
      }
      setError(formatApiError(err, t, "newTask.errStartRelay"));
    }
  };

  const handleDryRun = async () => {
    if (submitting || relayBlocked) return;
    setError(null);
    setGitRecovery(null);
    setSubmitting(true);
    try {
      const serialized = relayAttachments.length
        ? serializeAttachmentDrafts(relayAttachments)
        : undefined;
      if (isPresetUnchanged() && activePreset) {
        const res = await api.startRun({
          taskName: activePreset.name,
          dryRun: true,
          ...(serialized ? { attachments: serialized } : {}),
        });
        if ("dryRun" in res) setDryRunResult(res);
        return;
      }
      const draft = buildRelayTaskDraft();
      if (!draft) return;
      const res = await api.startRun({
        taskName: draft.name,
        dryRun: true,
        sheetDraft: draft,
        ...(serialized ? { attachments: serialized } : {}),
      });
      if ("dryRun" in res) setDryRunResult(res);
    } catch (err) {
      setError(formatApiError(err, t, "newTask.errDryRun"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartRelay = async () => {
    if (!hasProject) {
      folderButtonRef.current?.focus();
      return;
    }
    if (submitting || relayBlocked) return;
    setError(null);
    setSubmitting(true);
    try {
      await launchRelay();
    } catch (err) {
      setError(formatApiError(err, t, "newTask.errStartRelay"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleGitRecoverAndStart = async (action: "commit-crew" | "initial-commit" | "stash") => {
    if (!gitRecovery || submitting || relayBlocked) return;
    setError(null);
    setSubmitting(true);
    try {
      const prep = await api.gitPrepare(action);
      await refreshMeta();
      const stashed =
        action === "stash" && prep.result?.stashed
          ? {
              files: prep.result.files ?? gitRecovery.userFiles,
              stashTag: prep.result.stashTag ?? null,
              stashCommit: prep.result.stashCommit ?? null,
            }
          : undefined;
      await launchRelay(stashed);
    } catch (err) {
      setError(formatApiError(err, t, "newTask.errStartRelay"));
    } finally {
      setSubmitting(false);
    }
  };

  const projectBadgeText = hasProject ? meta?.projectName || meta?.cwd : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className={kind === "run" ? "max-w-[700px]" : "max-w-xl"}>
        <DialogHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-7">
            <div className="flex min-w-0 items-center gap-2">
              <DialogTitle>
                {kind === "meeting" ? t("newTask.titleMeeting") : t("newTask.titleRelay")}
              </DialogTitle>
              {projectBadgeText ? (
                <span
                  className="max-w-[180px] truncate rounded-md bg-secondary/70 px-2 py-0.5 text-xs text-muted-foreground"
                  title={meta?.cwd ?? projectBadgeText}
                >
                  {projectBadgeText}
                </span>
              ) : null}
            </div>

            <ToggleGroup
              value={[kind]}
              onValueChange={(vals) => {
                const next = vals[0] as "meeting" | "run" | undefined;
                if (next) {
                  if (next !== kind) hasEdits.current = true;
                  setKind(next);
                  setError(null);
                  setGitRecovery(null);
                }
              }}
            >
              <Toggle value="meeting">
                <MessagesSquareIcon />
                <span>{t("newTask.tabMeeting")}</span>
              </Toggle>
              <Toggle value="run">
                <GitCompareArrowsIcon />
                <span>{t("newTask.tabRelay")}</span>
              </Toggle>
            </ToggleGroup>
          </div>
        </DialogHeader>

        <DialogPanel
          className="max-h-[68vh] space-y-3.5 pt-1"
          onChangeCapture={(event) => {
            // Include a partially entered attachment path and files still being read.
            if (event.target instanceof HTMLInputElement && ["text", "file"].includes(event.target.type)) {
              hasEdits.current = true;
            }
          }}
        >
          {!hasProject ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span id="new-task-folder-hint">
                {kind === "meeting" ? "Choose a folder before sending your question." : "Choose a Git repository before starting a relay."}
              </span>
              <Button
                ref={folderButtonRef}
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setProjectDialogOpen(true)}
              >
                <FolderOpenIcon className="size-3.5" />
                Choose folder
              </Button>
            </div>
          ) : null}
          {kind === "meeting" ? (
            <div className="space-y-2.5">
              {/* Unified Minimal Composer Surface: Compact Model Chips + Prompt + Attachments */}
              <div
                onDragOver={(e) => {
                  if (submitting || dragChipKey) return;
                  if (!e.dataTransfer?.types?.includes("Files")) return;
                  e.preventDefault();
                  setMeetingDragOver(true);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setMeetingDragOver(false);
                  }
                }}
                onDrop={(e) => {
                  setMeetingDragOver(false);
                  if (submitting || dragChipKey) return;
                  if (!e.dataTransfer?.files?.length) return;
                  e.preventDefault();
                  void appendDialogFiles("meeting", e.dataTransfer.files);
                }}
                className={cn(
                  "overflow-hidden rounded-xl border border-border bg-[var(--surface-raised)] transition-colors focus-within:border-ring/70",
                  meetingDragOver && "border-info/60 ring-2 ring-info/20",
                )}
              >
                <div
                  data-new-meeting-models
                  className="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-2 text-xs"
                >
                  {participants.map((row, idx) => {
                    const pCfg = participantConfigs[idx]!;
                    const chipLabel = formatParticipantDisplayName(
                      {
                        id: row.model.trim() ? `${row.tool}-${row.model.trim()}` : row.tool,
                        tool: row.tool,
                        model: pCfg.model,
                      },
                      t("common.defaultModel"),
                      activeDefaultModels,
                    );
                    const canReorder = !submitting && participants.length > 1;
                    const isDragging = dragChipKey === row.key;
                    const showBefore =
                      chipDropIndicator?.key === row.key && chipDropIndicator.edge === "before";
                    const showAfter =
                      chipDropIndicator?.key === row.key && chipDropIndicator.edge === "after";
                    return (
                      <div
                        key={row.key}
                        data-participant-chip={idx}
                        draggable={canReorder}
                        onDragStart={(e) => {
                          if (!canReorder) return;
                          setOpenSwapKey(null);
                          setDragChipKey(row.key);
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", row.key);
                        }}
                        onDragOver={(e) => {
                          if (!canReorder || !dragChipKey || dragChipKey === row.key) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          const rect = e.currentTarget.getBoundingClientRect();
                          const edge: "before" | "after" =
                            e.clientX < rect.left + rect.width / 2 ? "before" : "after";
                          const fromIdx = participants.findIndex((item) => item.key === dragChipKey);
                          const nextIdx = computeDropIndex(fromIdx, idx, edge);
                          setChipDropIndicator(nextIdx === null ? null : { key: row.key, edge });
                        }}
                        onDragLeave={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                            setChipDropIndicator((prev) => (prev?.key === row.key ? null : prev));
                          }
                        }}
                        onDrop={(e) => {
                          if (!canReorder || !dragChipKey) return;
                          e.preventDefault();
                          const rect = e.currentTarget.getBoundingClientRect();
                          const edge: "before" | "after" =
                            e.clientX < rect.left + rect.width / 2 ? "before" : "after";
                          const fromIdx = participants.findIndex((item) => item.key === dragChipKey);
                          const nextIdx = computeDropIndex(fromIdx, idx, edge);
                          setDragChipKey(null);
                          setChipDropIndicator(null);
                          if (nextIdx !== null) {
                            setParticipants((prev) => reorderList(prev, fromIdx, nextIdx));
                          }
                        }}
                        onDragEnd={() => {
                          setDragChipKey(null);
                          setChipDropIndicator(null);
                        }}
                        className={cn(
                          "relative inline-flex items-center rounded-lg border border-border/70 bg-secondary/45 text-xs text-foreground transition-opacity",
                          isDragging && "opacity-40",
                        )}
                      >
                        {showBefore ? (
                          <span className="pointer-events-none absolute -left-1 top-0.5 bottom-0.5 w-0.5 rounded-full bg-foreground" />
                        ) : null}
                        {showAfter ? (
                          <span className="pointer-events-none absolute -right-1 top-0.5 bottom-0.5 w-0.5 rounded-full bg-foreground" />
                        ) : null}

                        {canReorder ? (
                          <button
                            type="button"
                            aria-label={t("models.dragHandleAria", { label: chipLabel })}
                            title={t("models.reorderDragHint")}
                            onKeyDown={(e) => {
                              if (e.key === "ArrowLeft" && idx > 0) {
                                e.preventDefault();
                                setParticipants((prev) => reorderList(prev, idx, idx - 1));
                              } else if (e.key === "ArrowRight" && idx < participants.length - 1) {
                                e.preventDefault();
                                setParticipants((prev) => reorderList(prev, idx, idx + 1));
                              }
                            }}
                            className="inline-flex cursor-grab items-center justify-center rounded-l-lg py-1 pl-1.5 pr-0.5 text-muted-foreground/70 hover:text-foreground active:cursor-grabbing"
                          >
                            <GripVerticalIcon className="size-3" />
                          </button>
                        ) : null}

                        <Popover
                          open={openSwapKey === row.key}
                          onOpenChange={(nextOpen) => setOpenSwapKey(nextOpen ? row.key : null)}
                        >
                          <PopoverTrigger
                            render={
                              <button
                                type="button"
                                disabled={submitting}
                                aria-label={`participant-${idx} model`}
                                title={`${row.tool}${row.model ? `:${row.model}` : ""}`}
                                className={cn(
                                  "inline-flex cursor-pointer items-center gap-1.5 py-1 pr-2 hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50",
                                  canReorder ? "pl-1" : "rounded-l-lg pl-2",
                                )}
                              />
                            }
                          >
                            <ProviderIcon tool={row.tool} className="size-3.5 shrink-0" />
                            <span className="max-w-[180px] truncate font-medium">{chipLabel}</span>
                            <ChevronDownIcon className="size-3 text-muted-foreground" />
                          </PopoverTrigger>
                          <PopoverPopup side="bottom" align="start">
                            <ModelPickerPopover
                              mode="swap"
                              currentParticipant={pCfg}
                              existingParticipants={participantConfigs}
                              installedTools={installedToolSet}
                              defaultModels={activeDefaultModels}
                              onSelect={(next) => {
                                setOpenSwapKey(null);
                                setError(null);
                                setParticipants((prev) =>
                                  prev.map((item) =>
                                    item.key === row.key
                                      ? { ...item, tool: next.tool, model: next.model }
                                      : item,
                                  ),
                                );
                              }}
                            />
                          </PopoverPopup>
                        </Popover>

                        {participants.length > 1 ? (
                          <button
                            type="button"
                            disabled={submitting}
                            aria-label={t("models.removeParticipantAria")}
                            onClick={() =>
                              setParticipants((prev) => prev.filter((item) => item.key !== row.key))
                            }
                            className="inline-flex cursor-pointer items-center justify-center rounded-r-lg px-1.5 py-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <XIcon className="size-3" />
                          </button>
                        ) : null}
                      </div>
                    );
                  })}

                  <Popover open={addModelOpen} onOpenChange={setAddModelOpen}>
                    <PopoverTrigger
                      render={
                        <button
                          type="button"
                          data-add-model-btn
                          disabled={submitting}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-dashed border-border px-2 py-1 text-xs font-medium text-muted-foreground hover:border-foreground/40 hover:bg-accent/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
                        />
                      }
                    >
                      <PlusIcon className="size-3" />
                      <span>{t("models.addParticipant")}</span>
                    </PopoverTrigger>
                    <PopoverPopup side="bottom" align="start">
                      <ModelPickerPopover
                        mode="add"
                        existingParticipants={participantConfigs}
                        installedTools={installedToolSet}
                        defaultModels={activeDefaultModels}
                        onSelect={(next) => {
                          setAddModelOpen(false);
                          setError(null);
                          setParticipants((prev) => [
                            ...prev,
                            { key: nextRowKey(), tool: next.tool, model: next.model },
                          ]);
                        }}
                      />
                    </PopoverPopup>
                  </Popover>
                </div>

                <AttachmentDraftChips
                  drafts={meetingAttachments}
                  disabled={submitting}
                  onRemove={(id) =>
                    setMeetingAttachments((prev) => prev.filter((item) => item.id !== id))
                  }
                  className="px-3 pt-2.5"
                />

                <textarea
                  data-slot="dialog-action"
                  aria-describedby={!hasProject ? "new-task-folder-hint" : undefined}
                  value={question}
                  disabled={submitting}
                  onChange={(e) => setQuestion(e.target.value)}
                  onPaste={(e) => {
                    const files = extractClipboardFiles(e.clipboardData);
                    if (!files.length) return;
                    if (!e.clipboardData.getData("text/plain")) {
                      e.preventDefault();
                    }
                    void appendDialogFiles("meeting", files);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      (question.trim() || meetingAttachments.length > 0)
                    ) {
                      e.preventDefault();
                      void handleCreateMeeting();
                    }
                  }}
                  placeholder={t("newTask.questionPlaceholder")}
                  className="block min-h-28 w-full resize-y bg-transparent px-3.5 py-3 text-sm text-foreground placeholder:text-placeholder outline-none"
                />

                <div className="flex items-center justify-between border-t border-border/50 px-3 py-1.5">
                  <AttachmentControls
                    count={meetingAttachments.length}
                    disabled={submitting}
                    onAddDrafts={(next) =>
                      setMeetingAttachments((prev) => [...prev, ...next].slice(0, MAX_ATTACHMENTS))
                    }
                    onError={(msg) => setError(msg)}
                  />
                </div>
              </div>

              {defaults && !installedToolSet?.size ? (
                <div className="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
                  <span>Set up a local agent to start a meeting.</span>
                  <Button size="xs" variant="outline" onClick={() => {
                    useCrewStore.getState().setOnboardingOpen(true);
                  }}>{t("app.openWizardBtn")}</Button>
                </div>
              ) : missingSelectedTools.length > 0 ? (
                <p className="px-1 text-xs text-warning-foreground">
                  {missingSelectedTools.map((tool) => `${tool} ${t("models.toolMissingTag")}`).join(" · ")}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              {relayNeedsGit ? (
                <Alert variant="warning">
                  <GitBranchIcon />
                  <AlertTitle>Code relays need a Git repository</AlertTitle>
                  <AlertDescription>
                    You can hold meetings in this folder. To run or preview a relay,{" "}
                    <button
                      className="cursor-pointer font-medium underline underline-offset-2"
                      onClick={() => setProjectDialogOpen(true)}
                    >
                      open a Git repository
                    </button>.
                  </AlertDescription>
                </Alert>
              ) : missingRelayTools.length ? (
                <p role="status" className="text-xs text-warning-foreground">
                  Choose an installed agent for each role. Not detected: {missingRelayTools.join(", ")}.
                </p>
              ) : null}
              {decisionSource ? (
                <div
                  data-decision-source-badge={decisionSource.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-info/35 bg-info/8 px-3 py-1.5 text-xs text-foreground"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <BookCheckIcon className="size-3.5 shrink-0 text-info-foreground" />
                    <span className="truncate font-medium">
                      {t("newTask.fromDecisionBadge", {
                        id: decisionSource.id,
                        title: decisionSource.title,
                      })}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label={t("newTask.clearDecisionSourceAria")}
                    onClick={() => setDecisionSource(null)}
                    className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>
              ) : null}

              {/* Step-by-step vs Goal rhythm selector */}
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Collaboration mode">
                <button
                  type="button"
                  role="radio"
                  aria-checked={humanReview}
                  data-relay-rhythm="step"
                  onClick={() => {
                    setHumanReview(true);
                    setApproveDesign(true);
                    setMaxRounds(String(RECOMMENDED_RELAY_MAX_ROUNDS));
                  }}
                  className={cn(
                    "cursor-pointer rounded-xl border p-2.5 text-left transition-colors",
                    humanReview
                      ? "border-info/50 bg-info/10 text-foreground"
                      : "border-border/80 bg-transparent text-muted-foreground hover:border-foreground/22 hover:bg-accent hover:text-foreground",
                  )}
                >
                  <div className="text-[13px] font-semibold text-foreground">
                    {t("newTask.rhythmStepTitle")}
                  </div>
                  <div className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">
                    {t("newTask.rhythmStepDesc")}
                  </div>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!humanReview}
                  data-relay-rhythm="goal"
                  onClick={() => {
                    setHumanReview(false);
                    setApproveDesign(false);
                    setMaxRounds("6");
                  }}
                  className={cn(
                    "cursor-pointer rounded-xl border p-2.5 text-left transition-colors",
                    !humanReview
                      ? "border-[#873f0d]/25 bg-[#fae9d4] text-[#873f0d] dark:border-[#ee923a]/42 dark:bg-[#33271a] dark:text-[#f1bd8a]"
                      : "border-border/80 bg-transparent text-muted-foreground hover:border-foreground/22 hover:bg-accent hover:text-foreground",
                  )}
                >
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                    <TargetIcon className="size-3.5 shrink-0" />
                    <span>{t("newTask.rhythmGoalTitle")}</span>
                  </div>
                  <div className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">
                    {t("newTask.rhythmGoalDesc")}
                  </div>
                </button>
              </div>

              {tasks.length > 0 ? (
                <Select value={presetKey} onValueChange={handleSelectPreset}>
                  <SelectTrigger size="compact" className="w-full">
                    <SelectValue>
                      {presetKey === "__custom__" ? t("newTask.presetCustom") : presetKey}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="__custom__">{t("newTask.presetCustom")}</SelectItem>
                    {tasks.map((item) => (
                      <SelectItem key={item.name} value={item.name}>
                        {item.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null}

              <div
                onDragOver={(e) => {
                  if (submitting) return;
                  if (!e.dataTransfer?.types?.includes("Files")) return;
                  e.preventDefault();
                  setRelayDragOver(true);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setRelayDragOver(false);
                  }
                }}
                onDrop={(e) => {
                  setRelayDragOver(false);
                  if (submitting) return;
                  if (!e.dataTransfer?.files?.length) return;
                  e.preventDefault();
                  void appendDialogFiles("relay", e.dataTransfer.files);
                }}
                className={cn(
                  "overflow-hidden rounded-xl border border-border bg-[var(--surface-raised)] transition-colors focus-within:border-ring/70",
                  relayDragOver && "border-info/60 ring-2 ring-info/20",
                )}
              >
                <AttachmentDraftChips
                  drafts={relayAttachments}
                  disabled={submitting}
                  onRemove={(id) => {
                    setRelayAttachments((prev) => prev.filter((item) => item.id !== id));
                    setDryRunResult(null);
                  }}
                  className="px-3 pt-2.5"
                />
                <textarea
                  data-relay-goal-input
                  aria-describedby={!hasProject ? "new-task-folder-hint" : undefined}
                  value={relayGoal}
                  disabled={submitting}
                  onChange={(e) => {
                    setRelayGoal(e.target.value);
                    setGitRecovery(null);
                    setDryRunResult(null);
                  }}
                  onPaste={(e) => {
                    const files = extractClipboardFiles(e.clipboardData);
                    if (!files.length) return;
                    if (!e.clipboardData.getData("text/plain")) {
                      e.preventDefault();
                    }
                    void appendDialogFiles("relay", files);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter" && !e.shiftKey && relayGoal.trim()) {
                      e.preventDefault();
                      void handleStartRelay();
                    }
                  }}
                  placeholder={t("newTask.sheetGoalPlaceholder")}
                  className="block min-h-24 w-full resize-y bg-transparent px-3.5 py-2.5 text-sm text-foreground placeholder:text-placeholder outline-none"
                />
                <div className="flex items-center justify-between border-t border-border/50 px-3 py-1.5">
                  <AttachmentControls
                    count={relayAttachments.length}
                    disabled={submitting}
                    onAddDrafts={(next) => {
                      setRelayAttachments((prev) => [...prev, ...next].slice(0, MAX_ATTACHMENTS));
                      setDryRunResult(null);
                    }}
                    onError={(msg) => setError(msg)}
                  />
                </div>
              </div>

              {/* Direct Role Assignment, Team Presets & Per-Role Prompts */}
              <div
                data-relay-roles-panel
                className="space-y-2 rounded-xl border border-border/80 bg-[var(--surface-raised)]/55 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    {t("newTask.roleSetupLabel")}
                  </span>
                  <div
                    role="group"
                    aria-label={t("newTask.roleSetupLabel")}
                    className="inline-flex flex-wrap items-center gap-1"
                  >
                    {RELAY_TEAM_PRESET_IDS.map((presetId) => {
                      const active = activeTeamPreset === presetId;
                      return (
                        <button
                          key={presetId}
                          type="button"
                          data-role-preset-btn={presetId}
                          aria-pressed={active}
                          onClick={() => handleApplyTeamPreset(presetId)}
                          className={cn(
                            "cursor-pointer rounded-md border px-2 py-0.5 text-[11.5px] transition-colors",
                            active
                              ? "border-foreground/30 bg-foreground/[0.09] font-medium text-foreground"
                              : "border-border/75 bg-transparent text-muted-foreground hover:border-foreground/25 hover:text-foreground",
                          )}
                        >
                          {t(`newTask.rolePreset_${presetId}` as const)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  {(
                    [
                      { slot: "designer" as const, role: designerRole, enabled: includeDesign },
                      { slot: "builder" as const, role: builderRole, enabled: true },
                      { slot: "reviewer" as const, role: reviewerRole, enabled: true },
                    ] as const
                  ).map(({ slot, role, enabled }) => {
                    const promptOpen = Boolean(expandedPrompts[slot]) && enabled;
                    const slotTitle = t(`newTask.roleSlot_${slot}` as const);
                    const focusLabel = t(`newTask.roleFocus_${role.focus}` as const);
                    const isEdited =
                      enabled &&
                      Boolean(role.prompt.trim()) &&
                      (role.focus === "custom" || !isDefaultRolePrompt(slot, role.focus, role.prompt));
                    return (
                      <div
                        key={slot}
                        data-role-row={slot}
                        className={cn(
                          "space-y-2 rounded-lg border border-border/65 bg-background/65 px-2.5 py-2 transition-opacity",
                          !enabled && "opacity-55",
                        )}
                      >
                        <div className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap">
                          <div className="flex w-14 shrink-0 items-center gap-1.5">
                            {slot === "designer" ? (
                              <Checkbox
                                checked={includeDesign}
                                aria-label={t("newTask.roleDesignToggleAria")}
                                onCheckedChange={(c) => {
                                  setIncludeDesign(Boolean(c));
                                  setDryRunResult(null);
                                }}
                              />
                            ) : (
                              <span className="ml-0.5 inline-block size-1.5 rounded-full bg-muted-foreground/55" />
                            )}
                            <span className="text-xs font-medium text-foreground">{slotTitle}</span>
                          </div>

                          <Select
                            value={role.focus}
                            disabled={!enabled}
                            onValueChange={(val) => {
                              if (val) handleRoleFocusChange(slot, val as RelayRoleFocusId);
                            }}
                          >
                            <SelectTrigger
                              size="compact"
                              data-role-focus-select={slot}
                              aria-label={t("newTask.roleFocusAria", { role: slotTitle })}
                              className="w-[78px] min-w-[78px] shrink-0"
                            >
                              <SelectValue>{focusLabel}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {RELAY_ROLE_FOCUS_IDS.map((focusId) => (
                                <SelectItem key={focusId} value={focusId}>
                                  {t(`newTask.roleFocus_${focusId}` as const)}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>

                          <WorkerModelPicker
                            compact
                            tool={role.tool}
                            model={role.model}
                            disabled={!enabled}
                            installedTools={installedToolSet}
                            defaultModels={activeDefaultModels}
                            ariaPrefix={`role-${slot}`}
                            onChange={(next) =>
                              updateRoleSelection(slot, (prev) => ({
                                ...prev,
                                tool: next.tool,
                                model: next.model,
                              }))
                            }
                            className="min-w-0 flex-1"
                          />

                          <Button
                            type="button"
                            size="xs"
                            variant={promptOpen ? "secondary" : "ghost-muted"}
                            disabled={!enabled}
                            data-role-prompt-toggle={slot}
                            aria-expanded={promptOpen}
                            onClick={() =>
                              setExpandedPrompts((prev) => ({ ...prev, [slot]: !prev[slot] }))
                            }
                            className="shrink-0 gap-1"
                          >
                            <FileTextIcon className="size-3" />
                            <span>
                              {promptOpen ? t("newTask.rolePromptHideBtn") : t("newTask.rolePromptBtn")}
                            </span>
                            {isEdited ? (
                              <span className="rounded bg-foreground/12 px-1 text-[10px] font-medium text-foreground">
                                {t("newTask.rolePromptEdited")}
                              </span>
                            ) : null}
                          </Button>
                        </div>

                        {promptOpen ? (
                          <div className="space-y-1.5 pt-0.5">
                            <Textarea
                              data-role-prompt-input={slot}
                              value={role.prompt}
                              onChange={(e) =>
                                updateRoleSelection(slot, (prev) => ({
                                  ...prev,
                                  prompt: e.target.value,
                                }))
                              }
                              placeholder={t("newTask.rolePromptPlaceholder")}
                              className="[&_textarea]:min-h-16 [&_textarea]:text-xs [&_textarea]:leading-relaxed"
                            />
                            {role.focus !== "custom" && !isDefaultRolePrompt(slot, role.focus, role.prompt) ? (
                              <div className="flex justify-end">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost-muted"
                                  data-role-prompt-reset={slot}
                                  onClick={() =>
                                    updateRoleSelection(slot, (prev) => ({
                                      ...prev,
                                      prompt: getRoleFocusPrompt(slot, prev.focus, locale),
                                    }))
                                  }
                                >
                                  <RotateCcwIcon className="size-3" />
                                  <span>{t("newTask.rolePromptReset")}</span>
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>

              {meta?.isDirty && !gitRecovery ? (
                <Alert variant="info" data-worktree-dirty-info>
                  <GitBranchIcon />
                  <AlertDescription>{t("newTask.worktreeDirtyInfo")}</AlertDescription>
                </Alert>
              ) : null}

              {!humanReview &&
              [
                ...(includeDesign ? [designerRole] : []),
                builderRole,
                reviewerRole,
              ].some((r) => r.tool === "agy") &&
              (defaults?.agyAuthMode ?? "oauth-personal") === "oauth-personal" ? (
                <Alert variant="warning">
                  <AlertDescription>{t("newTask.agyAutoWarning")}</AlertDescription>
                </Alert>
              ) : null}

              <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
                <CollapsibleTrigger className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
                  {advancedOpen ? (
                    <ChevronDownIcon className="size-3.5" />
                  ) : (
                    <ChevronRightIcon className="size-3.5" />
                  )}
                  <span>{t("newTask.advancedToggle")}</span>
                </CollapsibleTrigger>

                <CollapsiblePanel>
                  <div className="mt-2.5 space-y-3 rounded-xl border border-border bg-[var(--surface-raised)] p-3.5">
                    <div>
                      <Label className="mb-1 block text-muted-foreground">
                        {t("newTask.presetNameOptLabel")}
                      </Label>
                      <Input
                        value={relayName}
                        onChange={(e) => setRelayName(e.target.value)}
                        placeholder={t("newTask.presetNameOptPlaceholder")}
                      />
                    </div>

                    <div>
                      <Label className="mb-1 block text-muted-foreground">
                        {t("newTask.checkCmdsLabel")}
                      </Label>
                      <Textarea
                        value={checkCmds}
                        onChange={(e) => setCheckCmds(e.target.value)}
                        placeholder="node --test"
                        className="[&_textarea]:min-h-14"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex flex-wrap gap-4">
                        <Label className="cursor-pointer">
                          <Checkbox
                            checked={approveDesign}
                            disabled={!includeDesign}
                            onCheckedChange={(c) => setApproveDesign(Boolean(c))}
                          />
                          <span>{t("newTask.approveDesign")}</span>
                        </Label>
                        <Label className="cursor-pointer">
                          <Checkbox
                            checked={humanReview}
                            onCheckedChange={(c) => setHumanReview(Boolean(c))}
                          />
                          <span>{t("newTask.humanReview")}</span>
                        </Label>
                      </div>

                      <div className="flex items-center gap-2">
                        <Label className="shrink-0 text-muted-foreground" htmlFor="sheet-max-rounds">
                          {t("newTask.maxRoundsLabel")}
                        </Label>
                        <Input
                          id="sheet-max-rounds"
                          size="compact"
                          type="number"
                          min="1"
                          step="1"
                          value={maxRounds}
                          onChange={(e) => setMaxRounds(e.target.value)}
                          placeholder={t("newTask.maxRoundsPlaceholder")}
                          className="w-24"
                        />
                      </div>
                    </div>
                  </div>
                </CollapsiblePanel>
              </Collapsible>

              {dryRunResult ? (
                <div
                  data-dry-run-preview
                  className="space-y-2 rounded-xl border border-border bg-[var(--code-background)] p-3 text-xs"
                >
                  <div className="font-semibold">
                    {t("newTask.dryRunPreview", {
                      role: dryRunResult.roleFocus
                        ? `${dryRunResult.role} · ${dryRunResult.roleFocus}`
                        : dryRunResult.role,
                      tool: `${dryRunResult.tool}${dryRunResult.model ? ` (${dryRunResult.model})` : ""}`,
                      steps: dryRunResult.steps,
                    })}
                  </div>
                  <pre className="max-h-44 overflow-auto whitespace-pre-wrap font-mono">
                    {dryRunResult.prompt}
                  </pre>
                </div>
              ) : null}
            </div>
          )}
        </DialogPanel>

        {(kind === "run" && gitRecovery) || error ? (
          <div className="space-y-2 border-t border-border/60 px-6 py-3">
            {kind === "run" && gitRecovery ? (
              <Alert variant="warning" data-git-recovery>
                <GitBranchIcon />
                <AlertTitle>
                  {gitRecovery.code === "NO_INITIAL_COMMIT"
                    ? t("newTask.errNoCommitTitle")
                    : t("newTask.errDirtyWorktreeTitle")}
                </AlertTitle>
                <AlertDescription className="space-y-2.5 pt-1">
                  <p>
                    {gitRecovery.code === "NO_INITIAL_COMMIT"
                      ? t("newTask.errNoCommitDesc")
                      : gitRecovery.userFiles.length === 0 && gitRecovery.crewFiles.length > 0
                        ? t("newTask.errDirtyCrewOnlyDesc", {
                            files: gitRecovery.crewFiles.join(", "),
                          })
                        : t("newTask.errDirtyUserDesc", {
                            files: gitRecovery.files.join(", "),
                          })}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {gitRecovery.code === "NO_INITIAL_COMMIT" ? (
                      <Button
                        type="button"
                        size="xs"
                        disabled={submitting}
                        onClick={() => void handleGitRecoverAndStart("initial-commit")}
                      >
                        {t("newTask.btnInitialCommitAndStart")}
                      </Button>
                    ) : (
                      <>
                        {gitRecovery.crewFiles.length > 0 ? (
                          <Button
                            type="button"
                            size="xs"
                            variant={gitRecovery.userFiles.length === 0 ? "default" : "outline"}
                            disabled={submitting}
                            onClick={() => void handleGitRecoverAndStart("commit-crew")}
                          >
                            {t("newTask.btnCommitCrewAndStart")}
                          </Button>
                        ) : null}
                        {gitRecovery.userFiles.length > 0 ? (
                          <Button
                            type="button"
                            size="xs"
                            disabled={submitting}
                            onClick={() => void handleGitRecoverAndStart("stash")}
                          >
                            {t("newTask.btnStashAndStart")}
                          </Button>
                        ) : null}
                      </>
                    )}
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {error ? (
              <Alert variant="error">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : null}

        <DialogFooter className="sm:justify-between">
          <div className="flex min-w-0 items-center">
            {loading ? (
              <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Spinner size="xs" /> Loading models…
              </span>
            ) : kind === "run" ? (
              <Button
                type="button"
                size="sm"
                variant="ghost-muted"
                data-dry-run-btn
                disabled={submitting || loading || relayBlocked || !relayGoal.trim()}
                onClick={() => void handleDryRun()}
              >
                <EyeIcon className="size-3.5" />
                <span>{t("newTask.dryRunBtn")}</span>
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              {t("common.cancel")}
            </Button>
            {kind === "meeting" ? (
              <Button
                type="button"
                disabled={submitting || loading || meetingBlocked || (!question.trim() && meetingAttachments.length === 0)}
                onClick={() => void handleCreateMeeting()}
              >
                <PlayIcon />
                <span>{submitting ? t("newTask.startingMeeting") : t("newTask.startMeetingBtn")}</span>
              </Button>
            ) : (
              <Button
                type="button"
                disabled={submitting || loading || relayBlocked || !relayGoal.trim()}
                onClick={() => void handleStartRelay()}
              >
                <PlayIcon />
                <span>{submitting ? t("newTask.startingRelay") : t("newTask.startRelayBtn")}</span>
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
