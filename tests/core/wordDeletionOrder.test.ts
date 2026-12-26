import type { JSONContent } from "@tiptap/core";
import { expect, test } from "vitest";
import { parseXml, type XmlElement } from "../../src/core/documents/formats/xml";
import { createTempDataFolder, startCore } from "../helpers/core";
import { unzip } from "../helpers/docx";
import { editMind, readMind } from "../helpers/minds";
import { walkWordFile } from "../helpers/sentWordWalk";
import { NUMBERING, paragraph, run, table, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const begin =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const bookmark = '<w:bookmarkStart w:id="1" w:name="place"/><w:bookmarkEnd w:id="1"/>';
const control = (inside: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="1"/></w:sdtPr><w:sdtContent>${inside}</w:sdtContent></w:sdt>`;
const hasTarget = (node: JSONContent) => JSON.stringify(node).includes("TARGET");

test("a corrected file keeps its original contents order when all changes are rejected", async () => {
  const { faults } = await walkWordFile(14512183);
  expect(faults).toEqual([]);
}, 30_000);

test.each([
  [
    "paragraph in a field",
    paragraph(begin + run("BEFORE")) + paragraph("TARGET") + paragraph(run("AFTER") + end),
    false,
  ],
  [
    "heading beside a bookmark",
    paragraph(bookmark + run("BEFORE")) +
      paragraph("TARGET", { style: "Heading1" }) +
      paragraph("AFTER"),
    false,
  ],
  [
    "list item inside a content control",
    control(
      paragraph("BEFORE", { numId: 1 }) +
        paragraph("TARGET", { numId: 1 }) +
        paragraph("AFTER", { numId: 1 }),
    ),
    false,
  ],
  [
    "paragraph at a section end",
    paragraph("BEFORE") +
      paragraph("TARGET", { sectPr: '<w:sectPr><w:type w:val="nextPage"/></w:sectPr>' }) +
      paragraph("AFTER"),
    false,
  ],
  ["table row", table([["BEFORE"], ["TARGET"], ["AFTER"]]), true],
])("rejecting deletion keeps a %s in place", async (_name, body, row) => {
  const core = startCore(await createTempDataFolder());
  const { mindId, client } = await importWordBytes(
    core,
    await createTempDataFolder(),
    wordFile({ body, numbering: NUMBERING }),
    { origin: "own" },
  );
  expect(JSON.stringify(readMind(client).toJSON())).toContain("TARGET");
  editMind(client, (blocks) =>
    blocks.flatMap((block) => {
      if (row && block.type === "table")
        return [{ ...block, content: block.content?.filter((item) => !hasTarget(item)) }];
      if (block.type === "orderedList" || block.type === "bulletList")
        return [{ ...block, content: block.content?.filter((item) => !hasTarget(item)) }];
      return hasTarget(block) ? [] : [block];
    }),
  );
  await client.settled();
  expect(JSON.stringify(readMind(client).toJSON())).not.toContain("TARGET");
  const result = await core.exportMind(mindId, { format: "docx", trackChanges: true });
  const xml = unzip(result.data).get("word/document.xml")?.toString("utf8") ?? "";
  expect(xml.indexOf("BEFORE")).toBeGreaterThan(-1);
  expect(xml.indexOf("TARGET")).toBeGreaterThan(xml.indexOf("BEFORE"));
  expect(xml.indexOf("AFTER")).toBeGreaterThan(xml.indexOf("TARGET"));
});

test("a deleted paragraph stays in the field while new words go after it", async () => {
  const core = startCore(await createTempDataFolder());
  const body =
    paragraph(begin + run("One")) +
    paragraph("Two") +
    paragraph(run("Three") + end) +
    paragraph("Last");
  const { mindId, client } = await importWordBytes(
    core,
    await createTempDataFolder(),
    wordFile({ body }),
    { origin: "own" },
  );
  editMind(client, (blocks) =>
    blocks.flatMap((block) =>
      JSON.stringify(block).includes("Two")
        ? [{ type: "paragraph", content: [{ type: "text", text: "Added" }] }]
        : [block],
    ),
  );
  await client.settled();
  const result = await core.exportMind(mindId, { format: "docx", trackChanges: true });
  const xml = unzip(result.data).get("word/document.xml")?.toString("utf8") ?? "";
  expect(wordText(xml, false)).toBe("OneTwoThreeLast");
  expect(wordText(xml, true)).toBe("OneThreeAddedLast");
});

function wordText(xml: string, accepted: boolean): string {
  const visit = (node: XmlElement): string => {
    if (node.name === (accepted ? "w:del" : "w:ins")) return "";
    if (node.name === "w:t" || node.name === "w:delText") return node.children.join("");
    return node.children.map((child) => (typeof child === "string" ? "" : visit(child))).join("");
  };
  return visit(parseXml(xml));
}

function fieldMarks(xml: string, accepted: boolean): string[] {
  const visit = (node: XmlElement): string[] => {
    if (node.name === (accepted ? "w:del" : "w:ins")) return [];
    if (node.name === "w:fldChar") return [node.attrs["w:fldCharType"] ?? ""];
    return node.children.flatMap((child) => (typeof child === "string" ? [] : visit(child)));
  };
  return visit(parseXml(xml));
}

test.each([
  ["first", ["One"]],
  ["middle", ["Two"]],
  ["last", ["Four"]],
  ["two beside each other", ["Two", "Three"]],
  ["after the end", ["After"]],
])("a field keeps its order when %s is deleted", async (_name, removed) => {
  const core = startCore(await createTempDataFolder());
  const body =
    paragraph(begin + run("One")) +
    paragraph("Two") +
    paragraph("Three") +
    paragraph(run("Four") + end) +
    paragraph("After") +
    paragraph("Last");
  const { mindId, client } = await importWordBytes(
    core,
    await createTempDataFolder(),
    wordFile({ body }),
    { origin: "own" },
  );
  editMind(client, (blocks) =>
    blocks.filter((block) => !removed.some((name) => JSON.stringify(block).includes(name))),
  );
  await client.settled();
  const result = await core.exportMind(mindId, { format: "docx", trackChanges: true });
  const xml = unzip(result.data).get("word/document.xml")?.toString("utf8") ?? "";
  expect(wordText(xml, false)).toBe("OneTwoThreeFourAfterLast");
  expect(wordText(xml, true)).toBe(
    ["One", "Two", "Three", "Four", "After", "Last"]
      .filter((name) => !removed.includes(name))
      .join(""),
  );
  expect(fieldMarks(xml, false)).toEqual(["begin", "separate", "end"]);
  expect(fieldMarks(xml, true)).toEqual(["begin", "separate", "end"]);
});
