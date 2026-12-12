import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import {
  ParticipantListEditor,
  type ParticipantDraftRow,
} from "~/components/common/ParticipantListEditor";
import { formatAgentDisplayName } from "~/components/common/ToolConnectionDetails";
import { SetupOptions } from "./SetupOptions";
import { EnvironmentCheck } from "./EnvironmentCheck";
import { resolveInitialParticipants } from "~/lib/initialParticipants";
import { FolderBrowserView, useFolderBrowser } from "~/components/project/FolderInspectControl";
import { useI18n } from "~/i18n";
import { formatApiError } from "~/i18n/formatters";
import {
  formatWorkerSpec,
  isValidAgyModel,
  pickNextUnusedParticipant,
  reorderList,
} from "~/lib/models";
import { cn } from "~/lib/utils";
import { api } from "~/runtime/api";
import { normalizeProjectKey, useCrewStore } from "~/runtime/store";
import type { DefaultsInfo, EnvCheckResult } from "~/types/crew";

export function OnboardingWizard({
  open,
  onOpenChange,
  onComplete,
  onLater,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onComplete?: () => void;
  onLater?: () => void;
}) {
  const { t } = useI18n();
  const { meta, refreshLists } = useCrewStore(
    useShallow((s) => ({
      meta: s.meta,
      refreshLists: s.refreshLists,
    })),
  );
  const [step, setStep] = useState<1 | 2 | 3>(1);

  const [envLoading, setEnvLoading] = useState(true);
  const [envData, setEnvData] = useState<EnvCheckResult | null>(null);
  const [envError, setEnvError] = useState<string | null>(null);
  const envRequest = useRef(0);
  const loadEnv = useCallback(async (refresh: boolean) => {
    const id = ++envRequest.current;
    setEnvLoading(true);
    setEnvError(null);
    try {
      const result = await api.getEnv({ refresh });
      if (id === envRequest.current) setEnvData(result);
    } catch (err) {
      if (id === envRequest.current) setEnvError(formatApiError(err, t, "wizard.envFailed"));
    } finally {
      if (id === envRequest.current) setEnvLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!open || step !== 1) return;
    void loadEnv(Boolean(envRequest.current));
    // Switching back from an installer or sign-in window must bypass the environment cache.
    let timer: number;
    const recheck = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => void loadEnv(true), 120);
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      envRequest.current += 1;
      window.clearTimeout(timer);
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [open, step, loadEnv, meta?.cwd]);

  const folderBrowser = useFolderBrowser({
    open: open && step === 2,
    initialPath: meta?.cwd ?? "",
    onProjectReady: () => setStep(3),
  });

  const rowSeqRef = useRef(0);
  const participantsTouchedRef = useRef(false);
  const nextRowKey = () => `wiz-p-${++rowSeqRef.current}`;
  const [participants, setParticipants] = useState<ParticipantDraftRow[]>([]);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [defaults, setDefaults] = useState<DefaultsInfo | null>(null);
  const [retry, setRetry] = useState(0);
  const draftCwd = useRef("");
  const projectKey = normalizeProjectKey(meta?.cwd);

  useEffect(() => {
    if (!open || step !== 3 || !projectKey) return;
    let active = true;
    if (draftCwd.current !== projectKey) {
      draftCwd.current = projectKey;
      participantsTouchedRef.current = false;
      setParticipants([]);
    }
    setConfigError(null);
    setDefaults(null);
    api.getDefaults().then((result) => {
      if (!active) return;
      if (result.meetingConfigError) {
        setConfigError("Crew could not read .crew/meeting.yaml. Check that file and try again.");
        return;
      }
      if (!participantsTouchedRef.current) {
        setParticipants(resolveInitialParticipants(result).map((row) => ({ ...row, key: nextRowKey() })));
      }
      setDefaults(result);
    }).catch((err) => {
      if (active) setConfigError(formatApiError(err, t, "wizard.envFailed"));
    });
    return () => { active = false; };
  }, [open, step, projectKey, retry, t]);

  const installedToolSet = useMemo(() => {
    const tools = defaults?.tools ?? envData?.tools ?? [];
    return new Set(tools.filter((x) => x.installed).map((x) => x.tool));
  }, [defaults, envData]);
  const hasTools = Boolean(envData?.tools.some((tool) => tool.installed));
  const missing = [...new Set(participants.map((row) => row.tool))]
    .filter((tool) => tool !== "mock" && !installedToolSet.has(tool));
  const busy = savingConfig || folderBrowser.busy;

  const closeWizard = (complete: boolean) => {
    if (complete) onComplete?.();
    else onLater?.();
    onOpenChange(false);
  };

  const handleAddParticipant = () => {
    participantsTouchedRef.current = true;
    const next = pickNextUnusedParticipant(participants, installedToolSet);
    setParticipants((prev) => [...prev, { key: nextRowKey(), tool: next.tool, model: next.model }]);
  };

  const handleSaveConfig = async () => {
    if (!defaults || draftCwd.current !== projectKey) return;
    setConfigError(null);
    if (participants.length === 0) {
      setConfigError(t("wizard.errorMinOneTool"));
      return;
    }
    if (
      participants.some(
        (p) => p.tool === "agy" && Boolean(p.model.trim()) && !isValidAgyModel(p.model),
      )
    ) {
      setConfigError(t("models.errAgyGeminiOnly"));
      return;
    }
    const specs = participants.map((p) => formatWorkerSpec(p.tool, p.model));
    if (new Set(specs).size !== specs.length) {
      setConfigError(t("models.errDuplicateParticipant"));
      return;
    }
    setSavingConfig(true);
    try {
      if (participantsTouchedRef.current || defaults.projectConfigMtimes?.meetingYamlMs == null) {
        await api.saveMeetingConfig({ participants: specs });
        await refreshLists();
      }
      closeWizard(true);
    } catch (err) {
      setConfigError(formatApiError(err, t, "wizard.saveConfigFailed"));
    } finally {
      setSavingConfig(false);
    }
  };

  const handleStep2Continue = async () => {
    if (!folderBrowser.canConfirm) return;
    const selected = folderBrowser.inspectResult;
    if (projectKey && normalizeProjectKey(selected?.gitRoot ?? selected?.path) === projectKey) {
      setStep(3);
      return;
    }
    await folderBrowser.confirmSelection();
  };

  const handleUseCliDefaults = () => {
    participantsTouchedRef.current = true;
    setConfigError(null);
    setParticipants((rows) =>
      [...new Set(rows.map(({ tool }) => tool))].map((tool) => ({ key: nextRowKey(), tool, model: "" })),
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) closeWizard(false); }}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("wizard.title")}</DialogTitle>
          <DialogDescription>
            {step === 1
              ? "Start with one command-line tool (CLI). You can choose your project later."
              : step === 2
                ? "Select a folder for meetings or a Git repository for code relays."
                : "Review the agents and models for this project."}
          </DialogDescription>
        </DialogHeader>

        {/* Stepper tabs */}
        <div className="flex flex-wrap gap-4 border-b border-border px-6">
          {[
            { n: 1 as const, label: t("wizard.step1") },
            { n: 2 as const, label: t("wizard.step2") },
            { n: 3 as const, label: t("wizard.step3") },
          ].map((item) => (
            <button
              key={item.n}
              type="button"
              aria-current={step === item.n ? "step" : undefined}
              disabled={busy || item.n > step}
              onClick={() => setStep(item.n)}
              className={cn(
                "-mb-px cursor-pointer border-b-2 pt-1 pb-2.5 text-xs font-medium outline-none transition-colors",
                step === item.n
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
                "disabled:cursor-not-allowed disabled:opacity-50",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        <DialogPanel key={step}>
          {step === 1 ? (
            <div className="space-y-4">
              <SetupOptions crewRoot={envData?.crewRoot} loading={envLoading} />
              <EnvironmentCheck
                data={envData}
                loading={envLoading}
                error={envError}
                onRecheck={() => void loadEnv(true)}
              />
            </div>
          ) : step === 2 ? (
            <FolderBrowserView controller={folderBrowser} />
          ) : !defaults || draftCwd.current !== projectKey ? (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              {configError ? (
                <Button size="sm" variant="outline" onClick={() => setRetry((n) => n + 1)}>Try again</Button>
              ) : (
                <><Spinner size="sm" /> Loading project models…</>
              )}
            </div>
          ) : !installedToolSet.size && participants.length === 0 ? (
            <div className="space-y-3">
              <p className="text-sm">No CLI was detected for this project. Install one to choose a model.</p>
              <Button variant="outline" size="sm" onClick={() => setStep(1)}>Return to setup</Button>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">
                {t("wizard.step3Desc", { name: meta?.projectName ?? "" })}
              </p>

              <ParticipantListEditor
                rows={participants}
                installedTools={installedToolSet}
                defaultModels={defaults.defaultModels ?? meta?.defaultModels}
                allowMock={participants.some((row) => row.tool === "mock")}
                disabled={savingConfig}
                ariaPrefix="wizard-participant"
                onAdd={handleAddParticipant}
                onChangeRow={(key, next) => {
                  participantsTouchedRef.current = true;
                  setParticipants((prev) =>
                    prev.map((item) =>
                      item.key === key
                        ? { ...item, tool: next.tool, model: next.model }
                        : item,
                    ),
                  );
                }}
                onRemoveRow={(key) => {
                  participantsTouchedRef.current = true;
                  setParticipants((prev) => prev.filter((item) => item.key !== key));
                }}
                onReorder={(fromIdx, toIdx) => {
                  participantsTouchedRef.current = true;
                  setParticipants((prev) => reorderList(prev, fromIdx, toIdx));
                }}
              />
              {missing.length > 0 && (
                <p role="status" className="text-xs text-warning-foreground">
                  Not detected here: {missing.map(formatAgentDisplayName).join(", ")}. You can keep these project settings or change the selections.
                </p>
              )}
            </div>
          )}
        </DialogPanel>

        {step === 3 && configError ? (
          <div className="border-t border-border/60 px-6 py-2.5">
            <Alert variant="error">
              <AlertDescription>{configError}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        <DialogFooter className={step === 2 ? undefined : "sm:justify-between"}>
          {step === 1 ? (
            <>
              <Button type="button" variant="ghost-muted" onClick={() => closeWizard(false)}>
                {t("wizard.laterBtn")}
              </Button>
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                {hasTools && (
                  <Button type="button" variant="outline" onClick={() => closeWizard(true)}>
                    {meta?.hasProject ? "Keep current project" : "Finish without a project"}
                  </Button>
                )}
                <Button type="button" disabled={envLoading || !hasTools || !!envError} onClick={() => setStep(2)}>
                  <span>Choose project</span>
                  <ArrowRightIcon />
                </Button>
              </div>
            </>
          ) : step === 2 ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={folderBrowser.busy}
                onClick={() => setStep(1)}
              >
                <ArrowLeftIcon />
                <span>{t("wizard.prevStep")}</span>
              </Button>
              <Button
                type="button"
                disabled={!folderBrowser.canConfirm}
                onClick={() => void handleStep2Continue()}
              >
                <span>{folderBrowser.confirmKind === "meetings" ? "Open for meetings" : t("folder.continueBtn")}</span>
                <ArrowRightIcon />
              </Button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={savingConfig || !defaults || !participants.some((row) => row.model)}
                onClick={handleUseCliDefaults}
                className="cursor-pointer self-start text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline disabled:opacity-50 sm:self-center"
              >
                {t("wizard.useDefaultsLink")}
              </button>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingConfig}
                  onClick={() => setStep(2)}
                >
                  <ArrowLeftIcon />
                  <span>{t("wizard.prevStep")}</span>
                </Button>
                <Button
                  type="button"
                  disabled={savingConfig || !defaults || participants.length === 0}
                  onClick={() => void handleSaveConfig()}
                >
                  <span>{savingConfig ? t("wizard.savingBtn") : t("wizard.saveAndEnter")}</span>
                </Button>
              </div>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
