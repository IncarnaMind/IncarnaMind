/**
 * A version that reads the same is another file all the same: its author, dates and size are its
 * own, so what rests on one of them is asked again, and what rests on its text is not (#5027).
 */
import { describe, expect, test } from "vitest";
import type { CitationLocation, ClaimCheckAttributes } from "../../src/core/api";
import { citationState } from "../../src/shared/citations";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { versionsNow } from "../../src/shared/readAlike";
import { signOffShown } from "../../src/shared/signOffs";

const SAVED_AGAIN = [{ id: "prices", contentHash: "now", readAlike: ["before"] }];

const citing = (location: CitationLocation) => ({
  documentId: "prices",
  passageId: null,
  documentName: "Prices",
  contentHash: "before",
  pageFrom: null,
  pageTo: null,
  location,
  quote: "Prices",
  check: "found" as const,
  checkReason: null,
});

const checked = (location: CitationLocation): ClaimCheckAttributes => ({
  id: "check",
  request: "check-note",
  action: "check-against-documents",
  state: "supported",
  reason: null,
  detail: null,
  providerId: "provider",
  modelId: "model",
  text: "The price list is of 3 December.",
  evidence: citing(location),
  says: null,
  unsupported: null,
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [{ documentId: "prices", contentHash: "before" }],
  excluded: [],
  checkedAt: "2026-12-21T09:00:00.000Z",
});

const LOCATIONS: [string, CitationLocation, boolean][] = [
  ["its text", { kind: "page", from: 1, to: 1 }, false],
  ["its author", { kind: "properties", property: "author", value: "Ada" }, true],
  [
    "its modified date",
    { kind: "properties", property: "modified", value: "2026-12-03T09:00:00Z" },
    true,
  ],
  ["its size", { kind: "properties", property: "size", value: "20480" }, true],
];

describe("a Document saved again that reads the same", () => {
  const versions = versionsNow(SAVED_AGAIN);

  test.each(LOCATIONS)("what rests on %s", (_, location, again) => {
    const check = checked(location);
    expect(
      claimCheckShown(check, {
        text: check.text,
        versions,
        folderId: null,
        scope: null,
        footing: new Map(),
      }),
    ).toEqual(again ? { state: "needs-recheck", why: "new-version" } : { state: "supported" });
    expect(citationState(citing(location), SAVED_AGAIN).changedAfterCited).toBe(again);
    const record = {
      id: "mark",
      target: { kind: "citation", id: "citation" },
      at: "2026-12-21T09:00:00.000Z",
      contentHash: "basis",
      deletedAt: null,
      name: "Ada",
      personId: "p1",
      versions: { prices: "before" },
    } as const;
    expect(signOffShown(record, "basis", [citing(location)], versions).state).toBe(
      again ? "changed" : "checked",
    );
  });
});
