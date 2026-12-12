import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { useI18n } from "~/i18n";
import { cn } from "~/lib/utils";

export function CopyCommandBar({
  command,
  className,
}: {
  command: string;
  className?: string;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  return (
    <div
      className={cn(
        "flex items-center justify-between gap-2 rounded-lg border border-border bg-[var(--code-background)] px-3 py-2 font-mono text-xs",
        className,
      )}
    >
      <span className="min-w-0 truncate select-all">
        <span className="mr-2 text-muted-foreground select-none">$</span>
        {command}
      </span>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={t("common.copyCmd")}
        onClick={() => void handleCopy()}
      >
        {copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
      </Button>
    </div>
  );
}
