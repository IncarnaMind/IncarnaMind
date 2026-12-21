/**
 * Word equations (`m:oMath` / `m:oMathPara`) import as editable LaTeX maths (`inlineMath` /
 * `blockMath`) and export back as Word equations (#1037). Unsupported OMML constructs and
 * equations holding tracked changes stay as kept atoms (never lost, never half-converted).
 * Unchanged Word files still export every part byte-equal.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, onTestFinished, test } from "vitest";
import { WORD_ATOM_NODE } from "../../src/core";
import { latexToMathMl } from "../../src/core/exports/math";
import { createTempDataFolder, startCore } from "../helpers/core";
import { part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { editMind, readMind, writeMind } from "../helpers/minds";
import { paragraph, run, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const r = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const frac = (num: string, den: string) => `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
const sup = (base: string, exp: string) =>
  `<m:sSup><m:e>${base}</m:e><m:sup>${exp}</m:sup></m:sSup>`;
const sub = (base: string, idx: string) =>
  `<m:sSub><m:e>${base}</m:e><m:sub>${idx}</m:sub></m:sSub>`;
const rad = (body: string) =>
  `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${body}</m:e></m:rad>`;
const nary = (chr: string, lower: string, upper: string, body: string) =>
  `<m:nary><m:naryPr><m:chr m:val="${chr}"/></m:naryPr><m:sub>${lower}</m:sub><m:sup>${upper}</m:sup><m:e>${body}</m:e></m:nary>`;

const QUADRATIC_OMML = `<m:oMathPara><m:oMath>${r("x=")}${frac(
  `${r("-b±")}${rad(`${sup(r("b"), r("2"))}${r("-4ac")}`)}`,
  r("2a"),
)}</m:oMath></m:oMathPara>`;

const SUM_OMML = `<m:oMathPara><m:oMath>${nary("∑", r("i=1"), r("n"), sub(r("x"), r("i")))}${r("=S")}</m:oMath></m:oMathPara>`;

const INTEGRAL_OMML = `<m:oMathPara><m:oMath>${nary("∫", r("0"), r("∞"), `${sup(r("e"), r("-x"))}${r("dx")}`)}${r("=1")}</m:oMath></m:oMathPara>`;

const MATRIX_OMML =
  `<m:oMathPara><m:oMath><m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr><m:e>` +
  `<m:m><m:mr><m:e>${r("a")}</m:e><m:e>${r("b")}</m:e></m:mr><m:mr><m:e>${r("c")}</m:e><m:e>${r("d")}</m:e></m:mr></m:m>` +
  `</m:e></m:d></m:oMath></m:oMathPara>`;

const INLINE_ENERGY_OMML = `<m:oMath>${r("E=")}${r("m")}${sup(r("c"), r("2"))}</m:oMath>`;

const UNSUPPORTED_STRIKE_OMML =
  `<m:oMath><m:borderBox><m:borderBoxPr><m:strikeH m:val="1"/></m:borderBoxPr>` +
  `<m:e>${r("x+1")}</m:e></m:borderBox></m:oMath>`;

const TRACKED_CHANGE_OMML = `<m:oMath>${r("y=")}<w:del w:id="1" w:author="Alex" w:date="2026-12-01T00:00:00Z"><m:r><m:t>z</m:t></m:r></w:del></m:oMath>`;

function collectMath(doc: JSONContent) {
  const inline: string[] = [];
  const block: string[] = [];
  const atoms: { kind: string; label: string }[] = [];
  const visit = (node: JSONContent) => {
    if (node.type === "inlineMath" && typeof node.attrs?.latex === "string") {
      inline.push(node.attrs.latex);
    } else if (node.type === "blockMath" && typeof node.attrs?.latex === "string") {
      block.push(node.attrs.latex);
    } else if (node.type === WORD_ATOM_NODE && node.attrs?.kind === "equation") {
      atoms.push({ kind: String(node.attrs.kind), label: String(node.attrs.label ?? "") });
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(doc);
  return { inline, block, atoms };
}

describe("Word equations import and export (#1037)", () => {
  // protects=standard EN and ZH Word equations import as editable inlineMath/blockMath with valid KaTeX LaTeX, unsupported constructs and tracked-change equations stay kept atoms, and unchanged files export byte-equal; fails_when=equations stay uneditable atoms, unsupported equations get mangled/dropped, or unchanged export alters any byte.
  test.each([
    {
      lang: "en",
      name: "Physics Notes.docx",
      intro: "By Einstein's relation ",
      after: ", mass and energy are equivalent.",
      between: "The quadratic formula and series follow:",
      unsupportedIntro: "Struck box kept as atom: ",
      trackedIntro: "Tracked equation kept as atom: ",
    },
    {
      lang: "zh",
      name: "物理公式笔记.docx",
      intro: "根据质能方程 ",
      after: "，质量与能量等价。",
      between: "一元二次方程求根公式与级数如下：",
      unsupportedIntro: "带删除线方框保留为原子：",
      trackedIntro: "含修订的公式保留为原子：",
    },
  ])(
    "imports convertible equations as editable maths, keeps unsupported ones as atoms, and exports unchanged byte-equal (%s)",
    async ({ name, intro, after, between, unsupportedIntro, trackedIntro }) => {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir);
      onTestFinished(() => core.close());

      const bytes = wordFile({
        body: [
          paragraph(`${run(intro)}${INLINE_ENERGY_OMML}${run(after)}`),
          paragraph(between),
          `<w:p>${QUADRATIC_OMML}</w:p>`,
          `<w:p>${SUM_OMML}</w:p>`,
          `<w:p>${INTEGRAL_OMML}</w:p>`,
          `<w:p>${MATRIX_OMML}</w:p>`,
          paragraph(`${run(unsupportedIntro)}${UNSUPPORTED_STRIKE_OMML}`),
          paragraph(`${run(trackedIntro)}${TRACKED_CHANGE_OMML}`),
        ].join(""),
      });

      const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
        name,
        origin: "own",
      });
      const math = collectMath(readMind(client).toJSON());

      expect(math.inline).toHaveLength(1);
      expect(math.inline[0]).toContain("E=");
      expect(math.inline[0]).toContain("c");
      expect(latexToMathMl(math.inline[0] ?? "", false)).not.toBeNull();

      expect(math.block).toHaveLength(4);
      for (const eq of math.block) expect(latexToMathMl(eq, true)).not.toBeNull();
      expect(math.block[0]).toContain("\\frac");
      expect(math.block[0]).toContain("\\sqrt");
      expect(math.block[1]).toContain("\\sum");
      expect(math.block[2]).toContain("\\int");
      expect(math.block[3]).toContain("\\begin{matrix}");

      expect(math.atoms).toEqual([
        { kind: "equation", label: "x+1" },
        { kind: "equation", label: "y=" },
      ]);

      // Unchanged Word file exports every part byte-equal.
      const unchanged = await core.exportMind(mindId, { format: "docx" });
      expect(unzip(unchanged.data)).toEqual(unzip(bytes));
    },
  );

  // protects=editing prose beside an inline equation keeps the original equation without duplicating it; editing an inline or display equation writes valid Word OMML that round-trips back as editable maths; deleting an inline equation removes it cleanly; fails_when=an equation duplicates on prose edit, fails to export edited OMML, or lingers after deletion.
  test("patches prose edits, inline math edits, display math edits, and deletions without duplication", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const bytes = wordFile({
      body: [
        paragraph(`${run("Energy ")}${INLINE_ENERGY_OMML}${run(" holds.")}`),
        paragraph(`${run("Keep ")}${INLINE_ENERGY_OMML}${run(" here.")}`),
        paragraph(`${run("Remove ")}${INLINE_ENERGY_OMML}${run(" now.")}`),
        `<w:p>${QUADRATIC_OMML}</w:p>`,
      ].join(""),
    });

    const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
      name: "Editable Equations.docx",
      origin: "own",
    });

    editMind(client, (blocks) => {
      const next = structuredClone(blocks);
      // 1. Edit only prose beside the first inline equation.
      const p0 = next[0];
      if (p0?.content?.[2]?.text) p0.content[2].text = " always holds.";
      // 2. Edit the second inline equation's LaTeX.
      const p1 = next[1];
      if (p1?.content?.[1]?.attrs) p1.content[1].attrs.latex = "a^2 + b^2 = c^2";
      // 3. Delete the third inline equation.
      const p2 = next[2];
      if (p2?.content) p2.content = p2.content.filter((c) => c.type !== "inlineMath");
      // 4. Edit the display equation's LaTeX.
      const b3 = next[3];
      if (b3?.type === "blockMath" && b3.attrs)
        b3.attrs.latex = "\\int_{0}^{1} x^2 dx = \\frac{1}{3}";
      return next;
    });
    await client.settled();

    const exported = await core.exportMind(mindId, { format: "docx" });
    const docXml = part(unzip(exported.data), "word/document.xml");
    const paras = [...docXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((m) => m[0]);
    expect(paras).toHaveLength(4);
    // Paragraph 0: exactly one m:oMath, not duplicated.
    expect(paras[0]?.match(/<m:oMath[\s>]/g)).toHaveLength(1);
    expect(paras[0]).toContain("always holds.");
    // Paragraph 1: exactly one m:oMath with edited equation.
    expect(paras[1]?.match(/<m:oMath[\s>]/g)).toHaveLength(1);
    // Paragraph 2: zero m:oMath after deletion.
    expect(paras[2]?.match(/<m:oMath[\s>]/g)).toBeNull();
    // Paragraph 3: display equation exported as m:oMathPara.
    expect(paras[3]).toContain("<m:oMathPara>");
    expect(paras[3]).toContain("<m:oMath>");

    const reimported = await importWordBytes(core, dataDir, Buffer.from(exported.data), {
      name: "Editable Equations Reimported.docx",
      origin: "own",
    });
    const math = collectMath(readMind(reimported.client).toJSON());
    expect(math.inline).toHaveLength(2);
    expect(math.inline[0]).toContain("E=");
    expect(math.inline[1]).toContain("a");
    expect(math.inline[1]).toContain("b");
    expect(math.block).toHaveLength(1);
    expect(math.block[0]).toContain("\\int");
    expect(math.block[0]).toContain("\\frac{1}{3}");
  });

  // protects=exported EN and ZH equation sample .docx fixtures carry real Word OMML equations that open cleanly in Word and round-trip as editable maths (#1037); fails_when=either fixture drops equations or fails to round-trip.
  test("exported EN and ZH equation sample .docx fixtures round-trip as editable maths", async () => {
    const fixturesDir = join(process.cwd(), "tests/fixtures/word-look");
    const enPath = join(fixturesDir, "equations-en-exported.docx");
    const zhPath = join(fixturesDir, "equations-zh-exported.docx");
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    if (process.env.WRITE_WORD_SAMPLES === "1") {
      await mkdir(fixturesDir, { recursive: true });
      const buildSample = async (
        title: string,
        intro: string,
        after: string,
        displayLead: string,
        path: string,
      ) => {
        const bytes = wordFile({
          body: [
            paragraph(title, { style: "Heading1" }),
            paragraph(`${run(intro)}${INLINE_ENERGY_OMML}${run(after)}`),
            paragraph(displayLead),
            `<w:p>${QUADRATIC_OMML}</w:p>`,
            `<w:p>${SUM_OMML}</w:p>`,
            `<w:p>${INTEGRAL_OMML}</w:p>`,
          ].join(""),
        });
        const imported = await importWordBytes(core, dataDir, bytes, {
          name: `${title}.docx`,
          origin: "own",
        });
        const fresh = await core.createMind({ title });
        const freshClient = await connectToMind(core, fresh.id);
        writeMind(freshClient, readMind(imported.client).toJSON().content ?? []);
        await freshClient.settled();
        await writeFile(path, (await core.exportMind(fresh.id, { format: "docx" })).data);
      };

      await buildSample(
        "Quantitative Valuation Formulas",
        "Discounted equivalence follows ",
        " in the simplified model.",
        "Key closed-form equations used in the review:",
        enPath,
      );
      await buildSample(
        "数学与物理公式汇总",
        "质能守恒关系由 ",
        " 给出。",
        "正文推导中使用的三个主要独立公式：",
        zhPath,
      );
    }

    for (const fixturePath of [enPath, zhPath]) {
      const bytes = await readFile(fixturePath);
      const docXml = part(unzip(bytes), "word/document.xml");
      expect(docXml).toContain("<m:oMathPara>");
      expect(docXml.match(/<m:oMath>/g)?.length).toBeGreaterThanOrEqual(4);
      const imported = await importWordBytes(core, dataDir, bytes, {
        name: "eq-fixture-check.docx",
        origin: "own",
      });
      const math = collectMath(readMind(imported.client).toJSON());
      expect(math.inline).toHaveLength(1);
      expect(math.block).toHaveLength(3);
    }
  });
});
