import type { ProposalSummary } from "../../shared/changeSummary";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { AgentProposed, AgentToldCitations } from "./access";
import { type DroppedOutsideSelection, formatProposeWhy } from "./droppedOutsideSelection";
import type { ChangedElsewhere } from "./noteWriteVersion";
import { formatStayedInPlace } from "./stayedInPlace";

type Translate = (key: MessageKey, params?: MessageParams) => string;

const formatProposePlaced = (
  written: {
    placedAtEndFromRead: boolean;
    beforeLastParagraph: string | null;
    placedAfterAccepted: string | null;
  },
  applied: boolean,
  t: Translate,
): string | undefined => {
  if (written.placedAtEndFromRead) {
    if (applied) {
      return written.beforeLastParagraph !== null
        ? t("agents.propose.placedAtEnd", { last: written.beforeLastParagraph })
        : t("agents.propose.placedAtEnd.empty");
    }
    return written.beforeLastParagraph !== null
      ? t("agents.propose.placedAtEndWaiting", { last: written.beforeLastParagraph })
      : t("agents.propose.placedAtEndWaiting.empty");
  }
  if (written.placedAfterAccepted === null) return undefined;
  const top = written.placedAfterAccepted === "top";
  if (applied) {
    return top
      ? t("agents.propose.placedAfterAccepted.top")
      : t("agents.propose.placedAfterAccepted", { after: written.placedAfterAccepted });
  }
  return top
    ? t("agents.propose.placedAfterAcceptedWaiting.top")
    : t("agents.propose.placedAfterAcceptedWaiting", { after: written.placedAfterAccepted });
};

export const proposeDoneField = (
  isConversation: boolean,
  nextToCheck: string | null,
  refusedCount: number,
  uncitedCount: number,
  hasNeedsLookCitation: boolean,
  unreadDocuments: string | undefined,
  doneText: string,
): { done?: string } =>
  isConversation &&
  nextToCheck === null &&
  refusedCount === 0 &&
  uncitedCount === 0 &&
  !hasNeedsLookCitation &&
  unreadDocuments === undefined
    ? { done: doneText }
    : {};

export function buildProposeResultBody(params: {
  mindId: string;
  applied: boolean;
  held: boolean;
  hasFront: boolean;
  askedHere: boolean;
  revisesSelection: boolean;
  droppedOutside?: DroppedOutsideSelection | null;
  isConversation: boolean;
  removed: string | null;
  removedShown?: string;
  wroteText: string | undefined;
  outline: string[] | undefined;
  outlineLeft: string | undefined;
  nextToCheck: string | null;
  checkRequiredNow?: boolean;
  unreadDocuments: string | undefined;
  hasNeedsLookCitation: boolean;
  /** In conversation-files mode, prose is written plain without handles so uncited sentences are omitted (#4392). */
  omitUncited?: boolean;
  written: {
    waiting: number;
    earlier: number;
    waitingInNote: number;
    holds?: "most" | "window" | null;
    placedAtEndFromRead: boolean;
    beforeLastParagraph: string | null;
    placedAfterAccepted: string | null;
    elsewhere: ChangedElsewhere;
    stayed?: readonly string[];
    unchanged?: true;
    now: { version: string; paragraphs: readonly { blockId: string; name: string }[] };
    uncited: readonly { blockId: string; sentence: string }[];
  };
  maxUncited: number;
  clipFn: (value: string, max: number) => string;
  t: (key: MessageKey, params?: MessageParams) => string;
  tell: (
    build: (told: AgentToldCitations, refused: AgentProposed["refused"]) => AgentProposed,
    uncitedLeft: string | undefined,
  ) => AgentProposed;
}): AgentProposed {
  const { written, applied, t } = params;
  const unchanged = written.unchanged === true;
  const lastParagraph = written.now.paragraphs.at(-1)?.name ?? null;
  const wroteNames =
    !unchanged && params.wroteText
      ? applied
        ? params.wroteText
        : t("agents.propose.wroteWaiting", { names: params.wroteText })
      : undefined;
  const placed = formatProposePlaced(written, applied, t);
  const removed = [params.removed, params.removedShown].filter(Boolean).join(" ");
  const paragraphByBlock = new Map(
    written.now.paragraphs.map((paragraph) => [paragraph.blockId, paragraph.name]),
  );
  const uncited = params.omitUncited
    ? []
    : written.uncited.slice(0, params.maxUncited).map(({ blockId, sentence }) => {
        const at = paragraphByBlock.get(blockId);
        const clipped = params.clipFn(sentence, 200);
        return at ? `${at}: ${clipped}` : clipped;
      });
  const moreUncited = params.omitUncited
    ? 0
    : Math.max(0, written.uncited.length - params.maxUncited);
  const uncitedLeft =
    moreUncited > 0
      ? t(moreUncited === 1 ? "agents.write.uncitedLeft.one" : "agents.write.uncitedLeft.other", {
          count: moreUncited,
          mindId: params.mindId,
        })
      : undefined;
  const stayed = formatStayedInPlace(written.stayed, params.clipFn, t);
  return params.tell(
    (told, refused) => ({
      ...(removed !== "" && { removed }),
      mindId: params.mindId,
      status: unchanged
        ? ("unchanged" as const)
        : applied
          ? ("applied" as const)
          : ("waiting" as const),
      waiting: unchanged || applied ? 0 : written.waiting + written.earlier,
      ...(unchanged
        ? { why: t("agents.propose.unchanged") }
        : formatProposeWhy(
            params.held,
            written.holds,
            written.earlier,
            params.hasFront,
            params.askedHere,
            params.revisesSelection,
            params.droppedOutside,
            t,
          )),
      waitingInNote: written.waitingInNote,
      version: written.now.version,
      lastParagraph,
      ...(wroteNames !== undefined && { wrote: wroteNames }),
      ...(placed !== undefined && { placed }),
      ...(stayed !== undefined && { stayed }),
      ...(params.outline !== undefined && { outline: params.outline }),
      ...(params.outlineLeft !== undefined && { outlineLeft: params.outlineLeft }),
      ...told,
      uncited,
      refused,
      next: params.nextToCheck,
      ...(params.unreadDocuments !== undefined && { unreadDocuments: params.unreadDocuments }),
      ...(written.elsewhere && { elsewhere: t(`agents.propose.elsewhere.${written.elsewhere}`) }),
      ...proposeDoneField(
        params.isConversation,
        params.checkRequiredNow === false ? null : params.nextToCheck,
        refused.length,
        params.omitUncited ? 0 : written.uncited.length,
        params.hasNeedsLookCitation,
        params.unreadDocuments,
        t(
          unchanged
            ? "agents.propose.doneUnchanged"
            : applied
              ? "agents.propose.doneApplied"
              : "agents.propose.doneWaiting",
        ),
      ),
    }),
    uncitedLeft,
  );
}

