import { describe, expect, it } from "vitest";
import { unlinkedReplyCitationState } from "../../src/core/agents/citations";
import type { KeptCitationText } from "../../src/core/api";

describe("unlinkedReplyCitationState (#4256)", () => {
  const citation = {
    documentId: "doc-1",
    contentHash: "hash-1",
    pageFrom: 2,
    pageTo: 2,
  };
  const kept: KeptCitationText[] = [
    {
      documentId: "doc-1",
      contentHash: "hash-1",
      units: [2],
    },
  ];

  it("keeps the Citation found when its quoted text was retained on unlink", () => {
    expect(unlinkedReplyCitationState(citation, kept)).toEqual({
      check: "found",
      checkReason: null,
    });
  });

  it("marks the Citation cant-check / document-removed when no quoted text was retained", () => {
    expect(unlinkedReplyCitationState(citation, [])).toEqual({
      check: "cant-check",
      checkReason: "document-removed",
    });
  });

  it("does not promote a previously unfound Citation to found", () => {
    expect(unlinkedReplyCitationState(citation, kept, false)).toEqual({
      check: "cant-check",
      checkReason: "document-removed",
    });
  });
});
