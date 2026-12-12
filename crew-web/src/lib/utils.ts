import { type CxOptions, cx } from "class-variance-authority";
import { extendTailwindMerge } from "tailwind-merge";

const twMerge = extendTailwindMerge({
  extend: {
    theme: { text: ["2xs", "3xs", "4xs", "5xs"] },
  },
});

export function cn(...inputs: CxOptions) {
  return twMerge(cx(inputs));
}

export function formatCrewLogPath(
  cwd: string | null | undefined,
  segment: "meetings" | "runs",
  id: string,
): string {
  if (!cwd) return `.crew/${segment}/${id}`;
  const sep = cwd.includes("\\") ? "\\" : "/";
  const base = cwd.endsWith(sep) ? cwd.slice(0, -1) : cwd;
  return `${base}${sep}.crew${sep}${segment}${sep}${id}`;
}

export function extractSelectedTextInContainer(container: HTMLElement | null): string {
  if (!container) return "";
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return "";
  try {
    const range = sel.getRangeAt(0);
    if (!range.intersectsNode(container)) return "";
    const containerRange = document.createRange();
    containerRange.selectNodeContents(container);
    const clamped = range.cloneRange();
    if (clamped.compareBoundaryPoints(Range.START_TO_START, containerRange) < 0) {
      clamped.setStart(containerRange.startContainer, containerRange.startOffset);
    }
    if (clamped.compareBoundaryPoints(Range.END_TO_END, containerRange) > 0) {
      clamped.setEnd(containerRange.endContainer, containerRange.endOffset);
    }
    return clamped.toString().trim();
  } catch {
    return "";
  }
}
