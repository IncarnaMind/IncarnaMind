import { describe, expect, test } from "vitest";
import {
  createReadableQuoteReader,
  exactMatchRange,
} from "../../src/core/documents/readableQuoteReader";

describe("readableQuoteReader (#4376, #4837)", () => {
  // protects=readable-quote reader keys its page cache by (documentId, contentHash, pageFrom, pageTo) so different versions never collide, and enforces word boundaries on exact matches; fails_when=page cache reuses another hash's pages or exactMatchRange matches inside a larger word
  test("keys page cache by contentHash and enforces word boundaries on exact matches", () => {
    const calls: string[] = [];
    const reader = createReadableQuoteReader({
      find: (id) => ({ id, content_hash: "v1", kind: "markdown" }),
      parseId: (id) => String(id),
      pageTexts: (id, hash) => {
        calls.push(`${id}:${hash}`);
        return [
          {
            kind: "page",
            page: 1,
            text:
              hash === "v1"
                ? "The category is open. A cat sat on the mat."
                : "Version two replaced the mat with a rug.",
          },
        ];
      },
      ownLines: new Set(["markdown"]),
    });

    expect(
      reader({ documentId: "doc-1", contentHash: "v1", pageFrom: 1, pageTo: 1, quote: "cat" }),
    ).toBe("cat");
    // Repeat on same hash hits cache without re-reading pageTexts.
    expect(
      reader({ documentId: "doc-1", contentHash: "v1", pageFrom: 1, pageTo: 1, quote: "cat" }),
    ).toBe("cat");
    expect(calls).toEqual(["doc-1:v1"]);

    // Different contentHash on the same documentId reads its own page text instead of colliding.
    expect(
      reader({ documentId: "doc-1", contentHash: "v2", pageFrom: 1, pageTo: 1, quote: "rug" }),
    ).toBe("rug");
    expect(calls).toEqual(["doc-1:v1", "doc-1:v2"]);

    // Word boundary: exactMatchRange skips mid-word "cat" inside "category" and matches standalone "cat".
    expect(exactMatchRange("The category is open. A cat sat on the mat.", "cat")).toEqual({
      start: 24,
      end: 27,
    });
    expect(exactMatchRange("The category is open.", "cat")).toBeNull();
  });
});
