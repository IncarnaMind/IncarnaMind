import type { DecisionHostStatus, JevSettings } from "../../../../core/api";

/**
 * Whether a decision model host still keeps what was saved for sorting (#1907): its own key, or
 * Alibaba's workspace beside the Qwen key. Accounts and keys lists it so that it can be removed.
 */
export const hostKept = (host: DecisionHostStatus): boolean =>
  host.key === "own" ? host.hasKey : host.account?.value != null;

/** A hosted Jev whose key this computer can't read counts too: its row is the way to remove it. */
export const jevKept = (jev: JevSettings | null): boolean =>
  jev?.enabled === true && (jev.hasApiKey || jev.service !== null);
