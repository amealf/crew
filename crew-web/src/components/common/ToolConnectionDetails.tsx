import { useState } from "react";
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  LockIcon,
  PenLineIcon,
  ShieldCheckIcon,
  TerminalIcon,
} from "lucide-react";
import { useI18n } from "~/i18n";
import type { MessageKey } from "~/i18n/messages";
import { resolveDetectedCliDefault } from "~/lib/models";
import { cn } from "~/lib/utils";
import type {
  CliDefaultModelsMap,
  ToolName,
  ToolOfficialDocLink,
  ToolProbeItem,
} from "~/types/crew";

export function formatAgentDisplayName(tool: ToolName): string {
  switch (tool) {
    case "agy":
      return "Gemini (agy)";
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "grok":
      return "Grok";
    default:
      return tool;
  }
}

export function formatCompactVersion(version: string | null | undefined): string | null {
  if (!version) return null;
  const trimmed = version.trim();
  if (!trimmed) return null;
  const match = /\b\d+\.\d+\.\d+(?:[-+.\w]*)?\b/.exec(trimmed);
  return match ? `v${match[0]}` : trimmed;
}

export function formatToolConnectionShort(
  item: ToolProbeItem,
  missingLabel: string,
  fallbackReadyLabel: string,
): string {
  if (!item.installed) return missingLabel;
  if (item.connection?.shortMethod) return item.connection.shortMethod;
  return fallbackReadyLabel;
}

function resolveDocLinkLabel(
  tool: ToolName,
  doc: ToolOfficialDocLink,
  t: (key: MessageKey) => string,
): string {
  if (doc.kind === "policy") {
    if (tool === "agy") return t("conn.doc_agy_policy");
    if (tool === "claude") return t("conn.doc_claude_policy");
  }
  switch (doc.kind) {
    case "acp":
      return t("conn.doc_acp");
    case "headless":
      return t("conn.doc_headless");
    case "auth":
      return t("conn.doc_auth");
    case "permissions":
      return t("conn.doc_permissions");
    case "sandbox":
      return t("conn.doc_sandbox");
    case "reference":
      return t("conn.doc_reference");
    default:
      return doc.kind;
  }
}

function resolveComplianceText(tool: ToolName, t: (key: MessageKey) => string): string | null {
  switch (tool) {
    case "claude":
      return t("conn.compliance_claude");
    case "codex":
      return t("conn.compliance_codex");
    case "agy":
      return t("conn.compliance_agy");
    case "grok":
      return t("conn.compliance_grok");
    default:
      return null;
  }
}