export function buildNoteChangedPayload(
  mindId: string,
  agent: string,
  summary: ProposalSummary | null | undefined,
  fallback: { changed: number; added: number; tables: number; tablesRemoved: number },
  appliedInEditor: boolean,
  step: string | null,
) {
  const s: ProposalSummary = summary ?? {
    changed: fallback.changed,
    added: fallback.added,
    tables: fallback.tables,
    ...(fallback.tablesRemoved > 0 && { tablesRemoved: true as const }),
    firstBlockId: null,
  };
  return {
    mindId,
    agent,
    kind: "changed" as const,
    changed: s.changed,
    added: s.added,
    tables: s.tables,
    ...(s.tablesRemoved && { tablesRemoved: true as const }),
    ...(s.removed && { removed: s.removed }),
    ...(s.named && { named: s.named }),
    firstBlockId: s.firstBlockId,
    ...(appliedInEditor && { appliedInEditor: true as const }),
    step,
  };
}

export function annotateCitationParagraphs<T extends { cite: string; text?: string }>(
  reports: readonly T[],
  needsLookFn: (report: T) => boolean,
  matchFn: (cite: string) => readonly string[],
  stretchText: (places: readonly string[]) => string,
  t: (key: MessageKey, params?: MessageParams) => string,
): T[] {
  return reports.map((report) => {
    if (report.text === undefined || !needsLookFn(report)) return report;
    const places = matchFn(report.cite);
    if (places.length === 0) return report;
    return {
      ...report,
      text: t("agents.propose.citationInParagraph", {
        where: stretchText(places),
        text: report.text,
      }),
    };
  });
}

export function nothingLeftHow(
  tooLongNotice: string | undefined,
  readAll: () => { sentences: readonly unknown[]; skippedIds?: readonly unknown[] } | null,
  joinFn: (...parts: (string | undefined)[]) => string | undefined,
  t: (key: MessageKey, params?: MessageParams) => string,
): string {
  const allNow = tooLongNotice ? null : readAll();
  const hasSentences =
    tooLongNotice !== undefined ||
    (allNow?.sentences.length ?? 0) > 0 ||
    (allNow?.skippedIds?.length ?? 0) > 0;
  const baseHow = t(hasSentences ? "agents.check.nothingLeft" : "agents.check.noSentences");
  return joinFn(tooLongNotice, baseHow) ?? baseHow;
}

export function buildProposeDone<TCounts>(params: {
  result: AgentProposed;
  applied: boolean;
  written: {
    waiting: number;
    kinds: readonly unknown[];
    heldRequests: { request: string; count: number }[];
    emptyNote: boolean;
  };
  request: string;
  callCounts: TCounts;
  blockIds: string[];
  documentIds: string[];
  disclosedDocumentIds: string[];
}) {
  const { written, applied } = params;
  return {
    result: params.result,
    count: applied ? null : written.waiting,
    ...(written.kinds.length > 0 && {
      changeRequest: params.request,
      ...(written.heldRequests.length > 0 && { heldRequests: written.heldRequests }),
      ...(applied && {
        changeCounts: params.callCounts,
        ...(written.emptyNote && { changeFilled: true as const }),
      }),
      ...(params.blockIds.length > 0 && { blockIds: params.blockIds }),
    }),
    documentIds: params.documentIds,
    ...(params.disclosedDocumentIds.length > 0 && {
      disclosedDocumentIds: params.disclosedDocumentIds,
    }),
  };
}

export function collectProposeDocIds(
  tokens: Iterable<{
    disclosedDocumentId?: string | null;
    cited?: { minted: { documentId: string } } | null;
  }>,
  inline: { disclosed: readonly string[]; read: readonly string[] },
): { documentIds: string[]; disclosedDocumentIds: string[] } {
  const documentIds: string[] = [];
  const disclosedDocumentIds: string[] = [];
  for (const each of tokens) {
    if (each.cited) documentIds.push(each.cited.minted.documentId);
    if (each.disclosedDocumentId) disclosedDocumentIds.push(each.disclosedDocumentId);
  }
  documentIds.push(...inline.read);
  disclosedDocumentIds.push(...inline.disclosed);
  return { documentIds, disclosedDocumentIds };
}
