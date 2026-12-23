import type { Logger } from "../../adapters";
import type { AgentClientId, NoteTurnLimit } from "../../api";
import { isRecord } from "../../errors";
import type { StoredResultMeta } from "../ownAiTurnPersist";
import type { StoredProblemDetail } from "./types";

export function parseProblemDetail(raw: string | null, log?: Logger): StoredProblemDetail {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const detail: StoredProblemDetail = {};
    if (typeof parsed.agent === "string" && parsed.agent !== "") detail.agent = parsed.agent;
    if (typeof parsed.client === "string" && parsed.client !== "") {
      detail.client = parsed.client as AgentClientId;
    }
    if (isRecord(parsed.limit)) {
      const limit: NoteTurnLimit = {};
      if (parsed.limit.kind === "plan" || parsed.limit.kind === "key")
        limit.kind = parsed.limit.kind;
      if (typeof parsed.limit.resetsAt === "string" && parsed.limit.resetsAt !== "") {
        limit.resetsAt = parsed.limit.resetsAt;
      }
      if (limit.kind !== undefined || limit.resetsAt !== undefined) detail.limit = limit;
    }
    if (
      isRecord(parsed.versions) &&
      typeof parsed.versions.found === "string" &&
      typeof parsed.versions.lowest === "string"
    ) {
      detail.versions = { found: parsed.versions.found, lowest: parsed.versions.lowest };
    }
    return detail;
  } catch (error) {
    log?.warn("agents.ownAiConversation.problemDetailMalformed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return {};
  }
}

export function serializeProblemDetail(detail: StoredProblemDetail | null): string | null {
  if (!detail) return null;
  if (!detail.agent && !detail.client && !detail.limit && !detail.versions) return null;
  return JSON.stringify(detail);
}

export function serializeResultMeta(meta: StoredResultMeta | null): string | null {
  if (!meta) return null;
  if (!meta.made?.length && !meta.waiting?.length && !meta.newest && !meta.laterOnly) return null;
  return JSON.stringify(meta);
}
