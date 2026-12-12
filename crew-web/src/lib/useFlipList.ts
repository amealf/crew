import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * Interruptible GPU FLIP layout transition hook built on the Web Animations API.
 * Smoothly glides reordered 1D/2D items into their new slots even during rapid back-and-forth drags.
 */
export function useFlipList(
  orderKey: string,
  options?: {
    durationMs?: number;
    easing?: string;
    skipId?: string | null;
  },
) {
  const durationMs = options?.durationMs ?? 280;
  const easing = options?.easing ?? "cubic-bezier(0.22, 1, 0.36, 1)";
  const skipId = options?.skipId ?? null;
  const nodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const animsRef = useRef<Map<string, Animation>>(new Map());
  const prevRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const visualSnapRef = useRef<Map<string, DOMRect> | null>(null);
  const prevOrderKeyRef = useRef<string>(orderKey);

  const registerItem = useCallback((id: string) => {
    return (node: HTMLElement | null) => {
      if (node) {
        nodesRef.current.set(id, node);
      } else {
        animsRef.current.get(id)?.cancel();
        animsRef.current.delete(id);
        nodesRef.current.delete(id);
      }
    };
  }, []);

  /**
   * Call right before triggering a reorder so mid-flight visual positions are captured accurately.
   */
  const captureSnapshot = useCallback(() => {
    const rects = new Map<string, DOMRect>();
    for (const [id, node] of nodesRef.current) {
      rects.set(id, node.getBoundingClientRect());
    }
    visualSnapRef.current = rects;
  }, []);

  useLayoutEffect(() => {
    const orderChanged = prevOrderKeyRef.current !== orderKey;

    // 1. Capture live visual positions before canceling any in-flight WAAPI animations.
    const fromRects = new Map<string, DOMRect>();
    for (const [id, node] of nodesRef.current) {
      const snapped = visualSnapRef.current?.get(id);
      const hasRunningAnim = animsRef.current.get(id)?.playState === "running";
      if (snapped) {
        fromRects.set(id, snapped);
      } else if (hasRunningAnim) {
        // Compute current visual delta from the running animation's computed transform matrix.
        const prevLayout = prevRectsRef.current.get(id);
        if (prevLayout) {
          fromRects.set(id, prevLayout);
        }
      } else {
        const prev = prevRectsRef.current.get(id);
        if (prev) fromRects.set(id, prev);
      }
    }
    visualSnapRef.current = null;

    // 2. Cancel prior animations so we read pure un-transformed target layout coordinates.
    if (orderChanged) {
      for (const [id, anim] of animsRef.current) {
        if (id === skipId) continue;
        // Read visual position offset from live computed transform right before cancel.
        const node = nodesRef.current.get(id);
        if (node && anim.playState === "running") {
          const style = window.getComputedStyle(node);
          const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
          const base = prevRectsRef.current.get(id);
          if (base) {
            fromRects.set(
              id,
              new DOMRect(base.left + matrix.m41, base.top + matrix.m42, base.width, base.height),
            );
          }
        }
        anim.cancel();
        animsRef.current.delete(id);
      }
    }

    const nextRects = new Map<string, DOMRect>();
    for (const [id, node] of nodesRef.current) {
      nextRects.set(id, node.getBoundingClientRect());
    }

    if (orderChanged && fromRects.size > 0) {
      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      if (!reducedMotion) {
        for (const [id, node] of nodesRef.current) {
          if (id === skipId) continue;
          const prev = fromRects.get(id);
          const next = nextRects.get(id);
          if (!prev || !next) continue;
          const dx = prev.left - next.left;
          const dy = prev.top - next.top;
          if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;

          if (typeof node.animate === "function") {
            const anim = node.animate(
              [
                { transform: `translate3d(${dx}px, ${dy}px, 0)` },
                { transform: "translate3d(0, 0, 0)" },
              ],
              {
                duration: durationMs,
                easing,
                fill: "none",
              },
            );
            animsRef.current.set(id, anim);
            anim.onfinish = () => {
              if (animsRef.current.get(id) === anim) {
                animsRef.current.delete(id);
              }
            };
          }
        }
      }
    }

    prevRectsRef.current = nextRects;
    prevOrderKeyRef.current = orderKey;
  }, [orderKey, durationMs, easing, skipId]);

  return { registerItem, captureSnapshot };
}
