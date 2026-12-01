import type { UiUsageEvent } from "../../core/usageEvents";
import { core } from "./core";

/**
 * Usage data from the interface (see src/core/usageEvents.ts): the core
 * sends it only while the User agrees, and drops it otherwise.
 */
export function recordUsage(event: UiUsageEvent): void {
  if (typeof core?.recordUsage !== "function") return;
  core.recordUsage(event).catch((error: unknown) => console.error(error));
}
