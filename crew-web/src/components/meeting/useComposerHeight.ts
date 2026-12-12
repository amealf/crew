import { useEffect, useRef, useState, type RefObject } from "react";

const HEIGHT_KEY = "crew-web:composer-height:v1";
const DEFAULT_HEIGHT = 92;
const MIN_HEIGHT = 24;
const MAX_HEIGHT = 360;

function clampHeight(value: number) {
  return value <= 18 ? 0 : Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(value)));
}

function initialHeight() {
  try {
    const stored = window.localStorage.getItem(HEIGHT_KEY);
    if (stored !== null && Number.isFinite(Number(stored))) return clampHeight(Number(stored));
  } catch {}
  return DEFAULT_HEIGHT;
}

export function useComposerHeight(textarea: RefObject<HTMLTextAreaElement | null>) {
  const [height, setHeight] = useState(initialHeight);
  const [resizing, setResizing] = useState(false);
  const lastOpen = useRef(height || DEFAULT_HEIGHT);
  const drag = useRef<{ pointerId: number; y: number; initial: number; current: number } | null>(null);

  function commit(next: number) {
    if (next) lastOpen.current = next;
    setHeight(next);
    try {
      window.localStorage.setItem(HEIGHT_KEY, String(next));
    } catch {}
  }

  function expandAndFocus() {
    commit(lastOpen.current);
    window.requestAnimationFrame(() => textarea.current?.focus());
  }

  function cancelDrag() {
    if (!drag.current) return;
    setHeight(drag.current.initial);
    drag.current = null;
    setResizing(false);
  }

  useEffect(() => {
    window.addEventListener("blur", cancelDrag);
    return () => window.removeEventListener("blur", cancelDrag);
  }, []);

  // Keep pointer capture on the handle itself. No document-wide cursor or selection overrides.
  const handle = {
    tabIndex: 0,
    "aria-valuemin": 0,
    "aria-valuemax": MAX_HEIGHT,
    "aria-valuenow": height,
    "aria-valuetext": height ? `${height} px` : "Collapsed",
    onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
      if (e.button !== 0 || !e.isPrimary || drag.current) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { pointerId: e.pointerId, y: e.clientY, initial: height, current: height };
      setResizing(true);
    },
    onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
      const active = drag.current;
      if (!active || e.pointerId !== active.pointerId) return;
      active.current = clampHeight(active.initial + active.y - e.clientY);
      setHeight(active.current);
    },
    onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
      if (drag.current?.pointerId !== e.pointerId) return;
      commit(drag.current.current);
      drag.current = null;
      setResizing(false);
    },
    onPointerCancel: cancelDrag,
    onLostPointerCapture: cancelDrag,
    onDoubleClick: () => height ? commit(0) : expandAndFocus(),
    onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
      if (drag.current) return;
      switch (e.key) {
        case "ArrowUp": commit(height ? clampHeight(height + 16) : MIN_HEIGHT); break;
        case "ArrowDown": commit(clampHeight(height - 16)); break;
        case "Home": commit(0); break;
        case "End": commit(MAX_HEIGHT); break;
        case "Enter": commit(height ? 0 : lastOpen.current); break;
        default: return;
      }
      e.preventDefault();
    },
  };
  return { height, resizing, expandAndFocus, handle };
}
