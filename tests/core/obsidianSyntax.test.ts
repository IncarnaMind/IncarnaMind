import { describe, expect, test } from "vitest";
import { parseMarkdown } from "../../src/shared/markdownParse";
import { parseObsidianNote } from "../../src/shared/obsidian";
import { applyObsidianMarkup } from "../../src/shared/obsidianMarkdown";
import { MAX_FRONT_MATTER_SIZE } from "../../src/shared/obsidianYaml";

describe("Obsidian YAML front matter", () => {
  test("parses scalars, lists, dates, booleans, numbers and aliases without putting them in body", () => {
    const raw = [
      "---",
      "title: Field Plan",
      "tags:",
      "  - alpha",
      "  - beta",
      "aliases:",
      "  - Launch Guide",
      "  - 季度路线图",
      "reviewed: true",
      "rating: 5",
      "date: 2026-06-15",
      "empty_field:",
      "---",
      "",
      "# Body Heading",
      "Body text.",
    ].join("\n");

    const parsed = parseObsidianNote(raw);
    expect(parsed.properties.kind).toBe("parsed");
    if (parsed.properties.kind !== "parsed") return;
    expect(parsed.properties.entries.map((entry) => entry.key)).toEqual([
      "title",
      "tags",
      "aliases",
      "reviewed",
      "rating",
      "date",
      "empty_field",
    ]);
    expect(parsed.properties.entries[3]?.value).toEqual({ kind: "boolean", value: true });
    expect(parsed.properties.entries[4]?.value).toEqual({ kind: "number", value: 5 });
    expect(parsed.properties.entries[5]?.value).toEqual({
      kind: "date",
      value: "2026-06-15",
      hasTime: false,
    });
    expect(parsed.properties.entries[6]?.value).toEqual({ kind: "empty" });
    expect(parsed.aliases).toEqual(["Launch Guide", "季度路线图"]);
    expect(parsed.body.trim()).toBe("# Body Heading\nBody text.");
  });

  test("reads singular alias and scalar aliases", () => {
    expect(parseObsidianNote("---\nalias: Short Name\n---\nBody").aliases).toEqual(["Short Name"]);
    expect(parseObsidianNote("---\naliases: Single Alias\n---\nBody").aliases).toEqual([
      "Single Alias",
    ]);
  });

  test("marks broken YAML as broken and excludes it from body", () => {
    const raw = "---\ntitle: [unclosed\ntags: bad_token\n---\n\nClean body.";
    const parsed = parseObsidianNote(raw);
    expect(parsed.properties.kind).toBe("broken");
    if (parsed.properties.kind === "broken") {
      expect(parsed.properties.raw).toContain("title: [unclosed");
    }
    expect(parsed.aliases).toEqual([]);
    expect(parsed.body.trim()).toBe("Clean body.");
  });

  test("refuses oversized front matter and never evaluates JS YAML tags", () => {
    const huge = `---\nbig: "${"x".repeat(MAX_FRONT_MATTER_SIZE + 100)}"\n---\nBody`;
    const bigParsed = parseObsidianNote(huge);
    expect(bigParsed.properties.kind).toBe("broken");
    expect(bigParsed.body.trim()).toBe("Body");

    const jsTag = "---\nfn: !!js/function 'function(){ return 1 }'\n---\nSafe body.";
    const jsParsed = parseObsidianNote(jsTag);
    expect(jsParsed.properties.kind).toBe("broken");
    expect(jsParsed.body.trim()).toBe("Safe body.");
  });

  test("rejects nine levels of repeated YAML aliases immediately as broken YAML", () => {
    const lines = ["---", "a0: &a0 [x, x, x, x, x, x, x, x, x, x]"];
    for (let i = 1; i <= 9; i++) {
      const ref = `*a${i - 1}`;
      lines.push(`a${i}: &a${i} [${Array.from({ length: 10 }, () => ref).join(", ")}]`);
    }
    lines.push("---", "", "Safe body after alias bomb.");
    const started = performance.now();
    const parsed = parseObsidianNote(lines.join("\n"));
    const elapsedMs = performance.now() - started;

    expect(parsed.properties.kind).toBe("broken");
    expect(parsed.aliases).toEqual([]);
    expect(parsed.body.trim()).toBe("Safe body after alias bomb.");
    expect(elapsedMs).toBeLessThan(200);
  });

  test("handles a front-matter-only note cleanly", () => {
    const parsed = parseObsidianNote("---\ntitle: Meta Only\naliases: [Meta Alias]\n---\n");
    expect(parsed.properties.kind).toBe("parsed");
    expect(parsed.aliases).toEqual(["Meta Alias"]);
    expect(parsed.body).toBe("");
  });
});

