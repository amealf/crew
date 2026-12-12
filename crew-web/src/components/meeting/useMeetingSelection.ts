import { useCallback, useEffect, useRef, useState } from "react";
import { extractSelectedTextInContainer } from "~/lib/utils";

type SetSelection = (text: string) => void;
const sources = new WeakMap<HTMLElement, SetSelection>();

export function usePaneSelection() {
  const el = useRef<HTMLDivElement | null>(null);
  const [text, setText] = useState("");
  const register = useCallback((node: HTMLDivElement | null) => {
    if (el.current) sources.delete(el.current);
    el.current = node;
    if (node) sources.set(node, setText);
  }, []);
  return { register, text, clear: () => setText(""), read: () => extractSelectedTextInContainer(el.current) };
}

// One selection listener serves all answer panes, including the portaled reader.
export function useMeetingSelection() {
  const [summary, setSummary] = useState<{ roundNo: number; text: string } | null>(null);
  useEffect(() => {
    let active: SetSelection | undefined;
    const sync = () => {
      const selection = window.getSelection();
      const anchor = selection?.isCollapsed ? null : selection?.anchorNode;
      const el = (anchor instanceof Element ? anchor : anchor?.parentElement)
        ?.closest<HTMLElement>("[data-answer-source], [data-summary-round]");
      const next = el ? sources.get(el) : undefined;
      if (active !== next) active?.("");
      active = next;
      const text = extractSelectedTextInContainer(el ?? null);
      active?.(text);
      const round = el?.dataset.summaryRound;
      setSummary(round && text ? { roundNo: Number(round), text } : null);
    };
    document.addEventListener("selectionchange", sync);
    return () => document.removeEventListener("selectionchange", sync);
  }, []);
  return [summary, setSummary] as const;
}
