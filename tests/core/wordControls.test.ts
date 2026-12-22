/**
 * Content controls around paragraphs of a Word file (#4978): one only for text is read as ordinary
 * Blocks and stays around them in the file written back, one Word fills or locks is kept as is, and
 * a Note imported before they opened still writes back as it did.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import type { Core } from "../../src/core";
import { MIND_WORD_FIELD } from "../../src/core/api";
import { recordWordImportProgress } from "../../src/shared/wordFiles";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { checkWellFormed, part, unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, readMind } from "../helpers/minds";
import { NUMBERING, paragraph, table, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const control = (content: string, properties = "") =>
  `<w:sdt><w:sdtPr><w:alias w:val="Section"/><w:id w:val="${content.length}"/>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const PLAIN = "<w:text/>";

async function imported(body: string) {
  const core = startCore(await createTempDataFolder());
  const bytes = wordFile({ body, numbering: NUMBERING });
  const { mindId, client } = await importWordBytes(core, await createTempDataFolder(), bytes, {
    origin: "own",
  });
  return { core, mindId, client, before: part(unzip(bytes), "word/document.xml") };
}

async function written(core: Core, mindId: string): Promise<string> {
  const { data } = await core.exportMind(mindId, { format: "docx" });
  const xml = part(unzip(data), "word/document.xml");
  checkWellFormed(xml);
  return xml;
}

const wordsOf = (node: JSONContent): string =>
  node.text ?? (node.content ?? []).map(wordsOf).join("");
const linesOf = (client: MindClient) =>
  (readMind(client).toJSON().content ?? []).flatMap((block: JSONContent) =>
    block.type === "wordBlock"
      ? `[${block.attrs?.text}]`
      : block.type === "orderedList" || block.type === "bulletList"
        ? (block.content ?? []).map(wordsOf)
        : wordsOf(block),
  );
const line = (text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content: [{ type: "text", text }],
});
/** The Blocks with `from`'s words put in place of `to`'s, wherever they are. */
const replaced =
  (from: string, to: string) =>
  (blocks: JSONContent[]): JSONContent[] =>
    blocks.map((block) => ({
      ...block,
      ...(block.text !== undefined && { text: block.text.replace(from, to) }),
      ...(block.content && { content: replaced(from, to)(block.content) }),
    }));

