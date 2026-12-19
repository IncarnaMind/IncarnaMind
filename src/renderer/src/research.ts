import { create } from "zustand";
import type {
  ChatModelChoice,
  ProviderError,
  ResearchSources,
  ResearchStartResult,
  ResearchTarget,
  Task,
} from "../../core/api";
import { composerScope, NO_MIND, useComposer } from "./composer";
import { core } from "./core";
import { useAppStore } from "./store";
import { showTask, useTasks } from "./tasks";

const report = (error: unknown) => useAppStore.getState().reportError(error);

/** Why the plan has no steps from the model, or the Task didn't start. */
export type ResearchProblem =
  | Exclude<ResearchStartResult, { started: true }>
  | { reason: "failed"; error: ProviderError };

export interface ResearchPlanCard {
  topic: string;
  /** When it was asked: the thread shows the topic there. */
  askedAt: string;
  /** Which opening of a card this is: a reply for one cancelled since is for another card. */
  opening: number;
  /** The model is making or redoing the plan. */
  planning: boolean;
  /** Asking the core to start it: Start waits, and a second press does nothing. */
  starting: boolean;
  title: string;
  steps: readonly string[];
  sources: ResearchSources;
  writeInto: ResearchTarget;
  problem: ResearchProblem | null;
}

interface ResearchStore {
  /** The open plans, by the Mind the assistant read when each was asked. */
  plans: Readonly<Record<string, ResearchPlanCard>>;
  /** A running Task's plan shown in the tray (Plan in its progress), by its Mind: the Task's id. */
  viewing: Readonly<Record<string, string>>;
}

export const useResearch = create<ResearchStore>()(() => ({ plans: {}, viewing: {} }));

/** Plan, in a running Research's progress: its plan shows in the tray, or goes again. */
export function togglePlanView(task: Task): void {
  const { mindId } = task;
  if (!mindId) return;
  if (useResearch.getState().viewing[mindId] === task.id) closePlanView(mindId);
  else useResearch.setState((state) => ({ viewing: { ...state.viewing, [mindId]: task.id } }));
}

export function closePlanView(mindId: string): void {
  useResearch.setState((state) => {
    const { [mindId]: _closed, ...viewing } = state.viewing;
    return { viewing };
  });
}

export function updatePlan(mindId: string, change: Partial<ResearchPlanCard>): void {
  useResearch.setState((state) => {
    const open = state.plans[mindId];
    return open ? { plans: { ...state.plans, [mindId]: { ...open, ...change } } } : {};
  });
}

function closePlan(mindId: string): void {
  useResearch.setState((state) => {
    const { [mindId]: _closed, ...plans } = state.plans;
    return { plans };
  });
}

/** A step's text changed, one added after `at` (Enter), or one taken out (Backspace in an empty one). */
export function setStep(mindId: string, at: number, text: string): void {
  const card = useResearch.getState().plans[mindId];
  if (!card) return;
  updatePlan(mindId, { steps: card.steps.map((step, index) => (index === at ? text : step)) });
}

/** The steps as they would be started: their text, blank ones left out. */
export const stepsOf = (card: ResearchPlanCard) =>
  card.steps.map((step) => step.trim()).filter((step) => step !== "");

/**
 * Start: the plan becomes a Task, the card closes and its progress shows in
 * the thread. Resolves with whether it started (the card says why not).
 */
export async function startResearch(
  mindId: string,
  model: ChatModelChoice | null,
): Promise<boolean> {
  const card = useResearch.getState().plans[mindId];
  if (!card || card.starting || card.planning) return false;
  const steps = stepsOf(card);
  if (steps.length === 0) return false;
  const folderId = useAppStore.getState().minds.find((each) => each.id === mindId)?.folderId;
  const scope = composerScope(useComposer.getState().draft(mindId), folderId ?? null);
  updatePlan(mindId, { starting: true, problem: null });
  try {
    const result = await core.startResearch({
      mindId: mindId === NO_MIND ? null : mindId,
      topic: card.topic,
      plan: { title: card.title.trim() || card.topic, steps },
      sources: card.sources,
      writeInto: card.writeInto,
      scope,
      model,
    });
    if (!result.started) {
      updatePlan(mindId, { starting: false, problem: result });
      return false;
    }
    const { task } = result;
    useTasks.setState((state) => ({ tasks: { ...state.tasks, [task.id]: task } }));
    closePlan(mindId);
    // Its Mind is new: show it, where its progress is, as a Task started in a Mind does.
    if (mindId === NO_MIND) showTask(task);
    return true;
  } catch (error) {
    updatePlan(mindId, { starting: false });
    report(error);
    return false;
  }
}
