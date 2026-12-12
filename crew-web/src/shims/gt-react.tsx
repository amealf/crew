import type { ReactNode } from "react";
import { useCrewStore } from "~/runtime/store";

const TRANSLATIONS: Record<string, Record<string, string>> = {
  zh: {
    Close: "关闭",
    Loading: "加载中",
  },
  en: {
    Close: "Close",
    Loading: "Loading",
  },
};

function currentLang(): "en" | "zh" {
  if (typeof document !== "undefined" && document.documentElement.lang.startsWith("zh")) {
    return "zh";
  }
  return "en";
}

export function msg(text: string): string {
  const dict = TRANSLATIONS[currentLang()];
  return dict[text] ?? text;
}

export function useGT() {
  const locale = useCrewStore((state) => state.locale);
  const dict = TRANSLATIONS[locale === "zh" ? "zh" : "en"];
  return (text: string, vars?: Record<string, unknown>): string => {
    const base = dict[text] ?? text;
    if (!vars) return base;
    return base.replace(/\{(\w+)\}/g, (_, key: string) =>
      vars[key] !== undefined && key !== "$context" ? String(vars[key]) : `{${key}}`,
    );
  };
}

export function useMessages() {
  return useGT();
}

export function T({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}

export function Var({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}