describe("Obsidian inline syntax, comments, embeds and callouts", () => {
  test("turns wikilinks into their visible words and records exact span offsets", () => {
    const raw =
      "See [[Note A]], [[Note B|custom label]], [[Note C#Section]], and [[#Local Heading]].";
    const parsed = parseObsidianNote(raw);
    expect(parsed.body).toBe("See Note A, custom label, Note C > Section, and Local Heading.");
    expect(parsed.spans.map((span) => parsed.body.slice(span.start, span.end))).toEqual([
      "Note A",
      "custom label",
      "Note C > Section",
      "Local Heading",
    ]);
    expect(parsed.spans[0]).toMatchObject({ kind: "wikilink", target: "Note A" });
    expect(parsed.spans[1]).toMatchObject({ kind: "wikilink", target: "Note B" });
    expect(parsed.spans[2]).toMatchObject({
      kind: "wikilink",
      target: "Note C",
      subpath: "Section",
    });
    expect(parsed.spans[3]).toMatchObject({
      kind: "wikilink",
      target: "",
      subpath: "Local Heading",
    });
  });

  test("handles escaped pipes inside Markdown tables", () => {
    const raw = "| Col |\n| --- |\n| [[Reference\\|Alias Text]] |";
    const parsed = parseObsidianNote(raw);
    expect(parsed.body).toBe("| Col |\n| --- |\n| Alias Text |");
    expect(parsed.spans[0]).toMatchObject({ kind: "wikilink", target: "Reference" });
  });

  test("keeps embeds on one line with filename and parses optional dimensions", () => {
    const raw = "Intro\n![[folder/diagram.png|320x180]]\n![[paper.pdf#page=3]]\n![[Sub Note]]\nEnd";
    const parsed = parseObsidianNote(raw);
    expect(parsed.body).toBe("Intro\ndiagram.png\npaper.pdf\nSub Note\nEnd");
    expect(parsed.spans[0]).toMatchObject({
      kind: "embed",
      target: "folder/diagram.png",
      width: 320,
      height: 180,
    });
    expect(parsed.spans[1]).toMatchObject({
      kind: "embed",
      target: "paper.pdf",
      subpath: "page=3",
    });
    expect(parsed.spans[2]).toMatchObject({ kind: "embed", target: "Sub Note" });
  });

  test("strips inline and multi-line comments and renders highlights without markers", () => {
    const raw = "Keep ==marked text== here. %%inline secret%%\n%%\nmulti\nline\n%%\nStill visible.";
    const parsed = parseObsidianNote(raw);
    expect(parsed.body).not.toContain("inline secret");
    expect(parsed.body).not.toContain("multi");
    expect(parsed.body).toContain("Keep marked text here.");
    expect(parsed.body).toContain("Still visible.");
    const hl = parsed.spans.find((span) => span.kind === "highlight");
    expect(hl).toBeDefined();
    if (hl) expect(parsed.body.slice(hl.start, hl.end)).toBe("marked text");
  });

  test("supports wikilinks nested inside highlights", () => {
    const raw = "Read ==the [[Spec|full spec]] carefully== now.";
    const parsed = parseObsidianNote(raw);
    expect(parsed.body).toBe("Read the full spec carefully now.");
    const blocks = applyObsidianMarkup(
      parseMarkdown(parsed.body),
      parsed.body,
      parsed.spans,
      parsed.callouts,
    );
    expect(blocks[0]?.kind).toBe("paragraph");
    if (blocks[0]?.kind !== "paragraph") return;
    const hl = blocks[0].inlines.find((inline) => inline.kind === "highlight");
    expect(hl?.kind).toBe("highlight");
    if (hl?.kind === "highlight") {
      expect(hl.children.some((child) => child.kind === "wikilink")).toBe(true);
    }
  });

  test("converts callouts into quotes with titles and annotates quote blocks", () => {
    const raw = "> [!note]+ Custom Title\n> First line.\n\n> [!warning]\n> Watch out.";
    const parsed = parseObsidianNote(raw);
    expect(parsed.body).toContain("> Custom Title\n>\n> First line.");
    expect(parsed.body).toContain("> Warning\n>\n> Watch out.");
    expect(parsed.callouts).toHaveLength(2);
    const blocks = applyObsidianMarkup(
      parseMarkdown(parsed.body),
      parsed.body,
      parsed.spans,
      parsed.callouts,
    );
    expect(blocks[0]).toMatchObject({ kind: "quote", callout: { type: "note" } });
    expect(blocks[1]).toMatchObject({ kind: "quote", callout: { type: "warning" } });
  });

  test("leaves code fences, inline code, and backslash-escaped marks untouched", () => {
    const raw = [
      "Inline `[[CodeLink]] ==not hl== %%not comment%%` stays.",
      "Escaped \\[[NotALink]] and \\==not highlight== stay.",
      "```md",
      "[[FencedLink]]",
      "%%fenced comment%%",
      "==fenced highlight==",
      "```",
    ].join("\n");
    const parsed = parseObsidianNote(raw);
    expect(parsed.body).toContain("`[[CodeLink]] ==not hl== %%not comment%%`");
    expect(parsed.body).toContain("[[FencedLink]]");
    expect(parsed.body).toContain("%%fenced comment%%");
    expect(parsed.body).toContain("==fenced highlight==");
    expect(parsed.spans).toHaveLength(0);
  });
});
