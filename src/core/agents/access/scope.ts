import { createHash } from "node:crypto";
import { liveDocumentOf } from "../../../shared/citations";
import { gap, unitsOf } from "../../../shared/i18n/join";
import { shownSpeaker } from "../../../shared/speakers";
import { saidBetween, withCueMarks } from "../../answers/cueMarks";
import { sheetRowsGivenOut } from "../../answers/wideRows";
import { NOT_IN_A_FOLDER_ID } from "../../api";
import type { WindowedPassage } from "../../documents/search";
import { CITATION_TOKEN } from "../citations";
import { defaultNoteSearchScope } from "../noteSearchScope";
import type { PassagePlace } from "../passageCites";
import type { PassageReading } from "../passageWindowFormat";
import { AgentRefusedError, NotReachedError, text } from "../refusals";
import type { AccessStage2 } from "./base";
import type { createCallFormat } from "./callFormat";
import type { AdmittedPairing } from "./noteTypes";
import {
  BEING_READ,
  MAX_COUNTED_VERSIONS,
  MAX_SINCE_IDS,
  MAX_UNREAD_NAME,
  MAX_UNREAD_NAMED,
  UNREAD_WHY,
  type Unread,
} from "./partPlan";
import { documentsForPairing, reachedFolders } from "./reach";