export function ToolConnectionDetailPanel({
  item,
  defaultModels,
  compact = false,
}: {
  item: ToolProbeItem;
  defaultModels?: CliDefaultModelsMap;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [copyError, setCopyError] = useState(false);
  const conn = item.connection;
  const detected = resolveDetectedCliDefault(item.tool, defaultModels);
  const complianceText = resolveComplianceText(item.tool, t);
  const hasProxyWarning = Boolean(conn?.proxyEnvVars && conn.proxyEnvVars.length > 0);
  const officialDocs = conn?.officialDocs ?? [];

  const handleCopyCommand = async (command: string) => {
    setCopyError(false);
    try {
      await navigator.clipboard.writeText(command);
      setCopiedCmd(command);
      window.setTimeout(() => setCopiedCmd((prev) => prev === command ? null : prev), 1500);
    } catch {
      setCopyError(true);
    }
  };

  const metaTiles: Array<{
    key: string;
    label: string;
    value: string;
    title?: string;
    mono?: boolean;
    spanFull?: boolean;
    warning?: boolean;
  }> = [];

  if (conn) {
    metaTiles.push({
      key: "transport",
      label: t("conn.transportLabel"),
      value: conn.transportLabel,
    });
    metaTiles.push({
      key: "auth",
      label: t("conn.authLabel"),
      value: conn.authLabel,
    });
  }

  if (item.installed && item.version && (!compact || !detected)) {
    metaTiles.push({
      key: "version",
      label: t("conn.versionLabel"),
      value: item.version,
      title: item.version,
      mono: true,
    });
  }

  if (item.installed && detected) {
    metaTiles.push({
      key: "model",
      label: t("conn.defaultModelLabel"),
      value: detected.label,
      title: detected.label,
    });
  }

  if (conn?.credentialSource) {
    // Span full width only when tile count would otherwise leave an orphan cell
    const wouldBeOdd = (metaTiles.length + 1) % 2 === 1;
    metaTiles.push({
      key: "credential",
      label: t("conn.credentialLabel"),
      value: conn.credentialSource,
      title: conn.credentialSource,
      mono: true,
      spanFull: wouldBeOdd,
    });
  }

  if (conn?.endpoint) {
    metaTiles.push({
      key: "endpoint",
      label: t("conn.endpointLabel"),
      value: conn.endpoint,
      title: conn.endpoint,
      mono: true,
      spanFull: true,
      warning: hasProxyWarning,
    });
  }

  if (hasProxyWarning && conn) {
    metaTiles.push({
      key: "proxy",
      label: t("conn.proxyWarningLabel"),
      value: conn.proxyEnvVars.join(", "),
      mono: true,
      spanFull: true,
      warning: true,
    });
  }

  return (
    <div
      data-connection-detail={item.tool}
      className={cn(
        "border-t border-border/60 text-[11.5px]",
        compact
          ? "space-y-2.5 bg-background/45 px-3 py-2.5"
          : "space-y-3 bg-[var(--surface-raised)]/45 px-4 py-3.5",
      )}
    >
      {!item.installed ? (
        <div className="flex items-start gap-2 rounded-lg border border-warning/35 bg-warning-surface/65 px-2.5 py-2 text-[11.5px] leading-snug text-warning-foreground">
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>{t("conn.notInstalledHint")}</span>
        </div>
      ) : null}

      {/* Zone 1: Official Compliance Basis + Clickable Provider Docs */}
      {complianceText || officialDocs.length > 0 ? (
        <div
          data-connection-compliance={item.tool}
          className={cn(
            "space-y-2 rounded-lg border px-2.5 py-2",
            hasProxyWarning
              ? "border-warning/35 bg-warning-surface/55"
              : "border-success/28 bg-success-surface/55",
          )}
        >
          <div className="flex items-center gap-1.5">
            {hasProxyWarning ? (
              <AlertTriangleIcon className="size-3.5 shrink-0 text-warning-foreground" />
            ) : (
              <ShieldCheckIcon className="size-3.5 shrink-0 text-success-foreground" />
            )}
            <span
              className={cn(
                "text-[11.5px] font-semibold",
                hasProxyWarning ? "text-warning-foreground" : "text-success-foreground",
              )}
            >
              {hasProxyWarning ? t("conn.proxyNoticeTitle") : t("conn.officialBadgeTitle")}
            </span>
          </div>

          {complianceText ? (
            <p className="text-[11.5px] leading-[1.55] text-foreground/85">{complianceText}</p>
          ) : null}

          {officialDocs.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {officialDocs.map((doc) => (
                <a
                  key={`${doc.kind}-${doc.url}`}
                  href={doc.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-connection-doc-link={doc.kind}
                  title={doc.url}
                  className="inline-flex items-center gap-1 rounded-md border border-border/75 bg-background/85 px-2 py-0.5 text-[11px] font-medium text-foreground/90 no-underline transition-colors hover:border-foreground/35 hover:bg-background hover:text-foreground"
                >
                  <span>{resolveDocLinkLabel(item.tool, doc, t)}</span>
                  <ExternalLinkIcon className="size-2.5 shrink-0 text-muted-foreground" />
                </a>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Zone 2: Structured 2-Column Metadata Grid */}
      {metaTiles.length > 0 ? (
        <div className="grid grid-cols-2 gap-1.5">
          {metaTiles.map((tile) => (
            <div
              key={tile.key}
              className={cn(
                "min-w-0 rounded-lg border px-2.5 py-1.5",
                tile.spanFull && "col-span-2",
                tile.warning
                  ? "border-warning/35 bg-warning-surface/40"
                  : "border-border/55 bg-background/70",
              )}
            >
              <div className="text-[10.5px] leading-tight text-muted-foreground">{tile.label}</div>
              <div
                title={tile.title ?? tile.value}
                className={cn(
                  "mt-0.5 truncate text-[11.5px] font-medium",
                  tile.mono && "font-mono text-[11px] font-normal",
                  tile.warning ? "text-warning-foreground" : "text-foreground/95",
                )}
              >
                {tile.value}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* Zone 3: Read vs Write Sandbox / Permission Split */}
      {conn ? (
        <div className="grid grid-cols-2 gap-1.5">
          <div className="min-w-0 rounded-lg border border-border/55 bg-background/70 px-2.5 py-1.5">
            <div className="flex items-center gap-1 text-[10.5px] text-muted-foreground">
              <LockIcon className="size-3 shrink-0" />
              <span>{t("conn.readScopeLabel")}</span>
            </div>
            <div className="mt-1 text-[11px] leading-snug text-foreground/90">
              {conn.sandboxRead}
            </div>
          </div>

          <div className="min-w-0 rounded-lg border border-border/55 bg-background/70 px-2.5 py-1.5">
            <div className="flex items-center gap-1 text-[10.5px] text-muted-foreground">
              <PenLineIcon className="size-3 shrink-0" />
              <span>{t("conn.writeScopeLabel")}</span>
            </div>
            <div className="mt-1 text-[11px] leading-snug text-foreground/90">
              {conn.sandboxWrite}
            </div>
          </div>
        </div>
      ) : null}

      {/* Zone 4: Invocation Command with Copy Button */}
      {[conn?.command, conn?.writeCommand].map((command, index) => command ? (
        <div className="space-y-1" key={command}>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-muted-foreground">
              <TerminalIcon className="size-3 shrink-0" />
              <span>{conn?.writeCommand ? (index ? "Workspace write" : "Read only") : t("conn.commandLabel")}</span>
            </span>
            <button
              type="button"
              onClick={() => void handleCopyCommand(command)}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {copiedCmd === command ? (
                <>
                  <CheckIcon className="size-3 text-success-foreground" />
                  <span className="text-success-foreground">{t("conn.copiedCmd")}</span>
                </>
              ) : (
                <>
                  <CopyIcon className="size-3" />
                  <span>{t("conn.copyCmd")}</span>
                </>
              )}
            </button>
          </div>
          <code className="block break-words rounded-lg border border-border/65 bg-[var(--code-background)] px-2.5 py-1.5 font-mono text-[10.5px] leading-relaxed text-foreground/90">
            {command}
          </code>
        </div>
      ) : null)}
      {copyError ? <p role="alert" className="text-xs">Select and copy the command manually.</p> : null}
    </div>
  );
}
