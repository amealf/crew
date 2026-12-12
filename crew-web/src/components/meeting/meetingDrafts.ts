import { create } from "zustand";
import type { AttachmentDraft } from "~/types/crew";

export interface ComposerDraft {
  question: string;
  attachments: AttachmentDraft[];
  target: string;
  goalMode: boolean;
}

export interface DecisionDraft {
  title: string;
  text: string;
  sources: { id: string; round: number }[];
}

export const emptyComposer: ComposerDraft = {
  question: "", attachments: [], target: "__all__", goalMode: false,
};
export const emptyDecision: DecisionDraft = { title: "", text: "", sources: [] };

// Keep unsent work in this tab only. Attachments can contain private data.
interface Drafts {
  composers: Record<string, ComposerDraft>;
  decisions: Record<string, DecisionDraft>;
  updateComposer: (key: string, edit: (draft: ComposerDraft) => ComposerDraft) => void;
  updateDecision: (key: string, edit: (draft: DecisionDraft) => DecisionDraft) => void;
}

export const useDrafts = create<Drafts>((set) => ({
  composers: {},
  decisions: {},
  updateComposer: (key, edit) => set((state) => {
    const draft = edit(state.composers[key] ?? emptyComposer);
    const composers = { ...state.composers };
    if (draft.question || draft.attachments.length || draft.goalMode || draft.target !== "__all__") {
      composers[key] = draft;
    } else {
      delete composers[key];
    }
    return { composers };
  }),
  updateDecision: (key, edit) => set((state) => {
    const draft = edit(state.decisions[key] ?? emptyDecision);
    const decisions = { ...state.decisions };
    if (draft.title || draft.text || draft.sources.length) decisions[key] = draft;
    else delete decisions[key];
    return { decisions };
  }),
}));

export function meetingDraftKey(cwd: string | null | undefined, meetingId: string) {
  return JSON.stringify([cwd, meetingId]);
}
