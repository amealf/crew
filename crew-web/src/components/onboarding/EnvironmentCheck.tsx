import { RefreshCwIcon } from "lucide-react";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { ProviderIcon } from "~/components/common/ProviderIcon";
import { formatAgentDisplayName, formatCompactVersion } from "~/components/common/ToolConnectionDetails";
import { cn } from "~/lib/utils";
import type { EnvCheckResult } from "~/types/crew";

export function EnvironmentCheck({
  data, loading, error, onRecheck,
}: {
  data: EnvCheckResult | null;
  loading: boolean;
  error: string | null;
  onRecheck: () => void;
}) {
  const count = data?.tools.filter(({ installed }) => installed).length ?? 0;
  return (
    <div className="space-y-2.5" aria-busy={loading}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium" role="status">
          {!data ? "Local tools" : count === 0 ? "Install one CLI to get started" :
            count === 1 ? "1 CLI installed · enough to start" : `${count} CLIs installed`}
        </h3>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={onRecheck}>
          <RefreshCwIcon className={cn(loading && "motion-safe:animate-spin")} />
          {loading ? "Checking…" : "Recheck"}
        </Button>
      </div>
      {error && (
        <Alert variant="error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!data && loading && (
        <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
          <Spinner size="sm" /> Checking Node.js, Git and model tools…
        </div>
      )}
      {data && (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            {data.tools.map((item) => (
              <div
                key={item.tool}
                className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs"
              >
                <ProviderIcon tool={item.tool} className="size-4" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{formatAgentDisplayName(item.tool)}</div>
                  <div className="truncate font-mono text-muted-foreground">
                    {formatCompactVersion(item.version) ?? item.tool}
                  </div>
                </div>
                <Badge size="sm" variant={item.installed ? "success" : "secondary"}>
                  {item.installed ? "Installed" : item.error ? "Check failed" : "Not detected"}
                </Badge>
              </div>
            ))}
          </div>
          <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
            <p>
              {count === 0 && "Use the setup prompt or follow a manual guide above. "}
              This check reads local versions. Sign-in and model access are unverified.
            </p>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              <span className={cn(!data.node.ok && "text-warning-foreground")}>
                Node.js {data.node.ok ? data.node.version : "20+ required"}
              </span>
              <span className={cn(!data.git.ok && "text-warning-foreground")}>
                {data.git.ok ? data.git.version?.replace(/^git version /i, "Git ") : "Install Git for code relays"}
              </span>
              {data.checkedAt && <span>Checked {new Date(data.checkedAt).toLocaleTimeString("en-US", {
                hour: "numeric", minute: "2-digit", second: "2-digit",
              })}</span>}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
