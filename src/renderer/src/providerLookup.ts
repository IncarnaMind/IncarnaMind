import type { ChatProvider } from "../../core/api";
import { useAnswers } from "./answers";
import { providerById } from "./problems";
import { useAppStore } from "./store";

/** Looks up `providerId` from the loaded model list, falling back to readiness before it loads. */
export function useProviderById(providerId: string | null): ChatProvider | undefined {
  const models = useAnswers((state) => state.models);
  const readiness = useAppStore((state) => state.chatReadiness);
  return providerById(providerId, models, readiness);
}