export function createAccessScope(
  base: AccessStage2,
  callFormatMod: ReturnType<typeof createCallFormat>,
) {
  const { checkedItem, counted, deps, grantMindId, pairingId, t } = base;
  const { clipLabel, label } = callFormatMod;
  /**
   * The Documents a call may read: everything its pairing reaches, or only what the Folders it
   * names hold, the Folders inside them included; with no Folder named, or Not in a Folder among
   * them, the examples lent to it too.
   */
  const scopeOf = (pairing: AdmittedPairing, folderIds: unknown): string[] => {
    if (pairing.folderIds.length === 0) {
      throw new AgentRefusedError("no-folders", t("agents.problem.no-folders"));
    }
    const reached = reachedFolders(deps, pairing);
    const lent = deps.lent?.(pairing).documentIds ?? [];
    const holding = (folders: Iterable<string>, withLent = false) => [
      ...new Set([
        ...documentsForPairing(deps, pairing, [...folders], reached),
        ...(withLent ? lent : []),
      ]),
    ];
    if (folderIds === undefined) return holding(reached, true);
    if (!Array.isArray(folderIds) || !folderIds.every((id) => typeof id === "string")) {
      throw new AgentRefusedError("invalid", "folderIds must be a list of Folder ids.");
    }
    if (folderIds.length === 0) return holding(reached, true);
    if (!folderIds.every((id) => reached.has(id))) {
      throw new AgentRefusedError("outside-scope", t("agents.problem.outside-scope"));
    }
    return holding(
      new Set(
        folderIds.flatMap((id) =>
          id === NOT_IN_A_FOLDER_ID
            ? [id]
            : deps.foldersInside(id).filter((each) => reached.has(each)),
        ),
      ),
      folderIds.includes(NOT_IN_A_FOLDER_ID),
    );
  };
  /**
   * What the Tools that read for a check give out: `scopeOf` without the item checked now and what
   * is left out with it, so none of them returns it as a source for its own sentences (#5070).
   */
  const readScopeOf = (pairing: AdmittedPairing, folderIds: unknown): string[] => {
    const leftOut = checkedItem.leftOut();
    const reached = scopeOf(pairing, folderIds);
    return leftOut.size === 0 ? reached : reached.filter((id) => !leftOut.has(id));
  };
  /** The Documents shared with this AI that `readScopeOf` leaves out: no other is named to it. */
  const sharedLeftOut = (pairing: AdmittedPairing): Set<string> => {
    const leftOut = checkedItem.leftOut();
    if (leftOut.size === 0) return new Set();
    return new Set(scopeOf(pairing, undefined).filter((id) => leftOut.has(id)));
  };
  /** Refuses a read that names one of `sharedLeftOut` by id or name. */
  const refuseLeftOut = (documentRef: string): void => {
    const reached = [...sharedLeftOut(deps.admit(pairingId))];
    if (reached.length === 0) return;
    const named = deps
      .documentsNamed(reached)
      .find((each) => each.id === documentRef || each.name === documentRef);
    if (named) {
      throw new AgentRefusedError(
        "outside-scope",
        t("agents.read.leftOutOfCheck", { document: clipLabel(named.name) }),
      );
    }
  };
  const defaultSearchScope = (p: AdmittedPairing, f: unknown) =>
    defaultNoteSearchScope(grantMindId, f, deps.noteSearchScope, () => readScopeOf(p, undefined));
  const searchScopeOf = (p: AdmittedPairing, f: unknown) =>
    defaultSearchScope(p, f) ?? readScopeOf(p, f);
  /**
   * The pairing as it is admitted now, once a call has waited: what the User grants may have
   * changed meanwhile (#3458). Refused unless it still reaches every Document in `told`, so nothing
   * read under the earlier grant goes out under one that leaves it out.
   */
  const stillReaching = (told: Iterable<string>): AdmittedPairing => {
    const granted = deps.admit(pairingId);
    const reach = new Set(scopeOf(granted, undefined));
    for (const documentId of told) {
      if (!reach.has(documentId)) {
        throw new AgentRefusedError("outside-scope", t("agents.problem.reachChanged"));
      }
    }
    return granted;
  };
  /** A live Passage of these Documents, or null when it doesn't exist or isn't in scope. */
  const findPassageInScope = (
    pairing: AdmittedPairing,
    inScope: Pick<ReadonlySet<string>, "has">,
    id: string,
  ): WindowedPassage | null => {
    // A Citation's token stands for its Passage too: agents give one where a passageId goes (#3465).
    const token = [...id.matchAll(CITATION_TOKEN)][0]?.[1] ?? id;
    const passage =
      deps.passage(id) ?? deps.passage(deps.citations.find(pairing.id, token)?.passageId ?? "");
    return passage && inScope.has(passage.documentId) ? passage : null;
  };
  /** A live Passage of these Documents, or a refusal that tells nothing of the others. */
  const passageInScope = (
    pairing: AdmittedPairing,
    inScope: ReadonlySet<string>,
    passageId: unknown,
    notFound = (_id: string) => t("agents.problem.not-found"),
  ): WindowedPassage => {
    const id = text(passageId, "passageId", 200);
    const passage = findPassageInScope(pairing, inScope, id);
    if (!passage) {
      const left = findPassageInScope(pairing, sharedLeftOut(pairing), id);
      if (left) refuseLeftOut(left.documentId);
      throw new NotReachedError(notFound(id));
    }
    return passage;
  };
  /**
   * What a Transcript version's text before each of its Passages comes to, by position; null when
   * the version stored now is another.
   */
  const textBefore = (documentId: string, contentHash: string): readonly string[] | null => {
    const key = `${documentId} ${contentHash}`;
    const known = counted.get(key);
    if (known) return known;
    const passages = deps.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER);
    if (passages.some((each, at) => each.contentHash !== contentHash || each.position !== at)) {
      return null;
    }
    const before = [""];
    for (const passage of passages) {
      const last = before.at(-1) ?? "";
      before.push(createHash("sha256").update(`${last}\u0000${passage.text}`).digest("hex"));
    }
    counted.set(key, before);
    for (const oldest of counted.keys()) {
      if (counted.size <= MAX_COUNTED_VERSIONS) break;
      counted.delete(oldest);
    }
    return before;
  };
  /** Where a Passage is in its Document, which its handles keep (#3970). */
  const placeOf = (passage: WindowedPassage): PassagePlace => {
    const before =
      passage.documentKind === "transcript"
        ? textBefore(passage.documentId, passage.contentHash)?.[passage.position]
        : undefined;
    return {
      documentId: passage.documentId,
      position: passage.position,
      ...(before !== undefined && { before }),
    };
  };
  const passageReading = (
    passage: WindowedPassage,
    window = { start: 0, end: passage.text.length },
  ): PassageReading => {
    if (passage.documentKind !== "transcript") {
      const location = label(
        deps.citing.locate(passage),
        passage.pageFrom,
        passage.pageTo,
        passage.documentId,
      );
      const { pageFrom, pageTo } = passage;
      const sheet = passage.documentKind === "xlsx" || passage.documentKind === "csv";
      if (!sheet || pageFrom === null || pageTo === null) return { location };
      // A sheet's rows set aside or out of view are marked, and its wide rows labelled, as an agent reads them (#3963).
      const sheetRows = (shown: string, start: number, focus?: number) =>
        sheetRowsGivenOut(
          shown,
          passage.text,
          deps.pageTexts(passage.documentId, passage.contentHash, pageFrom, pageTo),
          start,
          focus,
        );
      return { location, sheetRows };
    }
    if (passage.pageFrom === null || passage.pageTo === null) return { location: null };
    const units = deps.pageTexts(
      passage.documentId,
      passage.contentHash,
      passage.pageFrom,
      passage.pageTo,
    );
    const span = saidBetween(passage.text, units);
    const speakers = liveDocumentOf(
      { documentId: passage.documentId },
      deps.liveDocuments(),
    )?.speakers;
    const marked = withCueMarks(passage.text, units, speakers, window, (who, ms, label) =>
      shownSpeaker(who, ms, label, t),
    );
    return {
      location: span ? label({ kind: "time", ...span }, null, null, passage.documentId) : null,
      ...(marked !== passage.text.slice(window.start, window.end) && {
        timedText: `${window.start ? "…" : ""}${marked}${window.end < passage.text.length ? "…" : ""}`,
      }),
    };
  };
  const partialFor = (
    documentIds?: readonly string[],
  ): { id: string; name: string; notRead: string }[] =>
    deps.unreadPartial
      ? deps.unreadPartial(documentIds).map(({ id, name, notRead }) => ({ id, name, notRead }))
      : documentIds
        ? deps
            .documentsNamed(documentIds)
            .flatMap((doc) =>
              doc.notRead ? [{ id: doc.id, name: doc.name, notRead: doc.notRead }] : [],
            )
        : [];
  /**
   * The Documents among these with no Passages to read, and why in a word: a Document still being
   * read, one that failed and one with no text are never read as one that lacks what is asked
   * (#3970).
   */
  const unreadOf = (documentIds?: readonly string[]): Unread[] =>
    (documentIds === undefined
      ? (deps.allWithoutPassages?.() ?? [])
      : (deps.withoutPassages?.(documentIds) ?? [])
    ).map((each) => ({
      id: each.id,
      name: each.name,
      why: BEING_READ.has(each.status) ? "reading" : each.status === "failed" ? "failed" : "noText",
    }));
  /** One line: how many of `total` Documents were read, and those not, by why; null when all were. */
  const unreadLine = (unread: readonly Unread[], total: number): string | null => {
    if (unread.length === 0) return null;
    const language = deps.language();
    let named = 0;
    const groups = UNREAD_WHY.flatMap((why) => {
      const names = unread
        .filter((each) => each.why === why)
        .slice(0, Math.max(0, MAX_UNREAD_NAMED - named))
        .map((each) => `“${clipLabel(each.name, MAX_UNREAD_NAME)}”`);
      named += names.length;
      return names.length === 0
        ? []
        : [
            t("agents.unread.group", {
              names: unitsOf(names, language),
              why: t(`agents.unread.why.${why}`),
            }),
          ];
    });
    const more = unread.length - named;
    return t("agents.unread.line", {
      read: total - unread.length,
      total,
      names: [...groups, ...(more > 0 ? [t("agents.unread.more", { count: more })] : [])].join(
        language === "zh-CN" ? "；" : "; ",
      ),
    });
  };
  /** Two sentences said one after the other. */
  /**
   * The Documents read after a part's plan was counted, so not in it (#3970): by name with their ids
   * to read them by, or, past what one answer lists, how to count every part anew; null when none.
   */
  const sinceOf = (
    readSince: readonly string[],
    listed: boolean,
  ): { since: string; sinceIds?: string[] } | null => {
    if (readSince.length === 0) return null;
    if (readSince.length > MAX_SINCE_IDS) {
      return {
        since: t("agents.read.since.many", {
          count: readSince.length,
          restart: t(listed ? "agents.read.since.relist" : "agents.read.since.again"),
        }),
      };
    }
    const language = deps.language();
    const names = deps
      .documentsNamed(readSince.slice(0, MAX_UNREAD_NAMED))
      .map((each) => `“${clipLabel(each.name, MAX_UNREAD_NAME)}”`);
    const more = readSince.length - names.length;
    return {
      since: t("agents.read.since.line", {
        names: [...names, ...(more > 0 ? [t("agents.unread.more", { count: more })] : [])].join(
          language === "zh-CN" ? "、" : ", ",
        ),
      }),
      sinceIds: [...readSince],
    };
  };
  const joinSaid = (first: string, second: string) =>
    `${first}${gap(deps.language(), first, second)}${second}`;
  return {
    scopeOf,
    readScopeOf,
    sharedLeftOut,
    refuseLeftOut,
    defaultSearchScope,
    searchScopeOf,
    stillReaching,
    findPassageInScope,
    passageInScope,
    textBefore,
    placeOf,
    passageReading,
    partialFor,
    unreadOf,
    unreadLine,
    sinceOf,
    joinSaid,
  };
}
