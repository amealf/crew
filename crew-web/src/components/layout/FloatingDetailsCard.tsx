import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useI18n } from "~/i18n";
import { cn } from "~/lib/utils";
import { useCrewStore } from "~/runtime/store";

const WIDE_QUERY = "(min-width: 1280px)";

/**
 * Right-hand inspector panel. On wide windows it is docked to the edge (full height, separated by a
 * border) like the inspector in most desktop apps; on narrower windows it slides over the content as a
 * drawer with a backdrop that closes on click or Esc.
 */
export function FloatingDetailsCard({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const { t } = useI18n();
  const setDetailsOpen = useCrewStore((s) => s.setDetailsOpen);
  const [isWide, setIsWide] = useState(() =>
    typeof window === "undefined" ? true : window.matchMedia(WIDE_QUERY).matches,
  );

  useEffect(() => {
    const mq = window.matchMedia(WIDE_QUERY);
    const onChange = () => setIsWide(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (isWide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) setDetailsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isWide, setDetailsOpen]);

  return (
    <>
      {!isWide ? (
        <div
          aria-hidden="true"
          data-details-backdrop
          onClick={() => setDetailsOpen(false)}
          className="fixed inset-0 z-30 bg-black/30"
        />
      ) : null}
      <aside
        aria-label={t("details.panelAria")}
        data-details-panel={isWide ? "docked" : "drawer"}
        className={cn(
          "flex w-[292px] shrink-0 flex-col overflow-hidden border-l border-sidebar-border bg-sidebar",
          isWide
            ? "h-full"
            : "fixed top-0 right-0 bottom-0 z-40 shadow-2xl",
          className,
        )}
      >
        {!isWide ? (
          <div className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center justify-between border-b border-border/65 px-4">
            <span className="text-sm font-semibold text-foreground">{t("details.panelTitle")}</span>
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={t("common.close")}
              onClick={() => setDetailsOpen(false)}
            >
              <XIcon className="size-4" />
            </Button>
          </div>
        ) : null}
        <ScrollArea className="min-h-0 flex-1">{children}</ScrollArea>
      </aside>
    </>
  );
}

export function DetailsSection({
  title,
  actions,
  separated = true,
  children,
}: {
  title?: string;
  actions?: ReactNode;
  separated?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={cn(
        "px-2 pt-2 pb-2",
        separated && "border-t border-border/65",
      )}
    >
      {title || actions ? (
        <div className="mb-1 flex min-h-6 min-w-0 items-center justify-between gap-2 px-2">
          {title ? (
            <h3 className="min-w-0 truncate text-[12px] font-medium text-muted-foreground select-none">
              {title}
            </h3>
          ) : (
            <span />
          )}
          {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-0.5">{children}</div>
    </section>
  );
}

export function DetailsRow({
  icon,
  label,
  trailing,
  onClick,
  active = false,
  disabled = false,
  className,
  ...props
}: Omit<ComponentProps<"button">, "onClick"> & {
  icon?: ReactNode;
  label: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  const sharedClass = cn(
    "flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md px-2 text-left text-[13px] font-medium text-foreground/85 transition-colors",
    onClick && !disabled && "cursor-pointer hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08]",
    active && "bg-black/[0.07] text-foreground dark:bg-white/[0.09]",
    disabled && "opacity-50 cursor-not-allowed",
    className,
  );

  const inner = (
    <>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {icon ? (
          <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
            {icon}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </span>
      {trailing ? (
        <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">{trailing}</span>
      ) : null}
    </>
  );

  if (onClick) {
    return (
      <button type="button" onClick={onClick} disabled={disabled} className={sharedClass} {...props}>
        {inner}
      </button>
    );
  }

  return (
    <div className={sharedClass} {...(props as ComponentProps<"div">)}>
      {inner}
    </div>
  );
}
