import { describe, expect, test } from "vitest";
import type { TabItem } from "../../src/core/api";
import { firstOfOneTabEach } from "../../src/shared/layoutReveal";

describe("a saved layout from before All (#4169)", () => {
  test("keeps the first All and Home tab and every other tab, dropping a second All", () => {
    const keep = firstOfOneTabEach();
    const items: TabItem[] = [
      { kind: "library" },
      { kind: "mind", mindId: "a" },
      { kind: "home" },
      { kind: "library" },
      { kind: "document", documentId: "d" },
      { kind: "home" },
      { kind: "mind", mindId: "a" },
    ];
    expect(items.filter(keep)).toEqual([
      { kind: "library" },
      { kind: "mind", mindId: "a" },
      { kind: "home" },
      { kind: "document", documentId: "d" },
      { kind: "mind", mindId: "a" },
    ]);
  });
});
