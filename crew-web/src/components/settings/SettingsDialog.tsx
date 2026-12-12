import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CompassIcon,
  FolderOpenIcon,
  MoonIcon,
  PowerIcon,
  SearchIcon,
  ShieldCheckIcon,
  SunIcon,
  SlidersHorizontalIcon,
  BotIcon,
  FolderCogIcon,
  StethoscopeIcon,
} from "lucide-react";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Label } from "~/components/ui/label";
import {
  ParticipantListEditor,
  type ParticipantDraftRow,
} from "~/components/common/ParticipantListEditor";
import { ProviderIcon } from "~/components/common/ProviderIcon";
import {
  ToolConnectionDetailPanel,
  formatAgentDisplayName,
  formatToolConnectionShort,
} from "~/components/common/ToolConnectionDetails";
import { WorkerModelPicker } from "~/components/common/WorkerModelPicker";
import { useI18n } from "~/i18n";
import { formatApiError } from "~/i18n/formatters";
import {
  RECOMMENDED_MEETING_PARTICIPANTS,
  RECOMMENDED_RELAY_ROLES,
  formatWorkerSpec,
  isValidAgyModel,
  pickNextUnusedParticipant,
  reorderList,
  resolveDetectedCliDefault,
} from "~/lib/models";
import { cn } from "~/lib/utils";
import { api } from "~/runtime/api";
import { useCrewStore } from "~/runtime/store";
import { resolveInitialParticipants } from "~/lib/initialParticipants";
import type { AgyAuthMode, DefaultsInfo, ToolName } from "~/types/crew";

interface RoleSelection {
  tool: ToolName;
  model: string;
}

type SettingsSectionKey = "general" | "models" | "workspace" | "diagnostics";

const SETTINGS_SECTIONS: Array<{
  key: SettingsSectionKey;
  label: "settings.sectionGeneral" | "settings.sectionModels" | "settings.sectionWorkspace" | "settings.sectionDiagnostics";
  icon: typeof SlidersHorizontalIcon;
}> = [
  { key: "general", label: "settings.sectionGeneral", icon: SlidersHorizontalIcon },
  { key: "models", label: "settings.sectionModels", icon: BotIcon },
  { key: "workspace", label: "settings.sectionWorkspace", icon: FolderCogIcon },
  { key: "diagnostics", label: "settings.sectionDiagnostics", icon: StethoscopeIcon },
];

