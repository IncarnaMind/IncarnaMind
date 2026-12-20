/**
 * Words an Answer puts in quotation marks (#483), at the edges: each kind of
 * quotation mark, two quotes in a sentence, a Document that wraps its lines,
 * a page that can't be checked, and two Citations in one sentence.
 */
import { describe, expect, test } from "vitest";
import { recheckKept } from "../../src/core/answers/citations";
import type { RecheckDocuments } from "../../src/core/answers/recheckDocuments";




describe("Quoted words, at the edges", { timeout: 30_000 }, () => {









  
  describe("a Citation kept through Edit with AI", () => {
    const documentsWith = (text: string): RecheckDocuments => ({
      currentVersion: () => "v2",
      documentName: () => "Site safety report.md",
      pageTexts: () => [{ page: 1, text, kind: "page" }],
      passagesCovering: () => [{ id: "passage", text }],
    });
    const kept = {
      documentId: "document",
      contentHash: "v1",
      pageFrom: 1,
      pageTo: 1,
      quote: "coverage reached 98% of site staff",
      check: "not-found",
      checkReason: "quoted-words-not-on-pages",
      quotedWords: {
        answer: [{ text: "training coverage reached 98% of site staff", found: false }],
        closest: null,
      },
    };

    test("stays not found while the Document's current version lacks the words, though it has the quote", () => {
      expect(
        recheckKept(documentsWith("Safety training: coverage reached 98% of site staff."), kept),
      ).toBeNull();
    });

    test("is found, with no quoted words kept, once the current version has them", () => {
      const now = recheckKept(
        documentsWith("Our training coverage reached 98% of site staff."),
        kept,
      );

      expect(now).toMatchObject({ check: "found", checkReason: null });
      expect(now).not.toHaveProperty("quotedWords");
    });

    test("once checked again in the current version, says nothing of the page its quoted words ran on to", () => {
      const now = recheckKept(
        documentsWith("Safety training: coverage reached 98% of site staff."),
        {
          ...kept,
          check: "found",
          checkReason: null,
          quotedWords: { runsOnTo: { kind: "page", from: 2, to: 2 } },
        },
      );

      expect(now).toMatchObject({ check: "found", contentHash: "v2" });
      expect(now).not.toHaveProperty("quotedWords");
    });
  });

  });
