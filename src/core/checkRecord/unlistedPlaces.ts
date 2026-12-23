import type * as Y from "yjs";
import { tableShownIn } from "../../shared/analysisTables";
import type { NodeJSON } from "../../shared/blockJson";
import {
  type CheckRow,
  type CountedSentence,
  checkRows,
  countSentence,
  countTable,
  type NoteHealth,
} from "../../shared/noteHealth";
import { isWallBlocked, type WallCheckOutcome, type WallGate } from "./wallGate";

/** The places the page counts in these rows that `sentences` doesn't hold: Analysis tables, and Citations not found (#4138). */
export interface UnlistedPlaces {
  supported: number;
  look: number;
}

/**
 * Counts a Note's places without a listed result, as whoever the record is for may be told: with a
 * `reach`, one resting on a Document beyond it, or kept inside another Folder, is not checked (#4275).
 */
export function createPlaceCounter(
  health: NoteHealth,
  gate: WallGate,
  reach: ReadonlySet<string> | null,
) {
  const isBeyond = (outcome: WallCheckOutcome) => reach !== null && isWallBlocked(outcome);
  return {
    sentence(sentence: CountedSentence): void {
      const told = sentence.citations.filter(
        ({ attributes }) => !isBeyond(gate.checkCitation(attributes)),
      );
      const notFound = (citations: CountedSentence["citations"]) =>
        citations.some(({ check }) => check === "not-found");
      const withheld = notFound(sentence.citations) && !notFound(told);
      countSentence(health, {
        ...sentence,
        citations: told,
        ...(withheld && { state: { kind: "to-check", fresh: false, why: "failed" } }),
      });
    },
    table(from: number, doc: Y.Doc, node: NodeJSON, versions: ReadonlyMap<string, string>): void {
      const beyond = (id: string) => (isBeyond(gate.checkId(id)) ? id : null);
      const shown = tableShownIn(
        doc,
        node,
        "en",
        versions,
        reach === null ? gate.keptInside : beyond,
      );
      if (reach !== null && shown.state.kind === "kept-inside") {
        health.checkable++;
        health.toCheck.push(from);
      } else countTable(health, from, shown);
    },
  };
}

export function unlistedCounts(health: NoteHealth): {
  notChecked: number;
  unlisted: UnlistedPlaces;
} {
  const rows = new Map(checkRows(health).map(({ row, places }) => [row, places.length]));
  const placesIn = (row: CheckRow) => rows.get(row) ?? 0;
  return {
    notChecked: placesIn("toCheck") + placesIn("cantCheck"),
    unlisted: { supported: placesIn("supported"), look: placesIn("look") },
  };
}
