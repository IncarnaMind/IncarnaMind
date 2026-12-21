import { unitsOf } from "../../../shared/i18n/join";
import { notReadSummary } from "../../documents/notRead";
import type { WindowedPassage } from "../../documents/search";
import {
  MAX_PARTED_CHARS,
  MAX_PARTED_PASSAGES,
  ONE_READ_TOKENS,
  type PartDocument,
  planParts,
  wordsPrint,
} from "../readParts";
import { AgentRefusedError } from "../refusals";
import { type ChangedCite, replacedNotKeptLines, reportCiteLines } from "../reportMovedFiles";
import {
  type JsonSize,
  joinedTokens,
  jsonSize,
  type ResultBound,
  sizesAdded,
} from "../resultBound";
import type { AccessStage2 } from "./base";
import type { createCallFormat } from "./callFormat";
import { MAX_LISTED_PART_CHARS, PIECE } from "./constants";
import type { AdmittedPairing } from "./noteTypes";
import {
  type CountedDocument,
  type DocumentState,
  MAX_UNREAD_NAME,
  type PartPlan,
  type PartRange,
  SOME_PLAN,
  WIDEST,
} from "./partPlan";
import type { createReadDocument } from "./readDocument";
import type { createReadState } from "./readState";
import type { createAccessScope } from "./scope";

