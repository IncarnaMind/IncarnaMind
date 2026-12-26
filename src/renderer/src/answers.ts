import { create } from "zustand";
import type { AnswerPhase, ChatModelGroup } from "../../core/api";
import { core } from "./core";

interface AnswersState {
  /** Answers being written, by Block ID, from the core's Answer events. */
  writing: ReadonlySet<string>;
  /** What each Answer being written is doing, by Block ID, from "answer.phase" events. */
  phases: Readonly<Record<string, AnswerPhase>>;
  /** The models a Question's picker offers; null until first asked for. */
  models: ChatModelGroup[] | null;
  /** Whether the current `loadModels()` request has answered (even with an empty list). */
  modelsLoaded: boolean;

  /** Loads the picker's models, unless they are loaded already. */
  loadModels(): void;
}

/** Questions being asked and Answers being written, in this window. */
export const useAnswers = create<AnswersState>()((set, get) => ({
  writing: new Set(),
  phases: {},
  models: null,
  modelsLoaded: false,

  loadModels() {
    if (get().models) return;
    set({ models: [], modelsLoaded: false });
    core.listChatModels().then(
      (models) => set({ models, modelsLoaded: true }),
      () => set({ models: null, modelsLoaded: true }),
    );
  },
}));

const setWriting = (answerId: string, writing: boolean) =>
  useAnswers.setState((state) => {
    const next = new Set(state.writing);
    if (writing) next.add(answerId);
    else next.delete(answerId);
    // A new run starts without a phase; a finished one has none.
    const { [answerId]: _ended, ...phases } = state.phases;
    return { writing: next, phases };
  });

core.on("answer.phase", ({ answerId, phase }) =>
  useAnswers.setState((state) => ({ phases: { ...state.phases, [answerId]: phase } })),
);

core.on("answer.started", ({ answerId }) => setWriting(answerId, true));
core.on("answer.finished", ({ answerId }) => setWriting(answerId, false));
core.on("answer.failed", ({ answerId }) => setWriting(answerId, false));

// Saving or removing a provider changes what the picker can offer: list them again next time.
core.on("chatReadiness.changed", () => useAnswers.setState({ models: null, modelsLoaded: false }));
