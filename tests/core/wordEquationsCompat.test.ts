/**
 * Compatibility, display-equation patching, connected-AI rewrite, and import-guard tests for
 * Word equations (#1037).
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import {
  CITATION_NODE,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  WORD_ATOM_NODE,
} from "../../src/core";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import { placeHash, readWordDocument } from "../../src/core/documents/formats/docxImport";
import { openWordPackage, reviewOf } from "../../src/core/documents/formats/docxPackage";
import { child } from "../../src/core/documents/formats/xml";
import { recordProposalRequest, resolveProposals, targetText } from "../../src/shared/proposals";
import { setWordSource, wordFingerprint, wordSourceOf } from "../../src/shared/wordFiles";
import { createTempDataFolder, startCore } from "../helpers/core";
import { part, unzip } from "../helpers/docx";
import { wholeParagraph } from "../helpers/editing";
import { connectToMind } from "../helpers/mindClient";
import { editMind, readMind, writeMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { NUMBERING, paragraph, run, STYLES, table, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const r = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const sup = (base: string, exp: string) =>
  `<m:sSup><m:e>${base}</m:e><m:sup>${exp}</m:sup></m:sSup>`;
const frac = (num: string, den: string) => `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;

const INLINE_EQ = `<m:oMath>${r("E=")}${r("m")}${sup(r("c"), r("2"))}</m:oMath>`;
const DISPLAY_EQ_1 = `<m:oMathPara><m:oMath>${r("a=")}${frac(r("1"), r("2"))}</m:oMath></m:oMathPara>`;
const DISPLAY_EQ_2 = `<m:oMathPara><m:oMath>${r("b=")}${sup(r("x"), r("2"))}</m:oMath></m:oMathPara>`;

const countEquations = (xml: string) => (xml.match(/<m:oMath(?:\s|>)/g) ?? []).length;

/**
 * Rewrites a freshly imported Note's Yjs document to the exact shape produced by versions before
 * editable Word equations: inline and display equations stored as `wordAtom` nodes inside
 * `paragraph` blocks (including table cells), with matching `wordSource` fingerprints.
 */
async function downgradeStoredNoteToOldAtoms(
  bytes: Buffer,
  doc: Y.Doc,
  blocks: Y.XmlFragment,
  edit: (fn: (blocks: JSONContent[]) => JSONContent[]) => void,
  settled: () => Promise<void>,
): Promise<void> {
  const pkg = await openWordPackage(new Uint8Array(bytes));
  const base = await readWordDocument(pkg, await reviewOf(pkg));
  const file = { text: base.text, places: base.places };

  const makeAtom = (source: string, display: boolean): JSONContent => ({
    type: WORD_ATOM_NODE,
    attrs: {
      kind: "equation",
      source,
      hash: placeHash(file, source),
      label: "eq",
      text: "",
      ...(display && { info: { display: true } }),
    },
  });

  const blockSources = new Map<string, string>();
  const recordOriginalSources = (yParent: Y.XmlFragment | Y.XmlElement) => {
    for (const item of yParent.toArray()) {
      if (!(item instanceof Y.XmlElement)) continue;
      const id = item.getAttribute("id");
      if (typeof id === "string") {
        const src = wordSourceOf(doc, id);
        if (src) blockSources.set(id, src.n);
      }
      recordOriginalSources(item);
    }
  };
  recordOriginalSources(blocks);

  const convertNode = (node: JSONContent): JSONContent => {
    if (node.type === "blockMath" && typeof node.attrs?.id === "string") {
      const pPlace = blockSources.get(node.attrs.id);
      const pEl = pPlace ? base.places.get(pPlace) : undefined;
      const oMathPara = pEl ? child(pEl, "m:oMathPara") : undefined;
      const eqSource = oMathPara ? base.places.placeOf(oMathPara) : null;
      if (eqSource) {
        return {
          type: "paragraph",
          attrs: { id: node.attrs.id },
          content: [makeAtom(eqSource, true)],
        };
      }
    }
    if (node.type === "paragraph" && typeof node.attrs?.id === "string") {
      const pPlace = blockSources.get(node.attrs.id);
      const pEl = pPlace ? base.places.get(pPlace) : undefined;
      const oMaths = pEl
        ? pEl.children.filter(
            (c): c is Exclude<typeof c, string> =>
              typeof c !== "string" && (c.name === "m:oMath" || c.name === "m:oMathPara"),
          )
        : [];
      let idx = 0;
      return {
        ...node,
        content: (node.content ?? []).map((childNode) => {
          if (childNode.type !== "inlineMath") return childNode;
          const el = oMaths[idx++];
          const eqSource = el ? base.places.placeOf(el) : null;
          return eqSource ? makeAtom(eqSource, el?.name === "m:oMathPara") : childNode;
        }),
      };
    }
    return node.content ? { ...node, content: node.content.map(convertNode) } : node;
  };

  edit((oldBlocks) => oldBlocks.map(convertNode));
  await settled();

  doc.transact(() => {
    const syncFingerprints = (yParent: Y.XmlFragment | Y.XmlElement) => {
      for (const item of yParent.toArray()) {
        if (!(item instanceof Y.XmlElement)) continue;
        const id = item.getAttribute("id");
        if (typeof id === "string") {
          const place = blockSources.get(id);
          if (place) setWordSource(doc, id, { n: place, f: wordFingerprint(item) });
        }
        syncFingerprints(item);
      }
    };
    syncFingerprints(blocks);
  });
  await settled();
}

