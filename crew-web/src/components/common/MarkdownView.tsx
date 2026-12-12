import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CheckIcon, CopyIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { useI18n } from "~/i18n";
import { cn } from "~/lib/utils";

function CodeBlock({ className, children }: { className?: string; children?: React.ReactNode }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const text = String(children ?? "").replace(/\n$/, "");
  const lang = className?.replace(/^language-/, "") ?? "";

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  return (
    <div className="group relative my-2.5 overflow-hidden rounded-lg border border-border bg-[var(--code-background)]">
      <div className="flex items-center justify-between border-b border-border/70 px-3 py-1 text-xs text-muted-foreground">
        <span className="font-mono">{lang || "text"}</span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t("common.copyCodeAria")}
          onClick={() => void handleCopy()}
        >
          {copied ? <CheckIcon className="size-3.5 text-success" /> : <CopyIcon className="size-3.5" />}
        </Button>
      </div>
      <pre className="!my-0 !border-0 !bg-transparent p-3 text-xs leading-relaxed">
        <code className={className}>{text}</code>
      </pre>
    </div>
  );
}

export function MarkdownView({
  content,
  className,
  variant = "default",
}: {
  content: string;
  className?: string;
  variant?: "default" | "reader";
}) {
  const { t } = useI18n();
  if (!content.trim()) {
    return <p className="text-sm text-muted-foreground">{t("common.emptyContent")}</p>;
  }
  return (
    <div
      className={cn(
        "crew-markdown select-text",
        variant === "reader" && "crew-markdown-reader",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({ children }) {
            return <>{children}</>;
          },
          code({ className: codeClass, children, node: _node, ...props }) {
            const isBlock = Boolean(codeClass) || String(children ?? "").includes("\n");
            if (isBlock) {
              return <CodeBlock className={codeClass}>{children}</CodeBlock>;
            }
            return (
              <code className={codeClass} {...props}>
                {children}
              </code>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
