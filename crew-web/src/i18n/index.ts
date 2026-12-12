import { useCallback } from "react";
import { useCrewStore } from "~/runtime/store";
import {
  translate,
  type Locale,
  type MessageKey,
} from "./messages";

export { translate, type Locale, type MessageKey };

export function useI18n() {
  const locale = useCrewStore((state) => state.locale);
  const t = useCallback(
    (key: MessageKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
    [locale],
  );
  return { locale, t };
}
