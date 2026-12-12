import { useState } from "react";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { Button } from "~/components/ui/button";

const guides = [
  { name: "Claude Code", command: "claude", url: "https://code.claude.com/docs/en/quickstart" },
  { name: "Codex CLI", command: "codex", url: "https://developers.openai.com/codex/cli/" },
  { name: "Antigravity CLI", command: "agy", url: "https://antigravity.google/docs/getting-started/?tab=cli" },
  { name: "Grok CLI", command: "grok", url: "https://docs.grok.com/build/overview" },
];

function setupPrompt(selected: string[], crewRoot?: string) {
  const origin = window.location.origin;
  const cli = crewRoot && `node '${crewRoot.replaceAll("'", "''").replaceAll("\\", "/")}/bin/crew.js'`;
  return [
    `Help me set up Crew on this computer. My local workspace is at ${origin}/.`,
    `If you can control my browser, open Crew’s Setup Wizard and use Recheck. You can also read ${origin}/llms.txt and inspect ${origin}/agent without starting a task.`,
    cli
      ? `If you have terminal access, run ${cli} ctl status --json and ${cli} doctor --json in PowerShell. Read the individual tool results even if some are missing.`
      : "If you have terminal access, check local CLI versions with --version.",
    selected.length
      ? "Set up only these tools: " + selected.join(", ") + ". Reuse existing installations. Use the official installation guide for each missing tool."
      : "Check Claude Code, Codex CLI, Antigravity CLI (agy) and Grok CLI. Ask which tools I want to set up before installing anything. One is enough. Use only official installation guides.",
    "Keep my existing settings. If you cannot control this computer, walk me through the manual steps and say what you could not check.",
    "Let me complete any sign-in or browser approval myself. Never request, read out or copy credentials. Return to Crew, recheck the tools and report which are installed, which still need attention and which sign-ins remain unverified.",
    "During setup, leave project files and Git untouched. Do not run live model tests, send prompts or start work.",
    `Once at least one supported tool is detected, open ${origin}/?new=meeting in my browser. Ask me “What would you like to do?” in this chat and wait for my answer before choosing a folder or running agents.`,
  ].join("\n\n");
}

export function SetupOptions({ crewRoot, loading }: { crewRoot?: string; loading: boolean }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const [preview, setPreview] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const prompt = setupPrompt(selected, crewRoot);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopyState("copied");
    } catch {
      setCopyState("manual");
      setPreview(true);
    }
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-border bg-[var(--surface-raised)] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-[190px] flex-1">
          <h3 className="text-sm font-medium">Set up with your AI agent</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            Paste into an agent with computer access. Sign in yourself.
          </p>
        </div>
        <Button size="sm" disabled={loading && !crewRoot} onClick={() => void copy()}>
          {copyState === "copied" ? <CheckIcon /> : <CopyIcon />}
          <span aria-live="polite">{copyState === "copied" ? "Prompt copied" : "Copy setup prompt"}</span>
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <button
          type="button"
          aria-expanded={preview}
          onClick={() => setPreview(!preview)}
          className="cursor-pointer font-medium text-foreground underline-offset-4 hover:underline"
        >
          {preview ? "Hide prompt" : "Preview prompt or choose agents"}
        </button>
        {selected.length > 0 && !preview && <span>{selected.join(", ")} selected</span>}
        <span>{crewRoot ? "Includes the local address and Crew’s install path." : "Includes the local address."}</span>
      </div>
      {preview && (
        <div className="space-y-1">
          <fieldset className="mb-2 space-y-1.5 text-xs">
            <legend className="text-muted-foreground">Choose tools to set up, or leave this blank so your agent asks you.</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {guides.map(({ name }) => (
                <label key={name} className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={selected.includes(name)}
                    className="size-3.5 accent-foreground"
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setSelected((prev) => checked ? [...prev, name] : prev.filter((tool) => tool !== name));
                      setCopyState("idle");
                    }}
                  />
                  {name}
                </label>
              ))}
            </div>
          </fieldset>
          {copyState === "manual" && (
            <p role="status" className="text-xs text-warning-foreground">
              Clipboard access is unavailable. Select and copy the prompt below.
            </p>
          )}
          <textarea
            readOnly
            aria-label="Setup prompt"
            onFocus={(event) => event.currentTarget.select()}
            value={prompt}
            className="block h-36 w-full resize-y rounded-md border border-border bg-background p-2.5 text-xs leading-relaxed"
          />
        </div>
      )}
      <details className="border-t border-border/70 pt-2.5 text-xs">
        <summary className="cursor-pointer font-medium">Set up manually</summary>
        <p className="mt-2 leading-relaxed text-muted-foreground">
          Choose one guide, install the CLI, then run the command shown in a new terminal and sign in.
          Return here to recheck. If the tool is still missing, restart Crew.
        </p>
        <div className="mt-2 grid gap-1 sm:grid-cols-2 sm:gap-x-4">
          {guides.map(({ name, command, url }) => (
            <div key={command} className="flex items-center justify-between gap-2 py-1">
              <a
                className="inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline"
                href={url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {name} <ExternalLinkIcon className="size-3 text-muted-foreground" />
              </a>
              <code className="rounded bg-muted px-1.5 py-0.5">{command}</code>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
