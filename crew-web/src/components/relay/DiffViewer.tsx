import { useEffect, useMemo, useState } from "react";
import { Columns2Icon, FileCode2Icon, Rows3Icon, XIcon } from "lucide-react";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useI18n } from "~/i18n";
import { cn } from "~/lib/utils";
import { api } from "~/runtime/api";

interface DiffLine {
  type: "context" | "add" | "del" | "meta";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

interface ParsedFileDiff {
  path: string;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

function parseUnifiedDiff(patch: string): ParsedFileDiff[] {
  const files: ParsedFileDiff[] = [];
  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  let current: ParsedFileDiff | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldCursor = 0;
  let newCursor = 0;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      if (current) files.push(current);
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      current = {
        path: match?.[2] ?? line.slice(11),
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      currentHunk = null;
      continue;
    }
    if (!current) continue;
    if (line.startsWith("+++ b/")) {
      current.path = line.slice(6);
      continue;
    }
    if (
      line.startsWith("--- ") ||
      line.startsWith("index ") ||
      line.startsWith("new file ") ||
      line.startsWith("deleted file ")
    ) {
      continue;
    }
    const hunkMatch = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (hunkMatch) {
      oldCursor = Number(hunkMatch[1]);
      newCursor = Number(hunkMatch[2]);
      currentHunk = { header: line, lines: [] };
      current.hunks.push(currentHunk);
      continue;
    }
    if (!currentHunk) continue;
    if (line.startsWith("+")) {
      current.additions += 1;
      currentHunk.lines.push({ type: "add", oldLine: null, newLine: newCursor++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      current.deletions += 1;
      currentHunk.lines.push({ type: "del", oldLine: oldCursor++, newLine: null, text: line.slice(1) });
    } else if (line.startsWith("\\")) {
      currentHunk.lines.push({ type: "meta", oldLine: null, newLine: null, text: line });
    } else {
      const text = line.startsWith(" ") ? line.slice(1) : line;
      currentHunk.lines.push({ type: "context", oldLine: oldCursor++, newLine: newCursor++, text });
    }
  }
  if (current) files.push(current);
  return files;
}

export function DiffViewer({
  runId,
  availableRounds,
  activeRound,
  onRoundChange,
  onClose,
  inline = false,
}: {
  runId: string;
  availableRounds: number[];
  activeRound: number;
  onRoundChange: (round: number) => void;
  onClose?: () => void;
  inline?: boolean;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<"unified" | "split">("unified");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [patch, setPatch] = useState("");
  const [truncated, setTruncated] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);

  const roundAvailable = availableRounds.includes(activeRound);

  useEffect(() => {
    if (!roundAvailable) return;
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getRunFile(runId, `checks/diff-${activeRound}.patch`)
      .then((res) => {
        if (!active) return;
        setPatch(res.content);
        setTruncated(res.truncated);
        setSelectedFile(null);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : t("diff.loadError"));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [runId, activeRound, roundAvailable]);

  const parsedFiles = useMemo(() => parseUnifiedDiff(patch), [patch]);
  const shownFiles = selectedFile
    ? parsedFiles.filter((f) => f.path === selectedFile)
    : parsedFiles;

  return (
    <div
      className={cn(
        "flex flex-col bg-card",
        inline
          ? "min-h-[420px] w-full overflow-hidden rounded-2xl border border-border/80"
          : "h-full w-[44vw] min-w-[340px] max-w-[700px] shrink-0 border-l border-border",
      )}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <FileCode2Icon className="size-4 text-muted-foreground" />
          <span className="text-sm font-semibold">{t("diff.headerTitle")}</span>
          {availableRounds.length > 0 ? (
            <Select
              value={String(activeRound)}
              onValueChange={(v) => v && onRoundChange(Number(v))}
            >
              <SelectTrigger size="xs" className="w-28">
                <SelectValue>{t("diff.roundOption", { n: activeRound })}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {availableRounds.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {t("diff.roundOption", { n })}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          <ToggleGroup
            value={[mode]}
            onValueChange={(vals) => {
              const next = vals[0] as "unified" | "split" | undefined;
              if (next) setMode(next);
            }}
          >
            <Toggle value="unified" size="xs" title={t("diff.unifiedTitle")}>
              <Rows3Icon />
            </Toggle>
            <Toggle value="split" size="xs" title={t("diff.splitTitle")}>
              <Columns2Icon />
            </Toggle>
          </ToggleGroup>
          {!inline && onClose ? (
            <Button size="icon-xs" variant="ghost-muted" onClick={onClose} aria-label={t("common.close")}>
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
      </div>

      {/* File chips */}
      {parsedFiles.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-card px-3 py-2">
          <Button
            size="micro"
            variant={selectedFile === null ? "secondary" : "ghost"}
            className={selectedFile === null ? "border-border font-medium" : "text-muted-foreground"}
            onClick={() => setSelectedFile(null)}
          >
            {t("diff.allFiles", { count: parsedFiles.length })}
          </Button>
          {parsedFiles.map((file) => (
            <Button
              key={file.path}
              size="micro"
              variant={selectedFile === file.path ? "secondary" : "ghost"}
              onClick={() => setSelectedFile(file.path)}
              className={cn(
                "max-w-52 font-mono",
                selectedFile === file.path ? "border-border font-medium" : "text-muted-foreground",
              )}
            >
              <span className="truncate">{file.path}</span>
              <span className="text-[10px] opacity-80">
                +{file.additions}/-{file.deletions}
              </span>
            </Button>
          ))}
        </div>
      ) : null}

      {/* Body */}
      <ScrollArea className="flex-1">
        <div className="space-y-4 p-3">
          {availableRounds.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {t("diff.emptyRounds")}
            </p>
          ) : loading ? (
            <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
              <Spinner size="sm" />
              <span>{t("diff.loadingRound", { round: activeRound })}</span>
            </div>
          ) : error ? (
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : !patch.trim() ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("diff.noChanges")}
            </p>
          ) : (
            <>
              {truncated ? (
                <Alert variant="warning">
                  <AlertDescription>{t("diff.truncatedNotice")}</AlertDescription>
                </Alert>
              ) : null}

              {shownFiles.length === 0 ? (
                <pre className="overflow-auto rounded-lg border border-border bg-[var(--code-background)] p-3 font-mono text-xs">
                  {patch}
                </pre>
              ) : (
                shownFiles.map((file) => (
                  <div
                    key={file.path}
                    className="overflow-hidden rounded-lg border border-border bg-card"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-border bg-[var(--surface-raised)] px-3 py-1.5 font-mono text-xs">
                      <span className="truncate font-semibold">{file.path}</span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Badge size="sm" variant="success">
                          +{file.additions}
                        </Badge>
                        <Badge size="sm" variant="error">
                          -{file.deletions}
                        </Badge>
                      </div>
                    </div>

                    <div className="overflow-x-auto font-mono text-xs leading-5">
                      {file.hunks.map((hunk, hIdx) => (
                        <div key={hIdx}>
                          <div className="border-y border-border/60 bg-muted px-3 py-0.5 text-[11px] text-muted-foreground">
                            {hunk.header}
                          </div>
                          {mode === "unified" ? (
                            hunk.lines.map((line, lIdx) => (
                              <div
                                key={lIdx}
                                className={cn(
                                  "flex whitespace-pre",
                                  line.type === "add" &&
                                    "bg-diff-addition/12 text-diff-addition-foreground",
                                  line.type === "del" &&
                                    "bg-diff-deletion/12 text-diff-deletion-foreground",
                                  line.type === "meta" && "text-muted-foreground",
                                )}
                              >
                                <span className="w-10 shrink-0 select-none border-r border-border/50 px-1.5 text-right text-[10px] text-muted-foreground">
                                  {line.oldLine ?? ""}
                                </span>
                                <span className="w-10 shrink-0 select-none border-r border-border/50 px-1.5 text-right text-[10px] text-muted-foreground">
                                  {line.newLine ?? ""}
                                </span>
                                <span className="w-5 shrink-0 select-none text-center">
                                  {line.type === "add" ? "+" : line.type === "del" ? "-" : " "}
                                </span>
                                <span className="flex-1 pr-3">{line.text}</span>
                              </div>
                            ))
                          ) : (
                            hunk.lines.map((line, lIdx) => (
                              <div
                                key={lIdx}
                                className="grid grid-cols-2 border-b border-border/30 last:border-b-0"
                              >
                                <div
                                  className={cn(
                                    "flex whitespace-pre border-r border-border/50 px-2",
                                    line.type === "del" &&
                                      "bg-diff-deletion/12 text-diff-deletion-foreground",
                                    line.type === "add" && "bg-muted/30",
                                  )}
                                >
                                  <span className="w-8 shrink-0 select-none pr-2 text-right text-[10px] text-muted-foreground">
                                    {line.oldLine ?? ""}
                                  </span>
                                  <span className="min-w-0 flex-1 overflow-x-auto">
                                    {line.type === "add" ? "" : line.text}
                                  </span>
                                </div>
                                <div
                                  className={cn(
                                    "flex whitespace-pre px-2",
                                    line.type === "add" &&
                                      "bg-diff-addition/12 text-diff-addition-foreground",
                                    line.type === "del" && "bg-muted/30",
                                  )}
                                >
                                  <span className="w-8 shrink-0 select-none pr-2 text-right text-[10px] text-muted-foreground">
                                    {line.newLine ?? ""}
                                  </span>
                                  <span className="min-w-0 flex-1 overflow-x-auto">
                                    {line.type === "del" ? "" : line.text}
                                  </span>
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
