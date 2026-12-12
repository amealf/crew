import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { reorderList } from "~/lib/models";
import { useFlipList } from "~/lib/useFlipList";

interface Options {
  ids: string[];
  onPreview?: (order: string[] | null) => void;
  onCommit?: (order: string[]) => Promise<void>;
  onStart: () => void;
  onError: (error: unknown) => void;
}

export function useModelReorder({ ids, onPreview, onCommit, onStart, onError }: Options) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const suppressClickRef = useRef(false);
  const active = useRef<{ paint: () => void; cancel: () => void } | null>(null);
  const orderKey = ids.join(",");
  const { registerItem, captureSnapshot } = useFlipList(orderKey, {
    durationMs: 200,
    skipId: draggingId,
  });

  // Keep the dragged item under the pointer when a preview shifts its layout slot.
  useLayoutEffect(() => active.current?.paint(), [orderKey]);
  useEffect(() => () => active.current?.cancel(), []);

  // A new ref callback detaches the node and cancels an in-flight layout animation.
  const membership = [...ids].sort().join(",");
  const registers = useMemo(() => new Map(ids.map((id) => {
    const flip = registerItem(id);
    return [id, (node: HTMLDivElement | null) => {
      if (node) nodes.current.set(id, node);
      else nodes.current.delete(id);
      flip(node);
    }] as const;
  })), [membership, registerItem]);

  const commitMove = (from: number, to: number) => {
    captureSnapshot();
    void onCommit?.(reorderList(ids, from, to)).catch(onError);
  };

  const beginDrag = (e: React.PointerEvent, id: string, threshold: number) => {
    if (!e.isPrimary || e.button !== 0 || active.current || !onCommit) return;
    if ((e.target as Element).closest("[data-remove-model-btn]")) return;
    const node = nodes.current.get(id);
    if (!node) return;
    const { clientX, clientY, pointerId } = e;
    const rect = node.getBoundingClientRect();
    const slots = ids.map((item) => nodes.current.get(item)!.getBoundingClientRect());
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let x = clientX, y = clientY;
    let started = false;
    const startIndex = ids.indexOf(id);
    let index = startIndex;
    let frame: number | null = null;

    const paint = () => {
      if (!started) return;
      // Measure relative to the bar even when wrapping changes its height.
      const parent = node.offsetParent?.getBoundingClientRect();
      if (!parent) return;
      const dx = rect.left + x - clientX - parent.left - node.offsetLeft;
      const dy = rect.top + y - clientY - parent.top - node.offsetTop;
      node.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    };

    function update() {
      frame = null;
      paint();
      // Frozen target boxes prevent feedback loops as variable-width chips wrap into new rows.
      const cx = rect.left + x - clientX + rect.width / 2;
      const cy = rect.top + y - clientY + rect.height / 2;
      const distance = (box: DOMRect) =>
        Math.hypot(Math.max(0, box.left - cx, cx - box.right), Math.max(0, box.top - cy, cy - box.bottom));
      let next = index;
      for (let i = 0; i < slots.length; i++) {
        if (distance(slots[i]!) + 4 < distance(slots[next]!)) next = i;
      }
      if (next === index) return;
      captureSnapshot();
      index = next;
      onPreview?.(reorderList(ids, startIndex, index));
    }

    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      x = event.clientX;
      y = event.clientY;
      if (!started) {
        if (Math.hypot(x - clientX, y - clientY) < threshold) return;
        started = true;
        suppressClickRef.current = true;
        onStart();
        setDraggingId(id);
      }
      if (frame === null) frame = window.requestAnimationFrame(update);
    };

    const finish = (cancelled: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", cancel);
      active.current = null;
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        if (!cancelled) update();
      }
      if (!started) return;
      window.setTimeout(() => { suppressClickRef.current = false; }, 40);
      const from = node.style.transform;
      node.style.transform = "";
      if (!cancelled && !reduced && from) {
        node.animate([{ transform: from }, { transform: "none" }], {
          duration: 160, easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        });
      }
      setDraggingId(null);
      if (cancelled || index === startIndex) onPreview?.(null);
      else void onCommit(reorderList(ids, startIndex, index)).catch(onError);
    };
    const cancel = () => finish(true);
    const onCancel = (event: PointerEvent) => { if (event.pointerId === pointerId) cancel(); };
    const release = (event: PointerEvent) => { if (event.pointerId === pointerId) finish(false); };
    active.current = { paint, cancel };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", cancel);
  };

  return { registers, beginDrag, commitMove, draggingId, suppressClickRef };
}
