import type { ChatModelChoice } from "../../core/api";

/**
 * The model a failed Answer can be asked again with: the model in use now, when it isn't the one
 * that failed (#1848).
 */
export function retryModel(
  failed: { providerId: string | null; modelId: string | null },
  inUse: ChatModelChoice | null,
): ChatModelChoice | null {
  if (!inUse) return null;
  return inUse.providerId === failed.providerId && inUse.modelId === failed.modelId ? null : inUse;
}
