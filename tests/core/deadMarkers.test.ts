import { describe, expect, test } from "vitest";
import { withoutDeadMarkers } from "../../src/core/answers/citations";






describe("The text without markers nothing backs", () => {
  // protects=a marker no Citation backs goes with the space before it unless a word follows, in English and Chinese, while a backed marker, a marker in code and a footnote definition stay; fails_when=a backed marker goes, code changes, or a definition loses its marker; no_claim=none beyond protects.
  test("goes with its space, and code, footnote definitions and backed markers stay", () => {
    const backed = (marker: number) => marker === 1;
    expect(withoutDeadMarkers("A claim [^2]. Another [^1][^3], then more.", backed)).toBe(
      "A claim. Another [^1], then more.",
    );
    expect(withoutDeadMarkers("先说一点[^2]。再说一点[^1][^3]。", backed)).toBe(
      "先说一点。再说一点[^1]。",
    );
    expect(withoutDeadMarkers("See [^2]word and a [^3] sign.", backed)).toBe(
      "See word and a sign.",
    );
    const kept = ["Write `[^2]` for it.", "```", "[^2]", "```", "", "[^2]: Source, p. 1"].join(
      "\n",
    );
    expect(withoutDeadMarkers(kept, backed)).toBe(kept);
    for (const written of [
      "Write ``a [^2] b`` for it.",
      "The sum $x[^2] + y$ stays.",
      "$$\nx[^2]\n$$",
    ]) {
      expect(withoutDeadMarkers(written, backed)).toBe(written);
    }
    expect(withoutDeadMarkers("| A [^2] | B [^1] |\n|:--|:--|\n| C [^3] | D |", backed)).toBe(
      "| A | B [^1] |\n|:--|:--|\n| C | D |",
    );
  });

  // protects=a marker no Citation backs goes before a colon mid-line too, as before a table, in English and Chinese, while a definition starting its line stays (#2769); fails_when=a marker followed by a colon is read as a definition and stays in the text; no_claim=none beyond protects.
  test("goes before a colon mid-line, and a definition starting its line stays", () => {
    const backed = (marker: number) => marker === 1;
    expect(
      withoutDeadMarkers("Table 1 compares width *d*[^2]:\n\n| a | b |\n|:--|:--|", backed),
    ).toBe("Table 1 compares width *d*:\n\n| a | b |\n|:--|:--|");
    expect(withoutDeadMarkers("见下表[^2]:\n\n- 一[^1]", backed)).toBe("见下表:\n\n- 一[^1]");
    expect(withoutDeadMarkers("Sources:\n   [^2]: Tides, p. 3", backed)).toBe(
      "Sources:\n   [^2]: Tides, p. 3",
    );
  });
});
