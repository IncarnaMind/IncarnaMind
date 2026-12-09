import type { AgentPairing, SearchScope } from "../../core/api";
import type { ErrorWording } from "../../core/errors";
import type { MessageKey } from "../../shared/i18n";

type CantReadTarget = "note" | "document" | "documents" | "folder";

const CANT_READ_KEY: Record<CantReadTarget, { one: MessageKey; many: MessageKey }> = {
  note: { one: "noteAsk.cantRead.one", many: "noteAsk.cantRead" },
  document: { one: "noteAsk.cantReadDocument.one", many: "noteAsk.cantReadDocument" },
  documents: { one: "noteAsk.cantReadDocuments.one", many: "noteAsk.cantReadDocuments" },
  folder: { one: "noteAsk.cantReadFolder.one", many: "noteAsk.cantReadFolder" },
};

function cantReadWordingOf(
  usable: readonly AgentPairing[],
  target: { documentId?: string; scope?: SearchScope },
): ErrorWording {
  const kind: CantReadTarget =
    target.documentId !== undefined
      ? "document"
      : target.scope?.folderIds.length
        ? "folder"
        : target.scope?.documentIds.length
          ? target.scope.documentIds.length === 1
            ? "document"
            : "documents"
          : "note";
  const [only] = usable;
  return usable.length === 1 && only
    ? { key: CANT_READ_KEY[kind].one, values: { agent: only.name } }
    : { key: CANT_READ_KEY[kind].many };
}

function namedPausedWording(
  affected: readonly AgentPairing[],
  one: MessageKey,
  many: MessageKey,
): ErrorWording {
  const [only] = affected;
  return affected.length === 1 && only ? { key: one, values: { agent: only.name } } : { key: many };
}

export type NoneNoticeDecision =
  | { kind: "connect" }
  | { kind: "cant-read"; wording: ErrorWording }
  | {
      kind: "paused";
      reason: "local-mode" | "off" | "consent" | "unavailable";
      wording: ErrorWording;
      settings: "ai" | "privacy";
    };

/**
 * Decides what notice to show when asking finds no AI that can read the target (#4275):
 * 1. Any active AI (hosted or outside) exists now, none reaches the target: the not-given line.
 * 2. No pairing at all: the connect-AI line.
 * 3. Every connected AI is paused or unavailable: one distinct line naming what is paused and
 *    pointing to Settings › Privacy or Settings › AI, never asking to connect an AI.
 */
export function decideNoneNotice(
  {
    pairings,
    askable,
    hosted = [],
    enabled = true,
    paused = null,
    tickedOnly = [],
    consentTakenBack = [],
  }: {
    pairings: readonly AgentPairing[];
    askable: readonly AgentPairing[];
    hosted?: readonly AgentPairing[];
    enabled?: boolean;
    paused?: "local-mode" | null;
    tickedOnly?: readonly string[];
    consentTakenBack?: readonly string[];
  },
  target: { documentId?: string; scope?: SearchScope },
): NoneNoticeDecision {
  const externalUsable =
    !enabled || paused !== null
      ? []
      : tickedOnly.length > 0
        ? askable.filter((each) => !tickedOnly.includes(each.id))
        : askable;
  const hostedUsable = paused !== null ? [] : hosted;
  const seen = new Set(hostedUsable.map((each) => each.id));
  const usable = [...hostedUsable, ...externalUsable.filter((each) => !seen.has(each.id))];
  if (usable.length > 0) {
    return { kind: "cant-read", wording: cantReadWordingOf(usable, target) };
  }
  if (pairings.length === 0) {
    return { kind: "connect" };
  }
  if (paused === "local-mode") {
    return {
      kind: "paused",
      reason: "local-mode",
      wording: { key: "noteAsk.paused.localMode" },
      settings: "privacy",
    };
  }
  const takenBackSet = new Set(consentTakenBack);
  const externalPausedOff =
    !enabled &&
    pairings.some((each) => !tickedOnly.includes(each.id) && !takenBackSet.has(each.id));
  if (externalPausedOff) {
    return {
      kind: "paused",
      reason: "off",
      wording: { key: "noteAsk.paused.off" },
      settings: "ai",
    };
  }
  const revoked =
    consentTakenBack.length > 0
      ? pairings.filter((each) => takenBackSet.has(each.id))
      : pairings.filter((each) => !tickedOnly.includes(each.id));
  if (consentTakenBack.length > 0 || (enabled && revoked.length > 0)) {
    return {
      kind: "paused",
      reason: "consent",
      wording: namedPausedWording(revoked, "noteAsk.paused.consent.one", "noteAsk.paused.consent"),
      settings: "privacy",
    };
  }
  return {
    kind: "paused",
    reason: "unavailable",
    wording: namedPausedWording(
      pairings,
      "noteAsk.paused.unavailable.one",
      "noteAsk.paused.unavailable",
    ),
    settings: "ai",
  };
}
