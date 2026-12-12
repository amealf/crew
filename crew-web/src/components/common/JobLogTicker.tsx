import { useI18n } from "~/i18n";
import { formatJobLog } from "~/i18n/formatters";
import { useLogStore } from "~/runtime/log-store";

export function JobLogTicker({
  targetId,
  fallback,
  className = "truncate",
}: {
  targetId: string;
  fallback: string;
  className?: string;
}) {
  const { t } = useI18n();
  const latest = useLogStore((state) => state.logsByTarget[targetId]?.at(-1));
  const text = formatJobLog(latest, t) || fallback;
  return <span className={className}>{text}</span>;
}
