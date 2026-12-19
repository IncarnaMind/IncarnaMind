/**
 * What this session knows of the ChatGPT plan's usage limits, and the plan's
 * models in its order, for the Problem line under an Answer the limit stopped
 * and the model chip's "until" state. Asked for once something shows them.
 */
import { useEffect } from "react";
import { create } from "zustand";
import type { ChatGptPlanStatus, ProviderErrorKind } from "../../core/api";
import { useAnswers } from "./answers";
import { core } from "./core";

type PlanLimitsState = Pick<ChatGptPlanStatus, "models" | "limits">;

const usePlanStatus = create<{ plan: PlanLimitsState | null }>()(() => ({ plan: null }));

const keep = ({ models, limits }: ChatGptPlanStatus) =>
  usePlanStatus.setState({ plan: { models, limits } });

let asked = false;
const ask = () => {
  asked = true;
  core.getChatGptPlan().then(keep, (error: unknown) => {
    asked = false;
    console.error("The ChatGPT plan's limits couldn't be read.", error);
  });
};

core.on("chatGptPlan.changed", keep);

export function usePlanLimits(): PlanLimitsState | null {
  useEffect(() => {
    if (!asked) ask();
  }, []);
  return usePlanStatus((state) => state.plan);
}

/**
 * Whether an Answer that failed with `kind` was stopped by the ChatGPT plan's
 * usage limit: an API key's rate limit, or Ollama Cloud's allowance, keeps its own Problem.
 */
export function useStoppedByPlanLimit(
  kind: ProviderErrorKind | null,
  providerId: string | null,
): boolean {
  const limit = kind === "plan-limit";
  const onPlan = useAnswers(
    (state) =>
      state.models?.find((group) => group.provider.id === providerId)?.provider.kind === "chatgpt",
  );
  useEffect(() => {
    if (limit) useAnswers.getState().loadModels();
  }, [limit]);
  return limit && onPlan;
}
