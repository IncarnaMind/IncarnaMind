import { describe, expect, test } from "vitest";
import type { CitationAttributes, ClaimCheckAttributes } from "../../src/core/api";
import {
  createWallGate,
  evaluateSentenceMarkWall,
  markReadSet,
} from "../../src/core/checkRecord/wallGate";

const quoteIn = (documentId: string, quote: string, unsure?: string): CitationAttributes => ({
  passageId: `p-${documentId}`,
  documentId,
  documentName: documentId,
  contentHash: `h-${documentId}`,
  pageFrom: 1,
  pageTo: 1,
  location: { kind: "page", from: 1, to: 1 },
  quote,
  ...(unsure
    ? { check: "cant-check", checkReason: "unsure-word", unsure: [unsure] }
    : { check: "found" }),
});

const documents = ["bill", "ledger", "scan"].map((id) => ({ id, contentHash: `h-${id}` }));

/** A mark held for a scan's unsure word, its kept verdict and its other unsure quote elsewhere. */
const held = (found: string, beside: string): ClaimCheckAttributes => ({
  id: "check",
  request: "request",
  action: "check-against-documents",
  state: "not-checked",
  text: "Water charges for Q3 totalled £2.4 million across 14 depots.",
  evidence: quoteIn("bill", "Q3 water charges were £2.4 million.", "£2.4"),
  says: null,
  unsupported: null,
  calculation: null,
  reason: "unsure-word",
  detail: "£2.4",
  providerId: null,
  modelId: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [{ documentId: "bill", contentHash: "h-bill" }],
  excluded: [],
  checkedAt: "2026-12-17T00:00:00.000Z",
  given: {
    verdict: "supported",
    says: null,
    unsupported: null,
    calculation: null,
    found: [quoteIn(found, "Charges cover all depots.")],
  },
  scanQuotes: [quoteIn(beside, "Charges cover 14 depots.", "14")],
});

describe("a wall weighs the quotes a held mark keeps for a scan's unsure words (#4346)", () => {
  // protects=a copied Note's mark held for a scan's unsure word is withheld when its kept verdict's found quote or its other unsure quote is in a Folder kept inside, as a quote the mark shows is (#4346); fails_when=a wall reads only the mark's evidence and versions, so a kept quote from a walled Document crosses it
  test.each([
    ["the kept verdict's found quote", "ledger", "bill"],
    ["the other unsure quote", "bill", "scan"],
  ])("withholds the mark when %s is walled", (_, found, beside) => {
    const check = held(found, beside);
    const walled = found === "ledger" ? "ledger" : "scan";
    const gate = createWallGate({
      documents,
      keptInside: (id) => (id === walled ? "Private Folder" : null),
      hasWall: true,
    });
    const wall = evaluateSentenceMarkWall(null, check, gate);
    expect(wall.withholdReason).toBe(true);
    expect([...wall.walledFolders]).toEqual(["Private Folder"]);
    expect(markReadSet(null, check, documents).documentIds).toContain(walled);
  });

  // protects=with every kept quote open, the held mark crosses as before (#4346); fails_when=the new quotes withhold a mark no wall covers
  test("lets the mark through when nothing it keeps is walled", () => {
    const gate = createWallGate({ documents, keptInside: () => null, hasWall: false });
    expect(evaluateSentenceMarkWall(null, held("ledger", "scan"), gate).withholdReason).toBe(false);
  });
});