describe("Word equations compatibility, display patching, AI rewrites, and guards (#1037)", () => {
  // protects=Notes imported before this change (equations stored as wordAtoms) export without duplicating or stranding display or inline equations in body or table cells, with or without Track changes; fails_when=equation counts double or deleted display equations remain.
  test("Notes imported by an earlier version match stored equation atoms cleanly in body and table cells", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    // 4 equations total: 1 inline, 1 body display, 1 table-cell display, 1 extra body display.
    const bytes = wordFile({
      body: [
        paragraph(`${run("Energy ")}${INLINE_EQ}${run(" holds.")}`),
        `<w:p>${DISPLAY_EQ_1}</w:p>`,
        table([[`<w:p>${DISPLAY_EQ_2}</w:p>`]]),
        `<w:p>${DISPLAY_EQ_1}</w:p>`,
      ].join(""),
    });

    // Case 1a: Type beside body display equation -> count stays 4 (not 5).
    {
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "Old1a.docx",
        origin: "own",
      });
      await downgradeStoredNoteToOldAtoms(
        bytes,
        client.doc,
        client.blocks,
        (fn) => editMind(client, fn),
        () => client.settled(),
      );
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        next[1]?.content?.unshift({ type: "text", text: "Note: " });
        return next;
      });
      await client.settled();
      const exported = await core.exportMind(mindId, { format: "docx" });
      const xml = part(unzip(exported.data), "word/document.xml");
      expect(countEquations(xml)).toBe(4);
      expect(xml).toContain("Note: ");
    }

    // Case 1b: Type beside table-cell display equation -> count stays 4 (not 5).
    {
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "Old1b.docx",
        origin: "own",
      });
      await downgradeStoredNoteToOldAtoms(
        bytes,
        client.doc,
        client.blocks,
        (fn) => editMind(client, fn),
        () => client.settled(),
      );
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const cellPara = next[2]?.content?.[0]?.content?.[0]?.content?.[0];
        cellPara?.content?.push({ type: "text", text: " in cell" });
        return next;
      });
      await client.settled();
      const exported = await core.exportMind(mindId, { format: "docx" });
      const xml = part(unzip(exported.data), "word/document.xml");
      expect(countEquations(xml)).toBe(4);
      expect(xml).toContain("in cell");
    }

    // Case 2: Replace display equation with text, or empty its paragraph -> count drops to 3 (not 4).
    for (const replacement of [[{ type: "text", text: "replaced text" }], []] as JSONContent[][]) {
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "Old2.docx",
        origin: "own",
      });
      await downgradeStoredNoteToOldAtoms(
        bytes,
        client.doc,
        client.blocks,
        (fn) => editMind(client, fn),
        () => client.settled(),
      );
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        if (next[1]) next[1].content = replacement;
        return next;
      });
      await client.settled();
      const exported = await core.exportMind(mindId, { format: "docx" });
      const xml = part(unzip(exported.data), "word/document.xml");
      expect(countEquations(xml)).toBe(3);
    }

    // Case 3: Track changes on, edit words beside an inline equation -> count stays 4 (not 6).
    {
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "Old3.docx",
        origin: "own",
      });
      await downgradeStoredNoteToOldAtoms(
        bytes,
        client.doc,
        client.blocks,
        (fn) => editMind(client, fn),
        () => client.settled(),
      );
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        if (next[0]?.content?.[2]?.text) next[0].content[2].text = " always holds.";
        return next;
      });
      await client.settled();
      const exported = await core.exportMind(mindId, { format: "docx", trackChanges: true });
      const xml = part(unzip(exported.data), "word/document.xml");
      expect(countEquations(xml)).toBe(4);
      expect(xml).toContain("<w:ins");
    }

    // Footnote imported by an earlier version (stored footnote with equation atom) stays editable on export.
    {
      const fnBytes = wordFile({
        body: paragraph(`${run("See note")}<w:r><w:footnoteReference w:id="1"/></w:r>`),
        footnotes:
          `<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>` +
          `${run(" Formula ")}${INLINE_EQ}${run(" old.")}</w:p></w:footnote>`,
      });
      const { mindId, client } = await importWordBytes(core, dataDir, fnBytes, {
        name: "OldFootnote.docx",
        origin: "own",
      });
      await downgradeStoredNoteToOldAtoms(
        fnBytes,
        client.doc,
        client.blocks,
        (fn) => editMind(client, fn),
        () => client.settled(),
      );
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const fn = next[0]?.content?.find((n) => n.type === "footnote");
        const tail = fn?.content?.at(-1);
        if (tail?.type === "text") tail.text = " updated.";
        return next;
      });
      await client.settled();
      const exported = await core.exportMind(mindId, { format: "docx" });
      const fnXml = part(unzip(exported.data), "word/footnotes.xml");
      expect(fnXml).toContain("updated.");
      expect(fnXml).toContain(INLINE_EQ);
    }
  });

  // protects=editing a display equation preserves its entire w:pPr (style, keepNext, pageBreakBefore, spacing, ind, jc, another author's pPrChange) and m:oMathParaPr, and under Track changes puts the old equation in w:del and the new one in w:ins; fails_when=any paragraph/math property is lost or Track changes omits w:del/w:ins.
  test("editing a display equation preserves w:pPr and m:oMathParaPr and tracks changes with w:del and w:ins", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const richPPr =
      '<w:pPr><w:pStyle w:val="CustomEq"/><w:keepNext/><w:pageBreakBefore/>' +
      '<w:spacing w:before="240" w:after="120"/><w:ind w:left="720"/><w:jc w:val="right"/>' +
      '<w:pPrChange w:id="9" w:author="Alex" w:date="2026-12-01T00:00:00Z"><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange></w:pPr>';
    const richMathParaPr = '<m:oMathParaPr><m:jc m:val="left"/></m:oMathParaPr>';
    const origMathPara = `<m:oMathPara>${richMathParaPr}<m:oMath>${r("a=")}${frac(r("1"), r("2"))}</m:oMath></m:oMathPara>`;

    const bytes = wordFile({
      styles: `${STYLES}<w:style w:type="paragraph" w:styleId="CustomEq"><w:name w:val="CustomEq"/><w:basedOn w:val="Normal"/></w:style>`,
      body: `<w:p w14:paraId="12345678">${richPPr}${origMathPara}</w:p>`,
    });

    const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
      name: "Styled Display.docx",
      origin: "own",
    });

    editMind(client, (blocks) => {
      const next = structuredClone(blocks);
      if (next[0]?.type === "blockMath" && next[0].attrs) next[0].attrs.latex = "z = x + y";
      return next;
    });
    await client.settled();

    // Without Track changes
    const plain = await core.exportMind(mindId, { format: "docx" });
    const plainXml = part(unzip(plain.data), "word/document.xml");
    expect(plainXml).toContain(richPPr);
    expect(plainXml).toContain(richMathParaPr);
    expect(plainXml).toContain('w14:paraId="12345678"');
    expect(plainXml).not.toContain('w:val="Math"');

    // With Track changes on
    const tracked = await core.exportMind(mindId, { format: "docx", trackChanges: true });
    const trackedXml = part(unzip(tracked.data), "word/document.xml");
    expect(trackedXml).toContain(richPPr);
    expect(trackedXml).toContain(richMathParaPr);
    expect(trackedXml).toMatch(
      new RegExp(`<w:del[^>]*>${origMathPara.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</w:del>`),
    );
    expect(trackedXml).toMatch(
      /<w:ins[^>]*><m:oMathPara><m:oMathParaPr><m:jc m:val="left"\/><\/m:oMathParaPr><m:oMath>/,
    );
  });

  // protects=a connected AI rewriting a paragraph that holds an equation parses "$E=mc^{2}$" into an inlineMath node rather than leaving raw dollar text, while keeping money amounts as plain text; fails_when="$E=mc^{2}$" lands as plain text or "$10 ... $20" turns into math.
  test("connected AI rewriting a paragraph with an equation keeps inline maths as inlineMath, not plain text", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const bytes = wordFile({
      body: paragraph(
        `${run("By Einstein's relation ")}${INLINE_EQ}${run(", mass equals energy.")}`,
      ),
    });
    const { client } = await importWordBytes(core, dataDir, bytes, {
      name: "AI Rewrite.docx",
      origin: "own",
    });

    const named = namedNote(client.blocks, {
      citation: () => null,
      waiting: "waiting",
      busy: "busy",
    });
    const target = named.paragraphs[0];
    expect(target?.text).toContain("$E=m{c}^{2}$");

    let nextId = 1;
    const outcome = proposeNamed(
      client.blocks,
      named,
      [
        {
          kind: "rewrite",
          at: 0,
          text: "Einstein showed $E=mc^{2}$ and $a^2+b^2=c^2$ (cost $10 to $20).",
        },
      ],
      {
        request: "req-eq-1",
        made: {
          source: "outside-agent",
          agent: "TestAgent",
          pairingId: "pair-1",
          createdAt: "2026-12-21T00:00:00.000Z",
        },
        cited: () => null,
        notFound: "[not found]",
        newId: () => `p-${nextId++}`,
      },
    );
    expect(outcome.waiting).toBeGreaterThan(0);
    client.doc.transact(() => resolveProposals(client.blocks, () => true, "accept"));
    await client.settled();

    const p0 = readMind(client).toJSON().content?.[0];
    const maths = (p0?.content ?? [])
      .filter((n: JSONContent) => n.type === "inlineMath")
      .map((n: JSONContent) => n.attrs?.latex);
    const plain = (p0?.content ?? [])
      .filter((n: JSONContent) => n.type === "text")
      .map((n: JSONContent) => n.text ?? "")
      .join("");
    expect(maths).toContain("E=mc^{2}");
    expect(maths).toContain("a^2+b^2=c^2");
    expect(plain).not.toContain("$E=mc^{2}$");
    expect(plain).toContain("$10 to $20");
  });

  // protects=all display-equation import and export guards work: section break, tracked paragraph mark, beside text, open comment/bookmark, heading/list, authorship of unedited pieces, moved display equation, and waiting proposal on a display equation; fails_when=any guard silently drops a feature or breaks export.
  test("respects display-equation guards (section break, tracked mark, beside text, comment, bookmark, heading, list, authorship, move, pending change)", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const bytes = wordFile({
      styles: STYLES,
      numbering: NUMBERING,
      comments:
        '<w:comment w:id="1" w:author="Alex" w:date="2026-12-01T00:00:00Z"><w:p><w:r><w:t>Check</w:t></w:r></w:p></w:comment>',
      body: [
        // 0: section break in display-equation paragraph -> stays paragraph (not blockMath)
        `<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr>${DISPLAY_EQ_1}</w:p>`,
        // 1: tracked paragraph mark -> stays paragraph
        `<w:p><w:pPr><w:rPr><w:ins w:id="2" w:author="Alex" w:date="2026-12-01T00:00:00Z"/></w:rPr></w:pPr>${DISPLAY_EQ_1}</w:p>`,
        // 2: display equation beside text ("alone in its paragraph") -> inlineMath in paragraph
        paragraph(`${run("See ")}${DISPLAY_EQ_1}`),
        // 3: open comment around display equation -> stays paragraph
        `<w:p><w:commentRangeStart w:id="1"/>${DISPLAY_EQ_1}<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>`,
        // 4: bookmark in display equation paragraph -> stays paragraph
        `<w:p><w:bookmarkStart w:id="5" w:name="bm1"/>${DISPLAY_EQ_1}<w:bookmarkEnd w:id="5"/></w:p>`,
        // 5: heading holding display equation -> stays heading
        `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${DISPLAY_EQ_1}</w:p>`,
        // 6: list item holding display equation -> stays list
        `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${DISPLAY_EQ_1}</w:p>`,
        // 7 & 8: two clean standalone display equations (for move, authorship, and pending change)
        `<w:p>${DISPLAY_EQ_1}</w:p>`,
        `<w:p>${DISPLAY_EQ_2}</w:p>`,
      ].join(""),
    });

    const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
      name: "Guards.docx",
      origin: "own",
    });
    const initial = readMind(client).toJSON().content ?? [];

    // Guards 0–6 must NOT become blockMath; 7 and 8 MUST become blockMath.
    expect(initial[0]?.type).toBe("paragraph");
    expect(initial[1]?.type).toBe("paragraph");
    expect(initial[2]?.type).toBe("paragraph");
    expect(initial[3]?.type).toBe("paragraph");
    expect(initial[4]?.type).toBe("paragraph");
    expect(initial[5]?.type).toBe("heading");
    expect(initial[6]?.type).toBe("bulletList");
    expect(initial[7]?.type).toBe("blockMath");
    expect(initial[8]?.type).toBe("blockMath");

    // Edit display equation beside text (guard 2) -> exports valid Word maths.
    // Move blockMath[8] above blockMath[7], and attach a waiting delete proposal to blockMath[7].
    editMind(client, (blocks) => {
      const next = structuredClone(blocks);
      const eq2 = next[2]?.content?.find((n) => n.type === "inlineMath");
      if (eq2?.attrs) eq2.attrs.latex = "y = 2x";
      const b7 = next[7] as JSONContent;
      const b8 = next[8] as JSONContent;
      // Swap b7 and b8 (moves b8 before b7) and append an AI-authored paragraph to check authorship boundaries.
      next[7] = b8;
      next[8] = b7;
      next.push({
        type: "paragraph",
        attrs: { id: "ai-after-eq" },
        content: [
          { type: "text", text: "AI summary paragraph.", marks: [{ type: GENERATED_MARK }] },
        ],
      });
      return next;
    });
    await client.settled();

    // Mark moved-down b7 (now at index 8) with a waiting proposal delete.
    client.doc.transact(() => {
      recordProposalRequest(client.doc, "req-wait", {
        source: "outside-agent",
        agent: "TestAgent",
        pairingId: "pair-1",
        createdAt: "2026-12-21T00:00:00.000Z",
      });
      const yB7 = client.blocks.get(8);
      if (yB7 instanceof Y.XmlElement) {
        (yB7 as unknown as Y.XmlElement<Record<string, object>>).setAttribute(PROPOSAL_ATTRIBUTE, {
          id: "prop-1",
          request: "req-wait",
          kind: "delete",
          target: targetText(yB7),
        });
      }
    });
    await client.settled();

    const exported = await core.exportMind(mindId, {
      format: "docx",
      trackChanges: true,
      markAiText: true,
    });
    const parts = unzip(exported.data);
    const xml = part(parts, "word/document.xml");
    // Section break, bookmark, comment range, heading, and list all survive.
    expect(xml).toContain("<w:sectPr>");
    expect(xml).toContain('w:name="bm1"');
    expect(xml).toContain('<w:commentRangeStart w:id="1"/>');
    expect(xml).toContain('w:val="Heading1"');
    expect(xml).toContain('w:numId w:val="1"');
    // Waiting delete proposal on display equation exports as the agent's tracked deletion.
    expect(xml).toMatch(/<w:del[^>]*w:author="TestAgent"[^>]*>[\s\S]*?<m:oMathPara>/);
    // Moved display equation is tracked as moved (deleted at old place, inserted at new place).
    expect(xml).toMatch(/<w:ins[^>]*><m:oMathPara><m:oMath><m:r><m:t>b=<\/m:t>/);
    // AI authorship comment covers only the AI paragraph, not the unedited display equations before it.
    const commentsXml = part(parts, "word/comments.xml");
    const aiCommentId = /<w:comment[^>]*w:id="(\d+)"[^>]*w:author="IncarnaMind"/.exec(
      commentsXml,
    )?.[1];
    expect(aiCommentId).toBeDefined();
    expect(xml).toMatch(
      new RegExp(
        `<w:commentRangeStart w:id="${aiCommentId}"\\/>[\\s\\S]*?AI summary paragraph\\.[\\s\\S]*?<w:commentRangeEnd w:id="${aiCommentId}"\\/>`,
      ),
    );
    expect(xml).not.toMatch(
      new RegExp(
        `<w:commentRangeStart w:id="${aiCommentId}"\\/>[\\s\\S]*?<m:oMathPara>[\\s\\S]*?<w:commentRangeEnd w:id="${aiCommentId}"\\/>`,
      ),
    );
  });

  // protects=a numbered list item holding an equation and a display equation paragraph between two items of one numbered list both keep their list numbers and their equations across import -> edit -> export -> import (#1037, #4895); fails_when=list numbering resets or equations are lost.
  test("list item with an equation and equation paragraph between numbered list items keep numbers and equations", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    // 1. A numbered list item that holds an equation.
    {
      const bytes = wordFile({
        styles: STYLES,
        numbering: NUMBERING,
        body: [
          paragraph(`${run("Use ")}${INLINE_EQ}${run(" here.")}`, { numId: 2, ilvl: 0 }),
          paragraph("Second item.", { numId: 2, ilvl: 0 }),
        ].join(""),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "ListItemEq.docx",
        origin: "own",
      });
      const before = readMind(client).toJSON().content ?? [];
      expect(before[0]?.type).toBe("orderedList");
      expect(before[0]?.attrs?.start).toBe(1);

      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const item0Para = next[0]?.content?.[0]?.content?.[0];
        const tail = item0Para?.content?.at(-1);
        if (tail?.type === "text") tail.text = " everywhere.";
        return next;
      });
      await client.settled();

      const exported = await core.exportMind(mindId, { format: "docx" });
      const reimported = await importWordBytes(core, dataDir, Buffer.from(exported.data), {
        name: "ListItemEqOut.docx",
        origin: "own",
      });
      const after = readMind(reimported.client).toJSON().content ?? [];
      expect(after[0]?.type).toBe("orderedList");
      expect(after[0]?.attrs?.start).toBe(1);
      expect(after[0]?.content).toHaveLength(2);
      const item0Content = after[0]?.content?.[0]?.content?.[0]?.content ?? [];
      expect(item0Content.find((n: JSONContent) => n.type === "inlineMath")?.attrs?.latex).toBe(
        "E=m{c}^{2}",
      );
      expect(
        item0Content
          .filter((n: JSONContent) => n.type === "text")
          .map((n: JSONContent) => n.text ?? "")
          .join(""),
      ).toBe("Use  everywhere.");
    }

    // 2. An equation paragraph between two items of one numbered list.
    {
      const bytes = wordFile({
        styles: STYLES,
        numbering: NUMBERING,
        body: [
          paragraph("First step.", { numId: 2, ilvl: 0 }),
          `<w:p>${DISPLAY_EQ_1}</w:p>`,
          paragraph("Second step.", { numId: 2, ilvl: 0 }),
        ].join(""),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "BetweenListEq.docx",
        origin: "own",
      });
      const before = readMind(client).toJSON().content ?? [];
      expect(before.map((b: JSONContent) => b.type)).toEqual([
        "orderedList",
        "blockMath",
        "orderedList",
      ]);
      expect(before[0]?.attrs?.start).toBe(1);
      expect(before[2]?.attrs?.start).toBe(2);

      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const firstText = next[0]?.content?.[0]?.content?.[0]?.content?.[0];
        if (firstText?.type === "text") firstText.text = "First revised step.";
        return next;
      });
      await client.settled();

      const exported = await core.exportMind(mindId, { format: "docx" });
      const reimported = await importWordBytes(core, dataDir, Buffer.from(exported.data), {
        name: "BetweenListEqOut.docx",
        origin: "own",
      });
      const after = readMind(reimported.client).toJSON().content ?? [];
      expect(after.map((b: JSONContent) => b.type)).toEqual([
        "orderedList",
        "blockMath",
        "orderedList",
      ]);
      expect(after[0]?.attrs?.start).toBe(1);
      expect(after[0]?.content?.[0]?.content?.[0]?.content?.[0]?.text).toBe("First revised step.");
      expect(after[1]?.attrs?.latex).toBe("a=\\frac{1}{2}");
      expect(after[2]?.attrs?.start).toBe(2);
      expect(after[2]?.content?.[0]?.content?.[0]?.content?.[0]?.text).toBe("Second step.");
    }
  });

  // protects=money amounts in rewritten paragraphs (and in markdownToBlocks) never become inlineMath, both in paragraphs without formulas and alongside a real formula; fails_when=any currency phrase becomes an inlineMath node or drops the real formula.
  test("amounts of money stay plain text in rewritten paragraphs, with or without a formula", async () => {
    const moneyCases = [
      "costs $5 and $10",
      "US$5m to US$7m",
      "between $5 and x$",
      "a $5/month plan and a $9/month plan",
    ];
    const collectInline = (nodes: readonly JSONContent[]): string[] =>
      nodes.flatMap((node) => [
        ...(node.type === "inlineMath" && typeof node.attrs?.latex === "string"
          ? [node.attrs.latex]
          : []),
        ...collectInline(node.content ?? []),
      ]);

    // Check markdownToBlocks directly (shared closingDollar rule).
    for (const phrase of moneyCases) {
      expect(collectInline(markdownToBlocks(`Plan ${phrase}.`)), phrase).toEqual([]);
      expect(
        collectInline(markdownToBlocks(`Plan ${phrase} where $E=mc^2$ holds.`)),
        `${phrase} + formula`,
      ).toEqual(["E=mc^2"]);
    }

    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const bytes = wordFile({
      body: [
        paragraph("Plain paragraph without maths."),
        paragraph(`${run("With formula ")}${INLINE_EQ}${run(" here.")}`),
      ].join(""),
    });

    for (const phrase of moneyCases) {
      const { client } = await importWordBytes(core, dataDir, bytes, {
        name: "MoneyRewrite.docx",
        origin: "own",
      });
      const named = namedNote(client.blocks, {
        citation: () => null,
        waiting: "waiting",
        busy: "busy",
      });
      let nextId = 1;
      const outcome = proposeNamed(
        client.blocks,
        named,
        [
          { kind: "rewrite", at: 0, text: `It ${phrase} today.` },
          { kind: "rewrite", at: 1, text: `It ${phrase} while $E=mc^{2}$ holds.` },
        ],
        {
          request: `req-money-${phrase.length}`,
          made: {
            source: "outside-agent",
            agent: "TestAgent",
            pairingId: "pair-1",
            createdAt: "2026-12-21T00:00:00.000Z",
          },
          cited: () => null,
          notFound: "[not found]",
          newId: () => `m-${nextId++}`,
        },
      );
      expect(outcome.waiting, phrase).toBeGreaterThan(0);
      client.doc.transact(() => resolveProposals(client.blocks, () => true, "accept"));
      await client.settled();

      const blocks = readMind(client).toJSON().content ?? [];
      expect(collectInline([blocks[0] as JSONContent]), `${phrase} (no formula)`).toEqual([]);
      expect(collectInline([blocks[1] as JSONContent]), `${phrase} (with formula)`).toEqual([
        "E=mc^{2}",
      ]);
      const text0 = (blocks[0]?.content ?? [])
        .filter((n: JSONContent) => n.type === "text")
        .map((n: JSONContent) => n.text ?? "")
        .join("");
      expect(text0, phrase).toContain(phrase);
    }
  });

  // protects=rewriting a paragraph that holds plain "$" text never turns that text into a formula, and never swallows a Citation or footnote between two "$" signs, in both Edit with AI and propose_changes (blocker 1; main keeps all plain "$" text, Citations and footnotes); fails_when=any "$" text becomes inlineMath or any Citation/footnote is dropped.
  test("rewrites with plain '$' text and Citations or footnotes between '$' signs stay plain text in Edit with AI and propose_changes", async () => {
    const collectInline = (nodes: readonly JSONContent[]): string[] =>
      nodes.flatMap((node) => [
        ...(node.type === "inlineMath" && typeof node.attrs?.latex === "string"
          ? [node.attrs.latex]
          : []),
        ...collectInline(node.content ?? []),
      ]);
    const plainTextOf = (node: JSONContent | undefined): string =>
      (node?.content ?? [])
        .filter((n: JSONContent) => n.type === "text")
        .map((n: JSONContent) => n.text ?? "")
        .join("");
    const countNodeType = (nodes: readonly JSONContent[], type: string): number =>
      nodes.reduce(
        (sum, n) => sum + (n.type === type ? 1 : 0) + countNodeType(n.content ?? [], type),
        0,
      );

    // Every example from the review (main changes only the edited word and produces zero formulas).
    const plainCases: readonly [before: string, after: string][] = [
      ["It costs 5$/h and 10$/h in very busy ports.", "It costs 5$/h and 10$/h in busy ports."],
      ["I paid 5$, she paid 10$, very ok", "I paid 5$, she paid 10$, ok"],
      ["Set $HOME/$USER very first", "Set $HOME/$USER first"],
      ["=SUM($A$1:$B$2) is very slow", "=SUM($A$1:$B$2) is slow"],
      ["花了5$和10$左右，非常贵", "花了5$和10$左右，很贵"],
    ];

    let nextReply = "";
    const models = scriptedModels(
      scriptedModel(() => ({ text: `${nextReply}\n<why>Trimmed filler</why>` })),
    );
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { createChatModel: models.createChatModel });
    onTestFinished(() => core.close());
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });

    // 1. Plain "$" text in BOTH propose_changes (proposeNamed) and Edit with AI (core.editWithAi).
    for (const [before, after] of plainCases) {
      // Path A: propose_changes (proposeNamed).
      {
        const mind = await core.createMind({ title: "Propose dollar" });
        const client = await connectToMind(core, mind.id);
        const id = randomUUID();
        writeMind(client, [
          { type: "paragraph", attrs: { id }, content: [{ type: "text", text: before }] },
        ]);
        await client.settled();

        const named = namedNote(client.blocks, {
          citation: () => null,
          waiting: "waiting",
          busy: "busy",
        });
        const outcome = proposeNamed(
          client.blocks,
          named,
          [{ kind: "rewrite", at: 0, text: after }],
          {
            request: `req-prop-${id}`,
            made: {
              source: "outside-agent",
              agent: "TestAgent",
              pairingId: "pair-1",
              createdAt: "2026-12-21T00:00:00.000Z",
            },
            cited: () => null,
            notFound: "[not found]",
            newId: () => randomUUID(),
          },
        );
        expect(outcome.waiting, `propose_changes: ${before}`).toBeGreaterThan(0);
        client.doc.transact(() => resolveProposals(client.blocks, () => true, "accept"));
        await client.settled();
        const blocks = readMind(client).toJSON().content ?? [];
        expect(collectInline(blocks), `propose_changes formulas: ${before}`).toEqual([]);
        expect(plainTextOf(blocks[0]), `propose_changes text: ${before}`).toBe(after);
      }

      // Path B: Edit with AI (core.editWithAi).
      {
        const mind = await core.createMind({ title: "Edit dollar" });
        const client = await connectToMind(core, mind.id);
        const id = randomUUID();
        writeMind(client, [
          { type: "paragraph", attrs: { id }, content: [{ type: "text", text: before }] },
        ]);
        await client.settled();

        nextReply = after;
        const edited = await core.editWithAi({
          requestId: randomUUID(),
          mindId: mind.id,
          from: { blockId: id, offset: 0 },
          to: { blockId: id, offset: before.length },
          text: before,
          action: "shorten",
        });
        expect(edited.kind, `editWithAi: ${before}`).toBe("proposed");
        client.doc.transact(() => resolveProposals(client.blocks, () => true, "accept"));
        await client.settled();
        const blocks = readMind(client).toJSON().content ?? [];
        expect(collectInline(blocks), `editWithAi formulas: ${before}`).toEqual([]);
        expect(plainTextOf(blocks[0]), `editWithAi text: ${before}`).toBe(after);
      }
    }

    // 2. Citation and footnote between two "$" signs, in BOTH paths (main keeps both, zero formulas).
    // Also check when a paragraph has NO prior "$" and the rewrite puts "$...[1]...$" or "$...[^1]...$":
    // a formula must never span a Citation or footnote marker.
    const citationAttrs = {
      id: "cite-1",
      documentId: "doc-1",
      documentName: "Port Report.pdf",
      passageId: "p-1",
      quote: "5$/h",
      page: 1,
      check: "found",
      contentHash: "h1",
    };
    const footnoteAttrs = { id: "fn-1", text: "Peak season tariff." };

    for (const markerKind of ["citation", "footnote"] as const) {
      const markerNode: JSONContent =
        markerKind === "citation"
          ? { type: CITATION_NODE, attrs: citationAttrs }
          : { type: FOOTNOTE_NODE, attrs: footnoteAttrs };
      const markerText = markerKind === "citation" ? "[1]" : "[^1]";

      for (const priorDollars of [true, false]) {
        const beforeParts: JSONContent[] = priorDollars
          ? [
              { type: "text", text: "It costs 5$/h " },
              markerNode,
              { type: "text", text: " and 10$/h in very busy ports." },
            ]
          : [
              { type: "text", text: "Rates " },
              markerNode,
              { type: "text", text: " in very busy ports." },
            ];
        const rewritten = `It costs 5$/h ${markerText} and 10$/h in busy ports.`;
        const label = `${markerKind} (priorDollars=${priorDollars})`;

        // Path A: propose_changes (proposeNamed + markersRead).
        {
          const mind = await core.createMind({ title: `Propose ${label}` });
          const client = await connectToMind(core, mind.id);
          const id = randomUUID();
          writeMind(client, [{ type: "paragraph", attrs: { id }, content: beforeParts }]);
          await client.settled();

          const named = namedNote(client.blocks, {
            citation: () => null,
            waiting: "waiting",
            busy: "busy",
          });
          // Use the exact handle namedNote gave the agent (e.g. [kept:1] or [footnote:1]).
          const handleMatch = /\[(?:kept|note|footnote|cite):[^\]]+\]/.exec(named.text);
          if (!handleMatch) throw new Error(`Expected marker handle in: ${named.text}`);
          const agentRewrite = `It costs 5$/h ${handleMatch[0]} and 10$/h in busy ports.`;
          const runPropose = () =>
            proposeNamed(client.blocks, named, [{ kind: "rewrite", at: 0, text: agentRewrite }], {
              request: `req-${label}`,
              made: {
                source: "outside-agent",
                agent: "TestAgent",
                pairingId: "pair-1",
                createdAt: "2026-12-21T00:00:00.000Z",
              },
              cited: () => null,
              notFound: "[not found]",
              newId: () => randomUUID(),
            });
          if (priorDollars) {
            const outcome = runPropose();
            expect(outcome.waiting, `propose_changes ${label}`).toBeGreaterThan(0);
            client.doc.transact(() => resolveProposals(client.blocks, () => true, "accept"));
            await client.settled();
          } else {
            // Without prior "$" in the paragraph, wrapping a marker in "$…$" is refused as a formula
            // (matching main and agentChangesProperty.test.ts), keeping the marker intact.
            expect(runPropose, `propose_changes refuses ${label}`).toThrow(
              /agents\.propose\.formula/,
            );
          }
          const blocks = readMind(client).toJSON().content ?? [];
          expect(collectInline(blocks), `propose_changes formulas ${label}`).toEqual([]);
          expect(
            countNodeType(blocks, markerKind === "citation" ? CITATION_NODE : FOOTNOTE_NODE),
            `propose_changes keeps ${label}`,
          ).toBe(1);
        }

        // Path B: Edit with AI (core.editWithAi).
        {
          const mind = await core.createMind({ title: `Edit ${label}` });
          const client = await connectToMind(core, mind.id);
          const id = randomUUID();
          writeMind(client, [{ type: "paragraph", attrs: { id }, content: beforeParts }]);
          await client.settled();

          nextReply = rewritten;
          const edited = await core.editWithAi(wholeParagraph(client, mind.id, id, "shorten"));
          expect(edited.kind, `editWithAi ${label}`).toBe("proposed");
          client.doc.transact(() => resolveProposals(client.blocks, () => true, "accept"));
          await client.settled();
          const blocks = readMind(client).toJSON().content ?? [];
          expect(collectInline(blocks), `editWithAi formulas ${label}`).toEqual([]);
          expect(
            countNodeType(blocks, markerKind === "citation" ? CITATION_NODE : FOOTNOTE_NODE),
            `editWithAi keeps ${label}`,
          ).toBe(1);
        }
      }
    }
  });

  // protects=formulas that start with a digit parse as inlineMath (matching main) while currency prose stays plain text (blocker 2); fails_when=any digit formula becomes plain text or any currency phrase becomes a formula.
  test("formulas beginning with a digit stay formulas while currency prose stays plain text", () => {
    const collectInline = (nodes: readonly JSONContent[]): string[] =>
      nodes.flatMap((node) => [
        ...(node.type === "inlineMath" && typeof node.attrs?.latex === "string"
          ? [node.attrs.latex]
          : []),
        ...collectInline(node.content ?? []),
      ]);

    // Formulas on main (each must parse as inlineMath).
    const digitFormulas: readonly [source: string, expected: string[]][] = [
      ["$10 km$", ["10 km"]],
      ["$2 ab$", ["2 ab"]],
      ["$2 xy$", ["2 xy"]],
      ["$4 ac$", ["4 ac"]],
      ["$3 dx$", ["3 dx"]],
      ["$5 mol$", ["5 mol"]],
      ["$20 kg$", ["20 kg"]],
      ["$1.5 mm$", ["1.5 mm"]],
      ["$60 Hz$", ["60 Hz"]],
      ["$2 sin x$", ["2 sin x"]],
      ["$2 pi r$", ["2 pi r"]],
      ["$10 km/h$", ["10 km/h"]],
      ["$3 mod 5$", ["3 mod 5"]],
      ["长度为$10 km$的路", ["10 km"]],
      ["设$x$为$2 ab$，则$y$成立", ["x", "2 ab", "y"]],
    ];
    for (const [source, expected] of digitFormulas) {
      expect(collectInline(markdownToBlocks(source)), source).toEqual(expected);
    }

    // Money prose (must stay plain text, while real formulas beside it still parse).
    const proseCases: readonly [source: string, expected: string[]][] = [
      ["costs $5 and $10", []],
      ["$5 to 10$ each", []],
      ["US$5m to US$7m", []],
      ["$5 for $x$ units", ["x"]],
      ["a $x$ costs $5 and $y$ costs $10", ["x", "y"]],
    ];
    for (const [source, expected] of proseCases) {
      expect(collectInline(markdownToBlocks(source)), source).toEqual(expected);
    }
  });

  // protects=moving, merging, copying or duplicating an m:oMathPara that sits beside text (including two-equation m:oMathPara or one in a list item) preserves the whole m:oMathPara element (blocker 3; main keeps both equations and display form); fails_when=the second equation or the m:oMathPara wrapper is lost.
  test("moving, merging, copying or duplicating an m:oMathPara beside text keeps the whole element", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const twoEqPara = `<m:oMathPara><m:oMath>${r("E=m")}</m:oMath><m:oMath>${r("D=n")}</m:oMath></m:oMathPara>`;
    const singleDisplayBesideText = `<m:oMathPara><m:oMath>${r("x=1")}</m:oMath></m:oMathPara>`;

    // 1. Move two-equation m:oMathPara to the next paragraph (main writes both E=m and D=n).
    {
      const bytes = wordFile({
        body: [paragraph(`${run("Text ")}${twoEqPara}`), paragraph("Next paragraph.")].join(""),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "TwoEqMove.docx",
        origin: "own",
      });
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const eq = next[0]?.content?.find(
          (n) => n.type === "inlineMath" || n.type === WORD_ATOM_NODE,
        );
        if (!eq || !next[0] || !next[1]) throw new Error("Missing equation node");
        next[0].content = (next[0].content ?? []).filter((n) => n !== eq);
        next[1].content = [...(next[1].content ?? []), eq];
        return next;
      });
      await client.settled();
      const xml = part(
        unzip((await core.exportMind(mindId, { format: "docx" })).data),
        "word/document.xml",
      );
      expect(xml).toContain("<m:oMathPara>");
      expect(xml).toContain("E=m");
      expect(xml).toContain("D=n");
    }

    // 2. Merge paragraph holding two-equation m:oMathPara up into the previous paragraph.
    {
      const bytes = wordFile({
        body: [paragraph("First."), paragraph(`${run("Text ")}${twoEqPara}`)].join(""),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "TwoEqMerge.docx",
        origin: "own",
      });
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const merged = [...(next[0]?.content ?? []), ...(next[1]?.content ?? [])];
        return [{ ...next[0], content: merged }];
      });
      await client.settled();
      const xml = part(
        unzip((await core.exportMind(mindId, { format: "docx" })).data),
        "word/document.xml",
      );
      expect(xml).toContain("<m:oMathPara>");
      expect(xml).toContain("E=m");
      expect(xml).toContain("D=n");
    }

    // 3. Copy two-equation m:oMathPara into the next paragraph.
    {
      const bytes = wordFile({
        body: [paragraph(`${run("Text ")}${twoEqPara}`), paragraph("Second.")].join(""),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "TwoEqCopy.docx",
        origin: "own",
      });
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const eq = next[0]?.content?.find(
          (n) => n.type === "inlineMath" || n.type === WORD_ATOM_NODE,
        );
        if (!eq || !next[1]) throw new Error("Missing equation node");
        next[1].content = [...(next[1].content ?? []), structuredClone(eq)];
        return next;
      });
      await client.settled();
      const xml = part(
        unzip((await core.exportMind(mindId, { format: "docx" })).data),
        "word/document.xml",
      );
      expect((xml.match(/<m:oMathPara>/g) ?? []).length).toBe(2);
      expect((xml.match(/E=m/g) ?? []).length).toBe(2);
      expect((xml.match(/D=n/g) ?? []).length).toBe(2);
    }

    // 4. Duplicate the paragraph holding two-equation m:oMathPara.
    {
      const bytes = wordFile({
        body: [paragraph(`${run("Text ")}${twoEqPara}`)].join(""),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "TwoEqDup.docx",
        origin: "own",
      });
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const copy = structuredClone(next[0] as JSONContent);
        if (copy.attrs) copy.attrs.id = randomUUID();
        return [next[0] as JSONContent, copy];
      });
      await client.settled();
      const xml = part(
        unzip((await core.exportMind(mindId, { format: "docx" })).data),
        "word/document.xml",
      );
      expect((xml.match(/<m:oMathPara>/g) ?? []).length).toBe(2);
      expect((xml.match(/E=m/g) ?? []).length).toBe(2);
      expect((xml.match(/D=n/g) ?? []).length).toBe(2);
    }

    // 5. Single m:oMathPara beside text or in a list item keeps its <m:oMathPara> wrapper when moved/copied.
    {
      const bytes = wordFile({
        styles: STYLES,
        numbering: NUMBERING,
        body: [
          paragraph(`${run("Item ")}${singleDisplayBesideText}`, { numId: 2, ilvl: 0 }),
          paragraph("Target."),
        ].join(""),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "SingleDisplayListMove.docx",
        origin: "own",
      });
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const itemPara = next[0]?.content?.[0]?.content?.[0];
        const eq = itemPara?.content?.find((n: JSONContent) => n.type === "inlineMath");
        if (!eq || !itemPara?.content || !next[1])
          throw new Error("Missing inlineMath from list item");
        itemPara.content = itemPara.content.filter((n: JSONContent) => n !== eq);
        next[1].content = [...(next[1].content ?? []), eq];
        return next;
      });
      await client.settled();
      const xml = part(
        unzip((await core.exportMind(mindId, { format: "docx" })).data),
        "word/document.xml",
      );
      expect(xml).toContain("<m:oMathPara>");
      expect(xml).toContain("x=1");
    }
  });

  // protects=when a file holds equations with the same LaTeX in different sizes/fonts, only the first form converts and later differing forms stay kept atoms so moving, copying, duplicating or swapping preserves each equation's exact formatting (blocker 4; main preserves each size), while invisible rsid/lang/noProof differences still convert; fails_when=18/24/26 pt E=mc² swap sizes or lose their own formatting.
  test("same-LaTeX equations with different sizes keep their own formatting when moved, copied, duplicated or swapped", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const sizedEq = (halfPt: number, extraRPr = "", rsid = "") => {
      const wr = `<w:rPr><w:sz w:val="${halfPt}"/>${extraRPr}</w:rPr>`;
      const sr = (text: string) => `<m:r>${wr}<m:t>${text}</m:t></m:r>`;
      return `<m:oMath${rsid ? ` w:rsidR="${rsid}"` : ""}>${sr("E=")}${sr("m")}<m:sSup><m:e>${sr("c")}</m:e><m:sup>${sr("2")}</m:sup></m:sSup></m:oMath>`;
    };
    const eq18 = sizedEq(36);
    const eq24 = sizedEq(48);
    const eq26 = sizedEq(52);
    const sizesIn = (xml: string) =>
      [...xml.matchAll(/<m:oMath\b[\s\S]*?<\/m:oMath>/g)].map(
        (m) => /w:sz w:val="(\d+)"/.exec(m[0])?.[1] ?? null,
      );

    // 1. Move 18 pt to another paragraph -> target gets 18 pt (36), source keeps 24 (48) & 26 (52) (matches main).
    {
      const bytes = wordFile({
        body: [
          paragraph(`${eq18}${run(" ")}${eq24}${run(" ")}${eq26}`),
          paragraph("Target: "),
        ].join(""),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "SizedMove.docx",
        origin: "own",
      });
      const imported = readMind(client).toJSON().content ?? [];
      const eqNodes = (imported[0]?.content ?? []).filter(
        (n: JSONContent) => n.type === "inlineMath" || n.type === WORD_ATOM_NODE,
      );
      expect(eqNodes.map((n: JSONContent) => n.type)).toEqual([
        "inlineMath",
        WORD_ATOM_NODE,
        WORD_ATOM_NODE,
      ]);

      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const first = next[0]?.content?.[0];
        if (!first || !next[0] || !next[1]) throw new Error("Missing equation node");
        next[0].content = (next[0].content ?? []).slice(1);
        next[1].content = [...(next[1].content ?? []), first];
        return next;
      });
      await client.settled();
      const xml = part(
        unzip((await core.exportMind(mindId, { format: "docx" })).data),
        "word/document.xml",
      );
      expect(sizesIn(xml)).toEqual(["48", "52", "36"]);
    }

    // 2. Copy the second (24 pt) into another paragraph -> target gets 24 pt (48), not 18 pt (matches main).
    {
      const bytes = wordFile({
        body: [paragraph(`${eq18}${run(" ")}${eq24}${run(" ")}${eq26}`), paragraph("Copy: ")].join(
          "",
        ),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "SizedCopy.docx",
        origin: "own",
      });
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const eqNodes = (next[0]?.content ?? []).filter(
          (n: JSONContent) => n.type === "inlineMath" || n.type === WORD_ATOM_NODE,
        );
        const second = eqNodes[1];
        if (!second || !next[1]) throw new Error("Missing second equation node");
        next[1].content = [...(next[1].content ?? []), structuredClone(second)];
        return next;
      });
      await client.settled();
      const xml = part(
        unzip((await core.exportMind(mindId, { format: "docx" })).data),
        "word/document.xml",
      );
      expect(sizesIn(xml)).toEqual(["36", "48", "52", "48"]);
    }

    // 3. Duplicate the paragraph -> both paragraphs keep 18, 24, 26 pt (matches main).
    {
      const bytes = wordFile({
        body: [paragraph(`${eq18}${run(" ")}${eq24}${run(" ")}${eq26}`)].join(""),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "SizedDup.docx",
        origin: "own",
      });
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const copy = structuredClone(next[0] as JSONContent);
        if (copy.attrs) copy.attrs.id = randomUUID();
        return [next[0] as JSONContent, copy];
      });
      await client.settled();
      const xml = part(
        unzip((await core.exportMind(mindId, { format: "docx" })).data),
        "word/document.xml",
      );
      expect(sizesIn(xml)).toEqual(["36", "48", "52", "36", "48", "52"]);
    }

    // 4. Swap 18 pt and 24 pt in a Note imported by an earlier version -> exported file swaps them (matches main).
    {
      const bytes = wordFile({
        body: [paragraph(`${eq18}${run(" ")}${eq24}${run(" ")}${eq26}`)].join(""),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "SizedOldNoteSwap.docx",
        origin: "own",
      });
      await downgradeStoredNoteToOldAtoms(
        bytes,
        client.doc,
        client.blocks,
        (fn) => editMind(client, fn),
        () => client.settled(),
      );
      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const content = next[0]?.content ?? [];
        // Swap index 0 (18 pt atom) and index 2 (24 pt atom).
        const first = content[0] as JSONContent;
        content[0] = content[2] as JSONContent;
        content[2] = first;
        return next;
      });
      await client.settled();
      const xml = part(
        unzip((await core.exportMind(mindId, { format: "docx" })).data),
        "word/document.xml",
      );
      expect(sizesIn(xml)).toEqual(["48", "36", "52"]);
    }

    // 5. Two display equations with the same LaTeX and different sizes: second stays a kept display atom,
    // and duplicating it keeps its own size (52), never taking the first one's (36) (matches main).
    {
      const bytes = wordFile({
        body: [
          `<w:p><m:oMathPara>${eq18}</m:oMathPara></w:p>`,
          `<w:p><m:oMathPara>${eq26}</m:oMathPara></w:p>`,
        ].join(""),
      });
      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name: "SizedDisplayDup.docx",
        origin: "own",
      });
      const imported = readMind(client).toJSON().content ?? [];
      expect(imported[0]?.type).toBe("blockMath");
      expect(imported[1]?.type).toBe("paragraph");
      expect(imported[1]?.content?.[0]).toMatchObject({
        type: WORD_ATOM_NODE,
        attrs: { kind: "equation", info: { display: true } },
      });

      editMind(client, (blocks) => {
        const next = structuredClone(blocks);
        const dup = structuredClone(next[1] as JSONContent);
        if (dup.attrs) dup.attrs.id = randomUUID();
        return [next[0] as JSONContent, next[1] as JSONContent, dup];
      });
      await client.settled();
      const xml = part(
        unzip((await core.exportMind(mindId, { format: "docx" })).data),
        "word/document.xml",
      );
      expect(sizesIn(xml)).toEqual(["36", "52", "52"]);
    }

    // 6. Two equations differing only in invisible rsid, w:lang and w:noProof BOTH convert to inlineMath.
    {
      const a = sizedEq(36, '<w:lang w:val="en-US"/><w:noProof/>', "00A12345");
      const b = sizedEq(36, '<w:lang w:val="zh-CN"/>', "00B67890");
      const bytes = wordFile({
        body: [paragraph(`${a}${run(" and ")}${b}`)].join(""),
      });
      const { client } = await importWordBytes(core, dataDir, bytes, {
        name: "InvisibleDiffBothConvert.docx",
        origin: "own",
      });
      const imported = readMind(client).toJSON().content ?? [];
      const mathNodes = (imported[0]?.content ?? []).filter(
        (n: JSONContent) => n.type === "inlineMath",
      );
      expect(mathNodes).toHaveLength(2);
    }
  });

  // protects=emptying an imported display equation exports an empty paragraph with its own <w:pPr>, never literal "$$$$", both with Track changes off and on; fails_when="$$$$" is written or <w:pPr> is dropped.
  test("emptying a display equation exports an empty paragraph with its properties, never $$$$", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const bytes = wordFile({
      body: [`<w:p><w:pPr><w:jc w:val="center"/><w:keepNext/></w:pPr>${DISPLAY_EQ_1}</w:p>`].join(
        "",
      ),
    });
    const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
      name: "EmptyDisplay.docx",
      origin: "own",
    });
    editMind(client, (blocks) => {
      const next = structuredClone(blocks);
      if (next[0]?.attrs) next[0].attrs.latex = "";
      return next;
    });
    await client.settled();

    const plainXml = part(
      unzip((await core.exportMind(mindId, { format: "docx" })).data),
      "word/document.xml",
    );
    expect(plainXml).not.toContain("$$$$");
    expect(plainXml).not.toContain("<m:oMath");
    expect(plainXml).toContain('<w:jc w:val="center"/>');
    expect(plainXml).toContain("<w:keepNext/>");

    const trackedXml = part(
      unzip((await core.exportMind(mindId, { format: "docx", trackChanges: true })).data),
      "word/document.xml",
    );
    expect(trackedXml).not.toContain("$$$$");
    expect(trackedXml).not.toContain("<w:ins");
    expect(trackedXml).toContain("<w:del");
    expect(trackedXml).toContain('<w:jc w:val="center"/>');
  });
});
