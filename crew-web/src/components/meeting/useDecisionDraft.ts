import { useState } from "react";
import { emptyDecision, useDrafts, type DecisionDraft } from "./meetingDrafts";

export function useDecisionDraft(key: string) {
  const draft = useDrafts((state) => state.decisions[key] ?? emptyDecision);
  const update = useDrafts((state) => state.updateDecision);
  const [undo, setUndo] = useState<{ before: DecisionDraft; after: DecisionDraft } | null>(null);
  const [pending, setPending] = useState<DecisionDraft | null>(null);

  function edit(patch: Partial<DecisionDraft>) {
    setUndo(null);
    update(key, (current) => ({ ...current, ...patch }));
  }

  function apply(incoming: DecisionDraft, replace = false) {
    const before = useDrafts.getState().decisions[key] ?? emptyDecision;
    const source = incoming.sources[0]!;
    const known = before.sources.some((s) => s.id === source.id && s.round === source.round);
    const after = replace || !before.text.trim()
      ? { ...incoming, title: replace ? incoming.title : before.title || incoming.title }
      : {
          title: before.title || incoming.title,
          text: before.text.includes(incoming.text) ? before.text : `${before.text.trimEnd()}\n\n${incoming.text}`,
          sources: known ? before.sources : [...before.sources, source],
        };
    setPending(null);
    setUndo({ before, after });
    update(key, () => after);
  }

  function clear() {
    update(key, (current) => current === draft ? emptyDecision : current);
    setUndo(null);
    setPending(null);
  }

  const undoLast = undo && draft === undo.after
    ? () => {
        update(key, () => undo.before);
        setUndo(null);
      }
    : undefined;

  return { draft, pending, setPending, edit, apply, clear, undoLast };
}
