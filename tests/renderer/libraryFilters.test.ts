import { describe, expect, test } from "vitest";
import type { Document } from "../../src/core/api";
import { libraryStatus } from "../../src/renderer/src/libraryFilters";

type Shape = Pick<Document, "id" | "kind" | "creationDate" | "status" | "fileStatus">;

let next = 0;
/** A ready PDF from 2023 whose file is where it was, unless said otherwise. */
const doc = (changes: Partial<Shape> = {}): Shape => ({
  id: `doc-${++next}`,
  kind: "pdf",
  creationDate: "2023-05-01",
  status: "ready",
  fileStatus: "available",
  ...changes,
});

describe("a Document's status in the Library", () => {
  test("its file comes first: missing or unavailable, whatever its processing", () => {
    expect(libraryStatus(doc({ fileStatus: "missing", status: "failed" }))).toBe("missing");
    expect(libraryStatus(doc({ fileStatus: "unavailable", status: "embedding" }))).toBe(
      "unavailable",
    );
  });

  test("then its processing: ready is available, any step before it is not indexed yet", () => {
    expect(libraryStatus(doc())).toBe("available");
    for (const status of ["queued", "extracting", "waiting-for-model", "embedding"] as const) {
      expect(libraryStatus(doc({ status }))).toBe("not-indexed");
    }
    expect(libraryStatus(doc({ status: "failed" }))).toBe("failed");
    expect(libraryStatus(doc({ status: "no-text" }))).toBe("no-text");
  });
});