export function createReadParts(
  base: AccessStage2,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  readStateMod: ReturnType<typeof createReadState>,
  readDocumentMod: ReturnType<typeof createReadDocument>,
) {
  const { currentPartBound, deps, passageCites, planHandle, t } = base;
  const { clipLabel } = callFormatMod;
  const { partialFor } = scopeMod;
  const { notReadRoom, servedSize, stateRoom, stateSaid } = readStateMod;
  const { windowsOf } = readDocumentMod;
  /** Documents' names as a line says them: each quoted, joined in the User's language. */
  const namesSaid = (names: readonly string[]) =>
    unitsOf(
      names.map((each) => `“${clipLabel(each, MAX_UNREAD_NAME)}”`),
      deps.language(),
    );
  /**
   * What a report is told of the sentences it left unmarked for their Citations, by their numbers
   * on the page it holds (#4040): a Passage that changed since it was read, by its Documents' names,
   * and handles that aren't known.
   */
  const citeSay = {
    t,
    units: (items: readonly string[]) => unitsOf(items, deps.language()),
    names: namesSaid,
  };
  const citeLines = (
    changed: readonly ({ n: number } & ChangedCite)[],
    unknown: readonly number[],
    removed: readonly string[] = [],
  ) => reportCiteLines(changed, unknown, citeSay, removed);
  const replacedLines = (sentences: readonly number[]) => replacedNotKeptLines(sentences, citeSay);
  /** What a part of a plan says to a call whose `cited` is not the plan's (#3970). */
  const handlesSaid = (cited: boolean) =>
    t(cited ? "agents.read.handles.with" : "agents.read.handles.without");
  /** The split Documents named as changed before this part, to read again; none when empty. */
  const rereadOf = (documentIds: readonly string[]) => {
    if (documentIds.length === 0) return {};
    return {
      reread: t("agents.read.reread", {
        names: namesSaid(deps.documentsNamed(documentIds).map((each) => each.name)),
      }),
      rereadIds: [...documentIds],
    };
  };
  const planHolds = (plan: PartPlan, documentId: string) =>
    plan.plan.some((inPart) => inPart.some((segment) => segment.documentId === documentId));
  /**
   * The parts `documentIds` are read in, in this order, and the Passage text weighed; no plan past
   * `room` or `MAX_PARTED_CHARS` of it, or past `MAX_PARTED_PASSAGES`. Every Passage is weighed as
   * a part writes it, `cited` or not as the plan serves it, beside the lines every part of the
   * plan carries, `unread` among them, so a part holds what was counted for it while the
   * Documents stay as they were (#3970). `tokens`: the token estimate of what the planned parts
   * serve, each Document weighed with the state the plan gives it and without room kept for growth
   * or wider frames.
   */
  const partsOf = (
    pairing: AdmittedPairing,
    documentIds: readonly string[],
    unread: string | null,
    made: Pick<PartPlan, "asked" | "cited" | "listed">,
    room = MAX_PARTED_CHARS,
    limit: ResultBound = currentPartBound(),
  ):
    | { plan: PartPlan; chars: number; tokens: number }
    | { plan: null; chars: number; reason: "tooMuch" | "room" } => {
    const settled = stateRoom([
      { kind: "whole" },
      { kind: "endAfter", parts: { from: 1, to: 2 } },
      { kind: "later", parts: { from: 1, to: 2, plan: SOME_PLAN, beyondOneRead: false } },
      { kind: "later", parts: { from: 1, to: 2, plan: SOME_PLAN, beyondOneRead: true } },
    ]);
    // Grown since the count, a Document's end says so, with a next to read on from.
    const grown = stateRoom([{ kind: "next", count: 0, total: 0 }]);
    const more = {
      wide: Math.max(0, grown.wide - settled.wide),
      other: Math.max(0, grown.other - settled.other),
      ascii: Math.max(0, grown.ascii - settled.ascii),
      bytes: Math.max(0, grown.bytes - settled.bytes),
    };
    const standIn = made.cited ? passageCites.standInNumber(pairing.id, MAX_PARTED_PASSAGES) : 0;
    const weighed: PartDocument[] = [];
    const names = new Map<string, string>();
    const counted = new Map<string, CountedDocument>();
    const ends = new Map<string, { position: number; chars: number }>();
    let chars = 0;
    let count = 0;
    for (const documentId of documentIds) {
      const passages = deps.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER);
      const first = passages[0];
      if (!first) continue;
      for (const passage of passages) chars += passage.text.length;
      count += passages.length;
      counted.set(documentId, {
        version: first.contentHash,
        passages: passages.map(({ position, text }) => ({ position, words: wordsPrint(text) })),
      });
      const last = passages.at(-1) ?? first;
      ends.set(documentId, { position: last.position, chars: last.text.length });
      names.set(documentId, first.documentName);
      if (chars > MAX_PARTED_CHARS || count > MAX_PARTED_PASSAGES) {
        return { plan: null, chars, reason: "tooMuch" };
      }
      if (chars > room) {
        return {
          plan: null,
          chars,
          reason: room >= MAX_LISTED_PART_CHARS ? "tooMuch" : "room",
        };
      }
      const opening = jsonSize({
        documentId,
        document: first.documentName,
        ...(made.cited ? { text: "" } : { passages: [] }),
      });
      const longest = (measure: (passage: WindowedPassage) => number) =>
        Math.max(...passages.map(measure));
      const next = `${"0".repeat(longest((each) => each.passageId.length))}${PIECE}${longest((each) => each.text.length)}`;
      weighed.push({
        documentId,
        size: sizesAdded([opening, settled]),
        ending: sizesAdded([more, jsonSize({ next })]),
        passages: windowsOf(passages).map(({ passage, window }) => ({
          passageId: passage.passageId,
          position: passage.position,
          size: servedSize(pairing, passage, window, made.cited, standIn),
        })),
      });
    }
    const frame = jsonSize({
      part: WIDEST,
      parts: WIDEST,
      plan: SOME_PLAN,
      documents: [],
      handles: handlesSaid(made.cited),
      ...(unread !== null && { unread }),
    });
    const framed = sizesAdded([frame, notReadRoom(partialFor(documentIds))]);
    const plan = planParts(weighed, framed, limit);
    const spans = new Map<string, PartRange>();
    plan.forEach((inPart, at) => {
      for (const { documentId } of inPart) {
        spans.set(documentId, { from: spans.get(documentId)?.from ?? at + 1, to: at + 1 });
      }
    });
    const weighedById = new Map(weighed.map((each) => [each.documentId, each]));
    const parts = plan.length;
    const tokensOfPlan = (beyondOneRead: boolean) =>
      plan.reduce((sum, inPart, at) => {
        const part = at + 1;
        const notRead = notReadSummary(partialFor(inPart.map((each) => each.documentId)));
        const sizes: JsonSize[] = [
          jsonSize({
            part,
            parts,
            plan: SOME_PLAN,
            documents: [],
            ...(notRead !== null && { notRead }),
            ...(unread !== null && { unread }),
          }),
        ];
        for (const segment of inPart) {
          const span = spans.get(segment.documentId) ?? { from: part, to: part };
          const state: DocumentState =
            part < span.to
              ? {
                  kind: "later",
                  parts: { from: part + 1, to: span.to, plan: SOME_PLAN, beyondOneRead },
                }
              : span.from < part
                ? { kind: "endAfter", parts: { from: span.from, to: part - 1 } }
                : { kind: "whole" };
          sizes.push(
            jsonSize({
              documentId: segment.documentId,
              document: names.get(segment.documentId) ?? "",
              ...(made.cited ? { text: "" } : { passages: [] }),
              state: stateSaid(state),
            }),
          );
          const doc = weighedById.get(segment.documentId);
          if (doc) {
            for (const passage of doc.passages) {
              if (passage.position >= segment.from && passage.position <= segment.to) {
                sizes.push(passage.size);
              }
            }
          }
        }
        return sum + joinedTokens(sizes);
      }, 0);
    const firstTokens = tokensOfPlan(false);
    const tokens = firstTokens >= ONE_READ_TOKENS ? tokensOfPlan(true) : firstTokens;
    const segments = new Map<string, number>();
    for (const segment of plan.flat()) {
      segments.set(segment.documentId, (segments.get(segment.documentId) ?? 0) + 1);
    }
    const split = new Map(
      [...counted].filter(([documentId]) => (segments.get(documentId) ?? 0) > 1),
    );
    return {
      plan: {
        ...made,
        handle: planHandle(),
        ids: documentIds,
        names,
        plan,
        split,
        ends,
        reread: new Set(),
        tokens,
      },
      chars,
      tokens,
    };
  };
  /** The Document ids a read by parts names, each once, in the order given. */
  const idsAsked = (given: unknown): string[] => {
    if (
      !Array.isArray(given) ||
      given.length === 0 ||
      !given.every((each): each is string => typeof each === "string")
    ) {
      throw new AgentRefusedError("invalid", "documentIds must list Document ids.");
    }
    return [...new Set(given)];
  };
  /** The Documents filed in a Folder, as `list_minds` lists them: those the pairing reaches, by name. */
  const filedIn = (folderId: string, reach: ReadonlySet<string>): string[] => {
    const held = new Set(deps.noteTranscripts().map((each) => each.documentId));
    return deps
      .documentsNamed(deps.documentsIn([folderId]).filter((id) => reach.has(id) && !held.has(id)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((each) => each.id);
  };
  return {
    namesSaid,
    citeSay,
    citeLines,
    replacedLines,
    handlesSaid,
    rereadOf,
    planHolds,
    partsOf,
    idsAsked,
    filedIn,
  };
}