describe("content controls around paragraphs", () => {
  // protects=the paragraphs, lists and tables in a control only for text are the Note's own, and a control Word fills, locks or shows a placeholder in is kept as is (#4978); fails_when=a report's sections stay closed, or a value Word would write over can be edited
  test("only one for text opens", async () => {
    const closed = [
      '<w:dataBinding w:xpath="/a" w:storeItemID="{1}"/>',
      '<w:lock w:val="sdtContentLocked"/>',
      '<w:lock w:val="contentLocked"/>',
      "<w:showingPlcHdr/>",
      "<w:date/>",
      "<w:dropDownList/>",
      '<w:docPartObj><w:docPartGallery w:val="Cover Pages"/></w:docPartObj>',
      "<w:group/>",
    ];
    const { client } = await imported(
      [
        paragraph("Before."),
        control(
          paragraph("Tolls rose.") +
            paragraph("One", { numId: 1 }) +
            control(paragraph("A pier opened."), PLAIN) +
            table([["Spring", "120"]]),
          '<w:lock w:val="sdtLocked"/>',
        ),
        paragraph("Two", { numId: 1 }),
        ...closed.map((properties, at) => control(paragraph(`Closed ${at}.`), properties)),
      ].join(""),
    );
    expect(linesOf(client)).toEqual([
      "Before.",
      "Tolls rose.",
      "One",
      "A pier opened.",
      "Spring120",
      "Two",
      ...closed.map((_, at) => `[Closed ${at}.]`),
    ]);
  });

  const BODY =
    paragraph("Before.") +
    control(paragraph("Tolls rose.") + paragraph("A pier opened.")) +
    control(paragraph("Harbour report"), PLAIN) +
    paragraph("After.");

  // protects=a control stays around its paragraphs in the file written back: as it was when nothing changed, and with the words edited in it (#4978); fails_when=the round trip through Word loses the control, or an edit in it is written outside
  test("the control stays around what is edited in it", async () => {
    const { core, mindId, client, before } = await imported(BODY);
    expect(await written(core, mindId)).toBe(before);

    editMind(client, replaced("rose", "rose 3%"));
    editMind(client, replaced("Harbour report", "Harbour report 2026"));
    expect(await written(core, mindId)).toBe(
      before.replace("rose", "rose 3%").replace("Harbour report", "Harbour report 2026"),
    );
  });

  // protects=a paragraph added after one in a control goes into it with the rest, but after a control that takes one paragraph (#4978); fails_when=a plain text control gets a second paragraph, which Word doesn't allow
  test("a new paragraph goes where the control can hold it", async () => {
    const { core, mindId, client } = await imported(BODY);
    editMind(client, (blocks) =>
      blocks.flatMap((block) =>
        ["A pier opened.", "Harbour report"].includes(wordsOf(block))
          ? [block, line(`After ${wordsOf(block)}`)]
          : [block],
      ),
    );
    const [first = "", second = "", rest = ""] = (await written(core, mindId)).split("</w:sdt>");
    expect(first).toContain("After A pier opened.");
    expect(second).not.toContain("After Harbour report");
    expect(rest).toContain("After Harbour report");
  });

  // protects=a control goes from the file once every paragraph in it was deleted, as Word can't open an empty one, and stays while one is left (#4978); fails_when=an empty control is written, or a control goes with words still in it
  test("a control goes with its last paragraph", async () => {
    const { core, mindId, client, before } = await imported(
      `${BODY}${control(control(paragraph("Inner one.")) + control(paragraph("Inner two.")))}`,
    );
    const without = (...gone: string[]) =>
      editMind(client, (blocks) => blocks.filter((block) => !gone.includes(wordsOf(block))));
    without("Tolls rose.", "Inner one.");
    const one = await written(core, mindId);
    expect(one.match(/<w:sdt>/gu)).toHaveLength(4);
    expect(one).toContain("A pier opened.");
    without("A pier opened.", "Harbour report", "Inner two.");
    const none = await written(core, mindId);
    expect(none).not.toMatch(/<w:sdt/u);
    expect(none.replace(/^.*<w:body>/su, "")).toContain(paragraph("Before.") + paragraph("After."));
    expect(before).toContain("Inner two.");
  });

  // protects=a paragraph written where a control was, its own taken out, is in the file (#4978); fails_when=what stands right before or after a control goes from the file with it
  test("what is written next to a control that goes stays", async () => {
    const { core, mindId, client } = await imported(BODY);
    editMind(client, (blocks) =>
      blocks.flatMap((block) =>
        wordsOf(block) === "Tolls rose."
          ? [line("Tolls fell.")]
          : ["A pier opened.", "Harbour report"].includes(wordsOf(block))
            ? []
            : wordsOf(block) === "After."
              ? [line("Ferries run daily."), block]
              : [block],
      ),
    );
    const xml = await written(core, mindId);
    expect(xml).not.toMatch(/<w:sdt/u);
    expect(xml).toMatch(/Before\..*Tolls fell\..*Ferries run daily\..*After\./su);
  });

  // protects=an import begun while a control was one closed Block, and cut short, goes on by its own count, every paragraph written once, also where the control open gives as many Blocks (#4978); fails_when=after an update the rest is counted with the control open, and words of the file are skipped or written twice
  test("an import cut short before controls opened ends as it began", async () => {
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const lines = Array.from({ length: 3 }, (_, at) => `Clause ${at + 1}.`);
    const bytes = wordFile({
      numbering: NUMBERING,
      body:
        lines.map((text) => paragraph(text)).join("") +
        paragraph("One.", { numId: 1 }) +
        control(paragraph("Two.", { numId: 1 }) + paragraph("A pier opened.")) +
        paragraph("End."),
    });
    const { mindId, client } = await importWordBytes(first, await createTempDataFolder(), bytes, {
      origin: "own",
    });
    editMind(client, (blocks) =>
      blocks.slice(0, 4).map((block, at) => ({
        ...block,
        ...(at === 3 && { content: block.content?.slice(0, 1) }),
      })),
    );
    recordWordImportProgress(client.doc, 4, 6);
    client.doc.getMap(MIND_WORD_FIELD).delete("controls");
    await client.settled();
    first.close();
    queryDatabase(dataDir, "UPDATE word_packages SET completed_at = NULL WHERE mind_id = ?", [
      mindId,
    ]);

    const again = await connectToMind(startCore(dataDir), mindId);
    await vi.waitFor(() =>
      expect(linesOf(again).flat()).toEqual([...lines, "One.", "[Two.\nA pier opened.]", "End."]),
    );
  });

  // protects=what the User deleted in a control with their edits tracked stays there as their deletion (#4978); fails_when=the control goes with the words the reader is to see deleted
  test("a tracked deletion stays in the control", async () => {
    const { core, mindId, client } = await imported(BODY);
    editMind(client, (blocks) =>
      blocks.filter((block) => !["Tolls rose.", "A pier opened."].includes(wordsOf(block))),
    );
    const { data } = await core.exportMind(mindId, { format: "docx", trackChanges: true });
    const [first = ""] = part(unzip(data), "word/document.xml").split("</w:sdt>");
    expect(first).toMatch(/<w:sdtContent>.*<w:del .*Tolls rose\..*A pier opened\./su);
  });

  // protects=a Note imported while a control was one closed Block still writes its file back whole, and without the control once that Block is deleted (#4978); fails_when=exporting an older Note drops the section or writes it twice
  test("a Note that holds a control closed writes it back as it was", async () => {
    const { core, mindId, client, before } = await imported(BODY);
    editMind(client, (blocks) =>
      blocks.flatMap((block) =>
        wordsOf(block) === "Tolls rose."
          ? [
              {
                type: "wordBlock",
                attrs: {
                  id: randomUUID(),
                  kind: "control",
                  label: "",
                  text: "Tolls rose.\nA pier opened.",
                  source: "w:sdt#0",
                },
              },
            ]
          : wordsOf(block) === "A pier opened."
            ? []
            : [block],
      ),
    );
    expect(linesOf(client)).toContain("[Tolls rose.\nA pier opened.]");
    expect(await written(core, mindId)).toBe(before);
    editMind(client, (blocks) => blocks.filter((block) => block.type !== "wordBlock"));
    expect(await written(core, mindId)).toBe(
      before.replace(control(paragraph("Tolls rose.") + paragraph("A pier opened.")), ""),
    );
  });
});