export function SettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const diagnosticsTarget = useCrewStore((s) => s.diagnosticsTarget);
  const [section, setSection] = useState<SettingsSectionKey>(diagnosticsTarget ? "diagnostics" : "general");
  const {
    theme,
    setTheme,
    meta,
    sseConnected,
    setViewMode,
    setProjectDialogOpen,
    setOnboardingOpen,
    setDecisionsDialogOpen,
    setStopDialogOpen,
    refreshMeta,
    refreshLists,
  } = useCrewStore(
    useShallow((s) => ({
      theme: s.theme,
      setTheme: s.setTheme,
      meta: s.meta,
      sseConnected: s.sseConnected,
      setViewMode: s.setViewMode,
      setProjectDialogOpen: s.setProjectDialogOpen,
      setOnboardingOpen: s.setOnboardingOpen,
      setDecisionsDialogOpen: s.setDecisionsDialogOpen,
      setStopDialogOpen: s.setStopDialogOpen,
      refreshMeta: s.refreshMeta,
      refreshLists: s.refreshLists,
    })),
  );

  const [webSearch, setWebSearch] = useState<boolean>(meta?.preferences?.webSearch !== false);
  const [savingWebSearch, setSavingWebSearch] = useState(false);
  const [webSearchError, setWebSearchError] = useState<string | null>(null);

  const [autoStartEnabled, setAutoStartEnabled] = useState<boolean>(Boolean(meta?.service?.enabled));
  const [autoStartSupported, setAutoStartSupported] = useState<boolean>(meta?.service?.supported !== false);
  const [savingAutoStart, setSavingAutoStart] = useState(false);
  const [autoStartError, setAutoStartError] = useState<string | null>(null);

  const [agentAutoApprove, setAgentAutoApprove] = useState<boolean>(
    meta?.preferences?.agentAutoApproveDesign !== false,
  );
  const [agentAllowMerge, setAgentAllowMerge] = useState<boolean>(
    Boolean(meta?.preferences?.agentAllowMerge),
  );
  const [agentConductorMode, setAgentConductorMode] = useState<boolean>(
    meta?.preferences?.agentDefaultConductorMode !== false,
  );
  const [savingAgentPolicy, setSavingAgentPolicy] = useState(false);

  useEffect(() => {
    setWebSearch(meta?.preferences?.webSearch !== false);
    setAgentAutoApprove(meta?.preferences?.agentAutoApproveDesign !== false);
    setAgentAllowMerge(Boolean(meta?.preferences?.agentAllowMerge));
    setAgentConductorMode(meta?.preferences?.agentDefaultConductorMode !== false);
    if (meta?.service) {
      setAutoStartEnabled(Boolean(meta.service.enabled));
      setAutoStartSupported(Boolean(meta.service.supported));
    }
  }, [meta?.preferences, meta?.service, open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    api
      .getAutoStart()
      .then((res) => {
        if (!active) return;
        setAutoStartSupported(Boolean(res.supported));
        setAutoStartEnabled(Boolean(res.enabled));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open]);

  const handleToggleAutoStart = async (next: boolean) => {
    if (savingAutoStart || !autoStartSupported || next === autoStartEnabled) return;
    setAutoStartError(null);
    setAutoStartEnabled(next);
    setSavingAutoStart(true);
    try {
      const res = await api.setAutoStart(next);
      setAutoStartEnabled(Boolean(res.service.enabled));
      await refreshMeta();
    } catch (err) {
      setAutoStartEnabled(!next);
      setAutoStartError(formatApiError(err, t, "settings.autoStartSaveError"));
    } finally {
      setSavingAutoStart(false);
    }
  };

  const handleSaveAgentPref = async (patch: {
    agentAutoApproveDesign?: boolean;
    agentAllowMerge?: boolean;
    agentDefaultConductorMode?: boolean;
  }) => {
    if (savingAgentPolicy) return;
    setSavingAgentPolicy(true);
    if (patch.agentAutoApproveDesign !== undefined) setAgentAutoApprove(patch.agentAutoApproveDesign);
    if (patch.agentAllowMerge !== undefined) setAgentAllowMerge(patch.agentAllowMerge);
    if (patch.agentDefaultConductorMode !== undefined) setAgentConductorMode(patch.agentDefaultConductorMode);
    try {
      await api.savePreferences(patch);
      await refreshMeta();
    } catch {
      await refreshMeta();
    } finally {
      setSavingAgentPolicy(false);
    }
  };

  const handleToggleWebSearch = async (next: boolean) => {
    if (savingWebSearch || next === webSearch) return;
    setWebSearchError(null);
    setWebSearch(next);
    setSavingWebSearch(true);
    try {
      await api.savePreferences({ webSearch: next });
      await refreshMeta();
    } catch (err) {
      setWebSearch(!next);
      setWebSearchError(formatApiError(err, t, "settings.webSearchSaveError"));
    } finally {
      setSavingWebSearch(false);
    }
  };

  const [defaultsInfo, setDefaultsInfo] = useState<DefaultsInfo | null>(null);
  const rowSeqRef = useRef(0);
  const nextRowKey = () => `set-p-${++rowSeqRef.current}`;

  const [participants, setParticipants] = useState<ParticipantDraftRow[]>([]);
  const [designerRole, setDesignerRole] = useState<RoleSelection>({ ...RECOMMENDED_RELAY_ROLES.designer });
  const [builderRole, setBuilderRole] = useState<RoleSelection>({ ...RECOMMENDED_RELAY_ROLES.builder });
  const [reviewerRole, setReviewerRole] = useState<RoleSelection>({ ...RECOMMENDED_RELAY_ROLES.reviewer });
  const [savingModels, setSavingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelsSaved, setModelsSaved] = useState(false);
  const [expandedDiagTool, setExpandedDiagTool] = useState<ToolName | null>(
    diagnosticsTarget === "all" ? null : diagnosticsTarget,
  );
  const [defaultsError, setDefaultsError] = useState<string | null>(null);

  const applyRecommendedPresetToDraft = (res: DefaultsInfo | null) => {
    const presetParticipants = res?.recommendedPreset?.participants?.length
      ? res.recommendedPreset.participants
      : RECOMMENDED_MEETING_PARTICIPANTS;
    setParticipants(
      presetParticipants.map((p) => ({
        key: nextRowKey(),
        tool: p.tool,
        model: p.model ?? "",
      })),
    );
    const presetRoles = res?.recommendedPreset?.relayRoles ?? RECOMMENDED_RELAY_ROLES;
    setDesignerRole({
      tool: presetRoles.designer.tool,
      model: presetRoles.designer.model ?? "",
    });
    setBuilderRole({
      tool: presetRoles.builder.tool,
      model: presetRoles.builder.model ?? "",
    });
    setReviewerRole({
      tool: presetRoles.reviewer.tool,
      model: presetRoles.reviewer.model ?? "",
    });
    setModelsError(null);
    setModelsSaved(false);
  };

  useEffect(() => {
    if (!open) return;
    let active = true;
    setModelsError(null);
    setModelsSaved(false);
    setDefaultsInfo(null);
    setDefaultsError(null);
    api
      .getDefaults()
      .then((res) => {
        if (!active) return;
        setDefaultsInfo(res);
        setParticipants(resolveInitialParticipants(res).map((p) => ({ ...p, key: nextRowKey() })));
        const rr = res.relayRoles ?? res.recommendedPreset?.relayRoles ?? RECOMMENDED_RELAY_ROLES;
        setDesignerRole({
          tool: rr.designer.tool,
          model: rr.designer.model ?? "",
        });
        setBuilderRole({
          tool: rr.builder.tool,
          model: rr.builder.model ?? "",
        });
        setReviewerRole({
          tool: rr.reviewer.tool,
          model: rr.reviewer.model ?? "",
        });
      })
      .catch((err) => {
        if (active) setDefaultsError(formatApiError(err, t, "newTask.loadError"));
      });
    return () => {
      active = false;
    };
  }, [open, meta?.cwd, t]);

  const installedToolSet = useMemo(() => {
    if (!defaultsInfo) return undefined;
    return new Set<string>(defaultsInfo.tools.filter((x) => x.installed).map((x) => x.tool));
  }, [defaultsInfo]);

  const handleAddParticipant = () => {
    const next = pickNextUnusedParticipant(participants, installedToolSet);
    setParticipants((prev) => [...prev, { key: nextRowKey(), tool: next.tool, model: next.model }]);
    setModelsSaved(false);
  };

  const specs = participants.map((p) => formatWorkerSpec(p.tool, p.model));
  const relayRoles = {
    designer: formatWorkerSpec(designerRole.tool, designerRole.model),
    builder: formatWorkerSpec(builderRole.tool, builderRole.model),
    reviewer: formatWorkerSpec(reviewerRole.tool, reviewerRole.model),
  };
  const savedRoles = defaultsInfo?.relayRoles ?? defaultsInfo?.recommendedPreset?.relayRoles ?? RECOMMENDED_RELAY_ROLES;
  const rolesChanged = (["designer", "builder", "reviewer"] as const).some((key) =>
    relayRoles[key] !== formatWorkerSpec(savedRoles[key].tool, savedRoles[key].model ?? ""),
  );
  const initialSpecs = defaultsInfo
    ? resolveInitialParticipants(defaultsInfo).map((p) => formatWorkerSpec(p.tool, p.model))
    : [];
  const participantsChanged = specs.length !== initialSpecs.length ||
    specs.some((spec, index) => spec !== initialSpecs[index]);

  const handleSaveModels = async () => {
    setModelsError(null);
    setModelsSaved(false);
    if (!meta?.hasProject) {
      setModelsError(t("settings.needProjectModels"));
      return;
    }
    if (participantsChanged && participants.length === 0) {
      setModelsError(t("wizard.errorMinOneTool"));
      return;
    }
    if (participantsChanged && new Set(specs).size !== specs.length) {
      setModelsError(t("models.errDuplicateParticipant"));
      return;
    }
    const allRoles = [
      ...(participantsChanged ? participants : []),
      ...(rolesChanged ? [designerRole, builderRole, reviewerRole] : []),
    ];
    if (allRoles.some((r) => r.tool === "agy" && r.model.trim() && !isValidAgyModel(r.model))) {
      setModelsError(t("models.errAgyGeminiOnly"));
      return;
    }
    setSavingModels(true);
    try {
      const updated = await api.saveDefaults({
        ...(participantsChanged ? { participants: specs } : {}),
        ...(rolesChanged ? { relayRoles } : {}),
      });
      setDefaultsInfo(updated);
      setModelsSaved(true);
      await refreshLists();
    } catch (err) {
      setModelsError(formatApiError(err, t, "wizard.saveConfigFailed"));
    } finally {
      setSavingModels(false);
    }
  };

  const agyAuthLabel = (mode: AgyAuthMode | undefined) => {
    switch (mode) {
      case "gemini-api-key":
        return t("wizard.agyAuthApiKey");
      case "oauth-business":
        return t("wizard.agyAuthVertex");
      default:
        return t("wizard.agyAuthOauth");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("settings.title")}</DialogTitle>
          <DialogDescription>{t("settings.desc")}</DialogDescription>
        </DialogHeader>

        <div className="flex h-[min(64vh,600px)] min-h-0 flex-1 border-t border-border/70">
        <nav
          aria-label={t("settings.title")}
          className="flex w-44 shrink-0 flex-col gap-0.5 border-r border-border/70 p-2"
        >
          {SETTINGS_SECTIONS.map((sec) => (
            <button
              key={sec.key}
              type="button"
              data-settings-nav={sec.key}
              aria-current={section === sec.key ? "page" : undefined}
              onClick={() => setSection(sec.key)}
              className={cn(
                "flex h-8 cursor-pointer items-center gap-2 rounded-md px-2.5 text-left text-[13px] transition-colors",
                section === sec.key
                  ? "bg-accent font-medium text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              <sec.icon className="size-4 shrink-0" />
              <span className="truncate">{t(sec.label)}</span>
            </button>
          ))}
        </nav>
        <DialogPanel className="min-w-0 flex-1 space-y-5 p-5 pt-5!">
          {/* General & Appearance */}
          <section className={cn("space-y-3", section !== "general" && "hidden")}>
            <h3 className="text-sm font-semibold text-foreground">
              {t("settings.sectionGeneral")}
            </h3>
            <div className="divide-y divide-border/70 rounded-xl border border-border bg-card">
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {t("settings.themeLabel")}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t("settings.themeDesc")}
                  </p>
                </div>
                <div className="inline-flex shrink-0 items-center rounded-lg border border-border bg-background p-0.5">
                  <button
                    type="button"
                    aria-pressed={theme === "dark"}
                    onClick={() => setTheme("dark")}
                    className={cn(
                      "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
                      theme === "dark"
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <MoonIcon className="size-3.5" />
                    <span>{t("settings.themeDark")}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={theme === "light"}
                    onClick={() => setTheme("light")}
                    className={cn(
                      "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
                      theme === "light"
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <SunIcon className="size-3.5" />
                    <span>{t("settings.themeLight")}</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <SearchIcon className="size-4 text-muted-foreground" />
                    <span>{t("settings.webSearchLabel")}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t("settings.webSearchDesc")}
                  </p>
                  {webSearchError ? (
                    <p className="mt-1 text-xs text-destructive-foreground">{webSearchError}</p>
                  ) : null}
                </div>
                <div className="inline-flex shrink-0 items-center rounded-lg border border-border bg-background p-0.5">
                  <button
                    type="button"
                    data-web-search-on
                    disabled={savingWebSearch}
                    aria-pressed={webSearch}
                    onClick={() => void handleToggleWebSearch(true)}
                    className={cn(
                      "h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-50",
                      webSearch
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t("settings.webSearchOn")}
                  </button>
                  <button
                    type="button"
                    data-web-search-off
                    disabled={savingWebSearch}
                    aria-pressed={!webSearch}
                    onClick={() => void handleToggleWebSearch(false)}
                    className={cn(
                      "h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-50",
                      !webSearch
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t("settings.webSearchOff")}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <PowerIcon className="size-4 text-muted-foreground" />
                    <span>{t("settings.autoStartLabel")}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {autoStartSupported
                      ? t("settings.autoStartDesc")
                      : t("settings.autoStartUnsupported")}
                  </p>
                  {autoStartError ? (
                    <p className="mt-1 text-xs text-destructive-foreground">{autoStartError}</p>
                  ) : null}
                </div>
                <div className="inline-flex shrink-0 items-center rounded-lg border border-border bg-background p-0.5">
                  <button
                    type="button"
                    data-testid="settings-autostart-on"
                    disabled={savingAutoStart || !autoStartSupported}
                    aria-pressed={autoStartEnabled}
                    onClick={() => void handleToggleAutoStart(true)}
                    className={cn(
                      "h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-50",
                      autoStartEnabled
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t("settings.autoStartOn")}
                  </button>
                  <button
                    type="button"
                    data-testid="settings-autostart-off"
                    disabled={savingAutoStart || !autoStartSupported}
                    aria-pressed={!autoStartEnabled}
                    onClick={() => void handleToggleAutoStart(false)}
                    className={cn(
                      "h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-50",
                      !autoStartEnabled
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t("settings.autoStartOff")}
                  </button>
                </div>
              </div>
            </div>

            {/* AI Orchestration Console & Guardrails */}
            <h3 className="pt-2 text-sm font-semibold text-foreground">
              {t("settings.agentConsoleSection")}
            </h3>
            <div className="divide-y divide-border/70 rounded-xl border border-border bg-card">
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <BotIcon className="size-4 text-muted-foreground" />
                    <span>/agent</span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t("settings.agentConsoleDesc")}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="settings-open-agent-console"
                  onClick={() => {
                    onOpenChange(false);
                    setViewMode("agent");
                  }}
                >
                  <BotIcon className="size-3.5" />
                  <span>{t("settings.openAgentConsoleBtn")}</span>
                </Button>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {t("settings.agentConductorModeLabel")}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t("settings.agentConductorModeDesc")}
                  </p>
                </div>
                <div className="inline-flex shrink-0 items-center rounded-lg border border-border bg-background p-0.5">
                  <button
                    type="button"
                    disabled={savingAgentPolicy}
                    aria-pressed={agentConductorMode}
                    onClick={() => void handleSaveAgentPref({ agentDefaultConductorMode: true })}
                    className={cn(
                      "h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors",
                      agentConductorMode
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t("settings.autoStartOn")}
                  </button>
                  <button
                    type="button"
                    disabled={savingAgentPolicy}
                    aria-pressed={!agentConductorMode}
                    onClick={() => void handleSaveAgentPref({ agentDefaultConductorMode: false })}
                    className={cn(
                      "h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors",
                      !agentConductorMode
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t("settings.autoStartOff")}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {t("settings.agentAutoApproveLabel")}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t("settings.agentAutoApproveDesc")}
                  </p>
                </div>
                <div className="inline-flex shrink-0 items-center rounded-lg border border-border bg-background p-0.5">
                  <button
                    type="button"
                    disabled={savingAgentPolicy}
                    aria-pressed={agentAutoApprove}
                    onClick={() => void handleSaveAgentPref({ agentAutoApproveDesign: true })}
                    className={cn(
                      "h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors",
                      agentAutoApprove
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t("settings.autoStartOn")}
                  </button>
                  <button
                    type="button"
                    disabled={savingAgentPolicy}
                    aria-pressed={!agentAutoApprove}
                    onClick={() => void handleSaveAgentPref({ agentAutoApproveDesign: false })}
                    className={cn(
                      "h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors",
                      !agentAutoApprove
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t("settings.autoStartOff")}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {t("settings.agentAllowMergeLabel")}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t("settings.agentAllowMergeDesc")}
                  </p>
                </div>
                <div className="inline-flex shrink-0 items-center rounded-lg border border-border bg-background p-0.5">
                  <button
                    type="button"
                    disabled={savingAgentPolicy}
                    aria-pressed={agentAllowMerge}
                    onClick={() => void handleSaveAgentPref({ agentAllowMerge: true })}
                    className={cn(
                      "h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors",
                      agentAllowMerge
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t("settings.autoStartOn")}
                  </button>
                  <button
                    type="button"
                    disabled={savingAgentPolicy}
                    aria-pressed={!agentAllowMerge}
                    onClick={() => void handleSaveAgentPref({ agentAllowMerge: false })}
                    className={cn(
                      "h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors",
                      !agentAllowMerge
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t("settings.autoStartOff")}
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Default Models (single source of truth for Meeting & Relay) */}
          <section className={cn("space-y-3", section !== "models" && "hidden")}>
            <h3 className="text-sm font-semibold text-foreground">
              {t("settings.sectionModels")}
            </h3>
            <div className="space-y-4 rounded-xl border border-border bg-card p-4">
              {!meta?.hasProject ? (
                <p className="text-xs text-muted-foreground">{t("settings.needProjectModels")}</p>
              ) : !defaultsInfo ? (
                <p className="text-xs text-muted-foreground">{defaultsError ?? t("newTask.loading")}</p>
              ) : (
                <>
                  <ParticipantListEditor
                    rows={participants}
                    label={t("settings.meetingModelsLabel")}
                    installedTools={installedToolSet}
                    defaultModels={defaultsInfo?.defaultModels ?? meta?.defaultModels}
                    disabled={savingModels}
                    ariaPrefix="settings-participant"
                    onAdd={handleAddParticipant}
                    onChangeRow={(key, next) => {
                      setModelsSaved(false);
                      setParticipants((prev) =>
                        prev.map((item) =>
                          item.key === key
                            ? { ...item, tool: next.tool, model: next.model }
                            : item,
                        ),
                      );
                    }}
                    onRemoveRow={(key) => {
                      setModelsSaved(false);
                      setParticipants((prev) => prev.filter((item) => item.key !== key));
                    }}
                    onReorder={(fromIdx, toIdx) => {
                      setModelsSaved(false);
                      setParticipants((prev) => reorderList(prev, fromIdx, toIdx));
                    }}
                  />

                  <div className="space-y-2 border-t border-border/60 pt-3">
                    <Label className="text-xs text-muted-foreground">
                      {t("settings.relayRolesLabel")}
                    </Label>
                    <div className="space-y-2 rounded-lg border border-border/70 bg-[var(--surface-raised)] p-2.5 text-xs">
                      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
                        <Label className="w-28 shrink-0 text-muted-foreground">
                          {t("newTask.designerLabel")}
                        </Label>
                        <WorkerModelPicker
                          tool={designerRole.tool}
                          model={designerRole.model}
                          installedTools={installedToolSet}
                          defaultModels={defaultsInfo?.defaultModels ?? meta?.defaultModels}
                          ariaPrefix="settings-designer"
                          onChange={(next) => {
                            setModelsSaved(false);
                            setDesignerRole(next);
                          }}
                          className="flex-1"
                        />
                      </div>
                      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
                        <Label className="w-28 shrink-0 text-muted-foreground">
                          {t("newTask.builderLabel")}
                        </Label>
                        <WorkerModelPicker
                          tool={builderRole.tool}
                          model={builderRole.model}
                          installedTools={installedToolSet}
                          defaultModels={defaultsInfo?.defaultModels ?? meta?.defaultModels}
                          ariaPrefix="settings-builder"
                          onChange={(next) => {
                            setModelsSaved(false);
                            setBuilderRole(next);
                          }}
                          className="flex-1"
                        />
                      </div>
                      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
                        <Label className="w-28 shrink-0 text-muted-foreground">
                          {t("newTask.reviewerLabel")}
                        </Label>
                        <WorkerModelPicker
                          tool={reviewerRole.tool}
                          model={reviewerRole.model}
                          installedTools={installedToolSet}
                          defaultModels={defaultsInfo?.defaultModels ?? meta?.defaultModels}
                          ariaPrefix="settings-reviewer"
                          onChange={(next) => {
                            setModelsSaved(false);
                            setReviewerRole(next);
                          }}
                          className="flex-1"
                        />
                      </div>
                    </div>
                  </div>

                  {modelsError ? (
                    <Alert variant="error">
                      <AlertDescription>{modelsError}</AlertDescription>
                    </Alert>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={savingModels}
                        onClick={() => applyRecommendedPresetToDraft(defaultsInfo)}
                      >
                        {t("settings.applyRecommendedBtn")}
                      </Button>
                      {modelsSaved ? (
                        <span className="inline-flex items-center gap-1 text-xs text-success-foreground">
                          <CheckIcon className="size-3.5" />
                          <span>{t("settings.modelsSaved")}</span>
                        </span>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={savingModels || (!participantsChanged && !rolesChanged)}
                      onClick={() => void handleSaveModels()}
                    >
                      {savingModels ? t("settings.savingModels") : t("settings.saveModelsBtn")}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </section>

          {/* Workspace */}
          <section className={cn("space-y-3", section !== "workspace" && "hidden")}>
            <h3 className="text-sm font-semibold text-foreground">
              {t("settings.sectionWorkspace")}
            </h3>
            <div className="divide-y divide-border/70 rounded-xl border border-border bg-card">
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {t("settings.projectLabel")}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                    {meta?.hasProject ? meta.cwd : t("settings.noProjectPath")}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onOpenChange(false);
                    setViewMode("full");
                    setProjectDialogOpen(true);
                  }}
                >
                  <FolderOpenIcon className="size-3.5" />
                  <span>{t("settings.switchProject")}</span>
                </Button>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {t("settings.wizardLabel")}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t("settings.wizardDesc")}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onOpenChange(false);
                    setViewMode("full");
                    setOnboardingOpen(true);
                  }}
                >
                  <CompassIcon className="size-3.5" />
                  <span>{t("settings.openWizard")}</span>
                </Button>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {t("settings.decisionsLabel")}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t("settings.decisionsDesc")}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!meta?.hasProject}
                  onClick={() => {
                    onOpenChange(false);
                    setViewMode("full");
                    setDecisionsDialogOpen(true);
                  }}
                >
                  <BookOpenIcon className="size-3.5" />
                  <span>{t("settings.openDecisions")}</span>
                </Button>
              </div>
            </div>
          </section>

          {/* Diagnostics & Local Service */}
          <section className={cn("space-y-3", section !== "diagnostics" && "hidden")}>
            <h3 className="text-sm font-semibold text-foreground">
              {t("settings.sectionDiagnostics")}
            </h3>
            <div className="divide-y divide-border/70 rounded-xl border border-border bg-card">
              <div className="space-y-2.5 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <ShieldCheckIcon className="size-4 text-muted-foreground" />
                    <span>{t("settings.agentConnectionsTitle")}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t("settings.agentConnectionsDesc")}
                    {defaultsInfo?.proxyEnvWarnings && defaultsInfo.proxyEnvWarnings.length > 0
                      ? ` · ${t("settings.proxyWarningBadge", {
                          vars: defaultsInfo.proxyEnvWarnings.join(", "),
                        })}`
                      : ""}
                  </p>
                </div>

                {defaultsError ? <p role="alert" className="text-xs text-destructive-foreground">{defaultsError}</p> : null}
                {defaultsInfo ? (
                  <div className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/75 bg-background/50">
                    {defaultsInfo.tools.map((item) => {
                      const detected = resolveDetectedCliDefault(
                        item.tool,
                        defaultsInfo.defaultModels,
                      );
                      const isExpanded = expandedDiagTool === item.tool;
                      const methodText =
                        item.installed && item.tool === "agy" && !item.connection
                          ? `${(defaultsInfo.agyTransport ?? "acp").toUpperCase()} · ${agyAuthLabel(defaultsInfo.agyAuthMode)}`
                          : formatToolConnectionShort(
                              item,
                              t("sidebar.connectionsMissing"),
                              t("sidebar.connectionsInstalled"),
                            );
                      return (
                        <div key={item.tool}>
                          <button
                            type="button"
                            data-settings-tool={item.tool}
                            aria-expanded={isExpanded}
                            onClick={() =>
                              setExpandedDiagTool((prev) => (prev === item.tool ? null : item.tool))
                            }
                            className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-accent/55"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <ProviderIcon tool={item.tool} className="size-4 shrink-0" />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-foreground">
                                  <span>{formatAgentDisplayName(item.tool)}</span>
                                  {item.installed && item.version ? (
                                    <span className="font-mono text-[11px] font-normal text-muted-foreground">
                                      {item.version}
                                    </span>
                                  ) : null}
                                  {item.installed && detected ? (
                                    <span className="text-[11px] font-normal text-muted-foreground">
                                      · {detected.label}
                                    </span>
                                  ) : null}
                                </div>
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              <span
                                data-settings-agy-auth={item.tool === "agy" ? "" : undefined}
                                className={cn(
                                  "rounded-md border px-2 py-0.5 font-mono text-[11px]",
                                  item.installed
                                    ? "border-border bg-card text-foreground"
                                    : "border-border/60 bg-secondary/50 text-muted-foreground",
                                )}
                              >
                                {methodText}
                              </span>
                              {isExpanded ? (
                                <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                              ) : (
                                <ChevronRightIcon className="size-3.5 text-muted-foreground" />
                              )}
                            </div>
                          </button>

                          {isExpanded ? (
                            <ToolConnectionDetailPanel
                              item={item}
                              defaultModels={defaultsInfo.defaultModels}
                            />
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {t("settings.serverStatusLabel")}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span
                      className={cn(
                        "inline-block size-2 rounded-full",
                        sseConnected ? "bg-success" : "bg-warning",
                      )}
                    />
                    <span>
                      {sseConnected
                        ? t("settings.serverConnected")
                        : t("settings.serverReconnecting")}
                    </span>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="destructive-outline"
                  onClick={() => {
                    onOpenChange(false);
                    setViewMode("full");
                    setStopDialogOpen(true);
                  }}
                >
                  <PowerIcon className="size-3.5" />
                  <span>{t("settings.stopServerBtn")}</span>
                </Button>
              </div>
            </div>
          </section>
        </DialogPanel>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
