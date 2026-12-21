/**
 * Compatibility, display-equation patching, connected-AI rewrite, and import-guard tests for
 * Word equations (#1037).
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import { GENERATED_MARK, PROPOSAL_ATTRIBUTE, WORD_ATOM_NODE } from "../../src/core";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import { placeHash, readWordDocument } from "../../src/core/documents/formats/docxImport";
import { openWordPackage, reviewOf } from "../../src/core/documents/formats/docxPackage";
import { child } from "../../src/core/documents/formats/xml";
import { recordProposalRequest, resolveProposals, targetText } from "../../src/shared/proposals";
import { setWordSource, wordFingerprint, wordSourceOf } from "../../src/shared/wordFiles";
import { createTempDataFolder, startCore } from "../helpers/core";
import { part, unzip } from "../helpers/docx";
import { editMind, readMind } from "../helpers/minds";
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
});
