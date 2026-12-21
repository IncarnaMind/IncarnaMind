/**
 * Word equations (`m:oMath` / `m:oMathPara`) import as editable LaTeX maths (`inlineMath` /
 * `blockMath`) and export back as Word equations (#1037). Every converted equation must round-trip
 * structurally back to its original OMML (`ommlEquivalent`); anything that would lose structure,
 * formatting or characters stays as a kept atom. Unedited equations keep their original `<m:oMath>`
 * XML byte-for-byte, and footnotes holding equations stay editable.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, onTestFinished, test } from "vitest";
import { readManifest, WORD_DIR } from "../../eval/word/corpus";
import { FOOTNOTE_NODE, WORD_ATOM_NODE } from "../../src/core";
import { readWordDocument } from "../../src/core/documents/formats/docxImport";
import { openWordPackage, reviewOf } from "../../src/core/documents/formats/docxPackage";
import { ommlToLatex } from "../../src/core/documents/formats/omml";
import { ommlEquivalent } from "../../src/core/documents/formats/ommlCompare";
import { descendants, parseXml } from "../../src/core/documents/formats/xml";
import { latexToMathMl, latexToOmml } from "../../src/core/exports/math";
import { createTempDataFolder, startCore } from "../helpers/core";
import { part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { editMind, readMind, writeMind } from "../helpers/minds";
import { paragraph, run, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const NS =
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const r = (text: string, pr = "") => `<m:r>${pr}<m:t>${text}</m:t></m:r>`;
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

/** An editable inline equation carrying custom font, size, language, and ctrlPr metadata. */
const RICH_INLINE_OMML =
  `<m:oMath><m:r><w:rPr><w:rFonts w:ascii="STIX Two Math" w:hAnsi="STIX Two Math"/>` +
  `<w:sz w:val="28"/><w:lang w:val="en-GB"/></w:rPr><m:t>E=m</m:t></m:r>` +
  `<m:sSup><m:sSupPr><m:ctrlPr><w:rPr><w:sz w:val="28"/></w:rPr></m:ctrlPr></m:sSupPr>` +
  `<m:e><m:r><w:rPr><w:sz w:val="28"/></w:rPr><m:t>c</m:t></m:r></m:e>` +
  `<m:sup><m:r><w:rPr><w:sz w:val="28"/></w:rPr><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>`;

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

      const unchanged = await core.exportMind(mindId, { format: "docx" });
      expect(unzip(unchanged.data)).toEqual(unzip(bytes));
    },
  );

  // protects=structural round-trip OMML gate accepts all common shapes accurately and rejects any construct that would lose formatting, alignment, limits, or properties; fails_when=a common shape fails to convert or a lossy shape converts instead of staying kept.
  test("converts common OMML shapes faithfully and refuses lossy shapes via structural round-trip check", () => {
    const parse = (inner: string) => parseXml(`<m:oMath ${NS}>${inner}</m:oMath>`);

    const convertible: [string, string, boolean, RegExp][] = [
      [
        "eqArr aligned with &",
        `<m:eqArr><m:e>${r("x&amp;=5")}</m:e><m:e>${r("y+1&amp;=7")}</m:e></m:eqArr>`,
        true,
        /\\begin\{aligned\}x\s*&\s*=5 \\\\ y\+1\s*&\s*=7\\end\{aligned\}/,
      ],
      [
        "eqArr centered without &",
        `<m:eqArr><m:e>${r("a=b")}</m:e><m:e>${r("c=d")}</m:e></m:eqArr>`,
        true,
        /\\begin\{gathered\}a=b \\\\ c=d\\end\{gathered\}/,
      ],
      [
        "eqArr equation number #(1)",
        `<m:eqArr><m:e>${r("E=mc#(1)")}</m:e></m:eqArr>`,
        true,
        /E=mc \\tag\{1\}/,
      ],
      ["bar default below", `<m:bar><m:e>${r("x")}</m:e></m:bar>`, false, /^\\underline\{x\}$/],
      [
        "bar explicit top",
        `<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${r("x")}</m:e></m:bar>`,
        false,
        /^\\overline\{x\}$/,
      ],
      [
        "nary sum subSup",
        `<m:nary><m:naryPr><m:chr m:val="∑"/><m:limLoc m:val="subSup"/></m:naryPr><m:sub>${r("i=1")}</m:sub><m:sup>${r("n")}</m:sup><m:e>${r("i")}</m:e></m:nary>`,
        true,
        /\\sum\\nolimits_\{i=1\}\^\{n\}/,
      ],
      [
        "nary int undOvr",
        `<m:nary><m:naryPr><m:limLoc m:val="undOvr"/></m:naryPr><m:sub>${r("0")}</m:sub><m:sup>${r("1")}</m:sup><m:e>${r("xdx")}</m:e></m:nary>`,
        true,
        /\\int\\limits_\{0\}\^\{1\}/,
      ],
      ["literal underscore", r("max_value=3"), false, /max\\_value=3/],
      ["literal caret", r("x^2"), false, /\\textasciicircum/],
      ["literal tilde", r("a~b"), false, /\\textasciitilde/],
      ["literal backslash", r("A\\B"), false, /\\textbackslash/],
      [
        "upright spaces",
        r(" if and only if ", '<m:rPr><m:sty m:val="p"/></m:rPr>'),
        false,
        /\\mathrm\{\\ if\\ and\\ only\\ if\\ \}/,
      ],
      ["plain spaces", r("speed of light"), false, /speed\\ of\\ light/],
      [
        "prime in sup",
        `<m:sSup><m:e>${r("f")}</m:e><m:sup>${r("'")}</m:sup></m:sSup>`,
        false,
        /^\{f\}'$/,
      ],
      [
        "degree in sup",
        `<m:sSup><m:e>${r("90")}</m:e><m:sup>${r("°")}</m:sup></m:sSup>`,
        false,
        /^\{90\}\^\{\\text\{°\}\}$/,
      ],
      [
        "limLow underbrace+c",
        `<m:limLow><m:e><m:groupChr><m:groupChrPr><m:chr m:val="⏟"/><m:pos m:val="bot"/><m:vertJc m:val="top"/></m:groupChrPr><m:e>${r("a+b")}</m:e></m:groupChr>${r("+c")}</m:e><m:lim>${r("n")}</m:lim></m:limLow>`,
        true,
        /^\\underset\{n\}\{\\underbrace\{a\+b\}\+c\}$/,
      ],
      [
        "radical degree with ]",
        `<m:rad><m:deg>${r("a]b")}</m:deg><m:e>${r("x")}</m:e></m:rad>`,
        false,
        /^\\sqrt\[\{a\]b\}\]\{x\}$/,
      ],
      [
        "limLow arg max (math.ts mi with children)",
        `<m:limLow><m:e>${r("arg max", '<m:rPr><m:sty m:val="p"/></m:rPr>')}</m:e><m:lim>${r("x")}</m:lim></m:limLow>`,
        true,
        /\\underset\{x\}/,
      ],
    ];

    for (const [label, xml, display, pattern] of convertible) {
      const el = parse(xml);
      const latex = ommlToLatex(el, display);
      expect(latex, `${label} should convert`).not.toBeNull();
      expect(latex, label).toMatch(pattern);
      const back = latexToOmml(latex ?? "", display);
      expect(back, `${label} should export`).not.toBeNull();
      expect(ommlEquivalent(el, parseXml(back ?? "")), `${label} must round-trip equal`).toBe(true);
    }

    const refused: [string, string][] = [
      ["run colour", `<m:r><w:rPr><w:color w:val="FF0000"/></w:rPr><m:t>x</m:t></m:r>`],
      ["run strike", `<m:r><w:rPr><w:strike/></w:rPr><m:t>x</m:t></m:r>`],
      ["run vanish", `<m:r><w:rPr><w:vanish/></w:rPr><m:t>x</m:t></m:r>`],
      ["run underline", `<m:r><w:rPr><w:u w:val="single"/></w:rPr><m:t>x</m:t></m:r>`],
      ["run highlight", `<m:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><m:t>x</m:t></m:r>`],
      [
        "run rPrChange",
        `<m:r><w:rPr><w:rPrChange w:id="1" w:author="A"><w:rPr/></w:rPrChange></w:rPr><m:t>x</m:t></m:r>`,
      ],
      ["m:aln", `<m:r><m:rPr><m:aln/></m:rPr><m:t>=5</m:t></m:r>`],
      ["m:brk", `<m:r><m:rPr><m:brk m:alnAt="1"/></m:rPr><m:t>=5</m:t></m:r>`],
      ["m:lit", r("/", "<m:rPr><m:lit/></m:rPr>")],
      ["m:grow off", `<m:d><m:dPr><m:grow m:val="0"/></m:dPr><m:e>${r("x")}</m:e></m:d>`],
      [
        "matrix column alignment",
        `<m:m><m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="1"/><m:mcJc m:val="left"/></m:mcPr></m:mc></m:mcs></m:mPr><m:mr><m:e>${r("a")}</m:e></m:mr></m:m>`,
      ],
      ["bold script", r("L", '<m:rPr><m:scr m:val="script"/><m:sty m:val="b"/></m:rPr>')],
      ["bold normal text", r("hi", '<m:rPr><m:nor/><m:sty m:val="b"/></m:rPr>')],
      [
        "zeroWid phantom",
        `<m:phant><m:phantPr><m:show m:val="0"/><m:zeroWid m:val="1"/></m:phantPr><m:e>${r("x")}</m:e></m:phant>`,
      ],
      [
        "non-zero argSz",
        `<m:sSup><m:e>${r("x")}</m:e><m:sup><m:argPr><m:argSz m:val="-1"/></m:argPr>${r("2")}</m:sup></m:sSup>`,
      ],
    ];
    for (const [label, xml] of refused) {
      expect(ommlToLatex(parse(xml), true), `${label} must stay kept`).toBeNull();
    }
  });

  // protects=every converted equation in the whole 145-equation Word corpus round-trips structurally equal under ommlEquivalent, and mutating a sum into a product fails ommlEquivalent; fails_when=any corpus equation converts with structural drift or the comparator fails to detect a wrong operator.
  test("whole Word corpus: all converted equations round-trip structurally equal, and sum-to-product mutation fails comparison", async () => {
    const manifest = readManifest();
    let total = 0;
    let converted = 0;
    let importedConverted = 0;
    let importedKept = 0;
    const countImported = (node: JSONContent) => {
      if (node.type === "inlineMath" || node.type === "blockMath") importedConverted++;
      else if (node.type === WORD_ATOM_NODE && node.attrs?.kind === "equation") importedKept++;
      for (const child of node.content ?? []) countImported(child);
    };
    for (const entry of manifest) {
      let pkg: Awaited<ReturnType<typeof openWordPackage>>;
      try {
        pkg = await openWordPackage(new Uint8Array(await readFile(join(WORD_DIR, entry.file))));
      } catch {
        continue;
      }
      const raw = (await pkg.zip.readText(pkg.part)) ?? "";
      const root = parseXml(raw);
      const paras = descendants(root, "m:oMathPara");
      const insidePara = new Set(paras.flatMap((p) => descendants(p, "m:oMath")));
      const inline = descendants(root, "m:oMath").filter((m) => !insidePara.has(m));
      if (paras.length + inline.length > 0) {
        const doc = await readWordDocument(pkg, await reviewOf(pkg));
        for (const block of doc.structure.blocks) countImported(block);
      }
      for (const el of [...paras, ...inline]) {
        total++;
        const display = el.name === "m:oMathPara";
        const latex = ommlToLatex(el, display);
        if (latex === null) continue;
        converted++;
        const back = latexToOmml(latex, display);
        expect(back, `${entry.file}: ${latex}`).not.toBeNull();
        expect(ommlEquivalent(el, parseXml(back ?? "")), `${entry.file}: ${latex}`).toBe(true);
      }
    }
    expect(total).toBe(145);
    expect(converted).toBe(126);
    expect({ importedConverted, importedKept }).toEqual({
      importedConverted: 126,
      importedKept: 19,
    });

    // Negative check: turning a sum into a product must fail structural comparison.
    const sumEl = parseXml(
      `<m:oMath ${NS}>${nary("∑", r("i=1"), r("n"), sub(r("x"), r("i")))}</m:oMath>`,
    );
    const prodXml = latexToOmml("\\prod_{i=1}^{n} {x}_{i}", true);
    expect(prodXml).not.toBeNull();
    expect(ommlEquivalent(sumEl, parseXml(prodXml ?? ""))).toBe(false);
  });

  // protects=unedited inline equations keep their original <m:oMath> XML byte-for-byte across prose edits right after them, edits at paragraph end, edits inside the same hyperlink/smartTag/customXml, Track changes delete, paragraph split, merge, move, copy, and paragraph duplication; fails_when=any of those rewrites the equation from LaTeX or breaks its wrapper.
  test("unedited inline equations keep original <m:oMath> byte-for-byte across edits, wrappers, split, merge, move, copy, duplicate, and tracked delete", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const bytes = wordFile({
      body: [
        paragraph(`${run("Energy ")}${RICH_INLINE_OMML}${run(" holds here.")}`),
        paragraph(`${run("Ends with ")}${RICH_INLINE_OMML}`),
        paragraph(
          `<w:hyperlink r:id="rIdLink1" w:history="1">${run("See ")}${RICH_INLINE_OMML}${run(" link")}</w:hyperlink>`,
        ),
        paragraph(
          `<w:smartTag w:uri="urn:test" w:element="eq">${run("Tag ")}${RICH_INLINE_OMML}${run(" ok")}</w:smartTag>`,
        ),
        paragraph(
          `<w:customXml w:uri="urn:test" w:element="eq">${run("Xml ")}${RICH_INLINE_OMML}${run(" ok")}</w:customXml>`,
        ),
        paragraph(`${run("Delete me ")}${RICH_INLINE_OMML}${run(" please.")}`),
        paragraph(`${run("Before split ")}${RICH_INLINE_OMML}${run(" after.")}`),
        paragraph(`${run("Merge target.")}`),
        paragraph(`${run("Merge source ")}${RICH_INLINE_OMML}`),
        paragraph(`${run("Move dest.")}`),
        paragraph(`${run("Duplicate para ")}${RICH_INLINE_OMML}`),
        `<w:p><w:pPr><w:jc w:val="right"/></w:pPr><m:oMathPara>${RICH_INLINE_OMML}</m:oMathPara></w:p>`,
      ].join(""),
      rels: '<Relationship Id="rIdLink1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>',
    });

    const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
      name: "Keep Exact.docx",
      origin: "own",
    });

    editMind(client, (blocks) => {
      const next = structuredClone(blocks);
      // 0: type right after equation
      if (next[0]?.content?.[2]?.text) next[0].content[2].text = ", which holds here.";
      // 1: type after equation at paragraph end
      next[1]?.content?.push({ type: "text", text: " now." });
      // 2: edit inside same hyperlink
      if (next[2]?.content?.[2]?.text) next[2].content[2].text = " updated";
      // 3: edit inside same smartTag
      if (next[3]?.content?.[2]?.text) next[3].content[2].text = " edited";
      // 4: edit inside same customXml
      if (next[4]?.content?.[2]?.text) next[4].content[2].text = " edited";
      // 5: delete equation (will be checked with Track changes on)
      if (next[5]?.content)
        next[5].content = next[5].content.filter((c) => c.type !== "inlineMath");
      // 6: split paragraph before equation
      const eq6 = next[6]?.content?.[1];
      const after6 = next[6]?.content?.[2];
      if (next[6]?.content) next[6].content = [next[6].content[0] as JSONContent];
      const splitPara: JSONContent = {
        type: "paragraph",
        attrs: { id: "split-after-eq" },
        content: [eq6 as JSONContent, after6 as JSONContent],
      };
      // 7+8: merge paragraph 8 into paragraph 7
      const mergedContent = next[8]?.content ?? [];
      next[7]?.content?.push({ type: "text", text: " " }, ...mergedContent);
      // 9: copy equation from paragraph 0 into Move dest
      const copiedEq = structuredClone(next[0]?.content?.[1]);
      next[9]?.content?.push({ type: "text", text: " " }, copiedEq as JSONContent);
      // 10: duplicate paragraph 10
      const dupPara = structuredClone(next[10]);
      if (dupPara?.attrs) dupPara.attrs.id = "dup-para-10";
      // 11: duplicate blockMath paragraph 11
      const dupDisplay = structuredClone(next[11]);
      if (dupDisplay?.attrs) dupDisplay.attrs.id = "dup-display-11";

      return [
        next[0] as JSONContent,
        next[1] as JSONContent,
        next[2] as JSONContent,
        next[3] as JSONContent,
        next[4] as JSONContent,
        next[5] as JSONContent,
        next[6] as JSONContent,
        splitPara,
        next[7] as JSONContent,
        // next[8] merged away
        next[9] as JSONContent,
        next[10] as JSONContent,
        dupPara as JSONContent,
        next[11] as JSONContent,
        dupDisplay as JSONContent,
      ];
    });
    await client.settled();

    const exported = await core.exportMind(mindId, { format: "docx", trackChanges: true });
    const docXml = part(unzip(exported.data), "word/document.xml");

    // Every single equation (inline, moved, merged, copied, duplicated, tracked-deleted, and duplicated display)
    // must keep the original byte-exact RICH_INLINE_OMML.
    const exactMatches = docXml.split(RICH_INLINE_OMML).length - 1;
    expect(exactMatches).toBeGreaterThanOrEqual(13);
    // Wrappers in paragraphs 2, 3, and 4 were NOT split.
    expect(docXml.match(/<w:hyperlink\b/g)).toHaveLength(1);
    expect(docXml.match(/<w:smartTag\b/g)).toHaveLength(1);
    expect(docXml.match(/<w:customXml\b/g)).toHaveLength(1);
    // Deleted equation in paragraph 5 sits inside <w:del> with exact original XML.
    expect(docXml).toMatch(
      new RegExp(`<w:del[^>]*>${RICH_INLINE_OMML.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</w:del>`),
    );
  });

  // protects=a footnote containing an equation stays editable on import and exports edits cleanly, matching main; fails_when=the footnote turns into an uneditable wordAtom or edits to its words are dropped on export.
  test("keeps footnotes containing equations editable and exports edits to their words", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    onTestFinished(() => core.close());

    const bytes = wordFile({
      body: paragraph(`${run("Body text")}<w:r><w:footnoteReference w:id="1"/></w:r>`),
      footnotes:
        `<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>` +
        `${run(" Footnote before ")}${INLINE_ENERGY_OMML}${run(" after.")}</w:p></w:footnote>`,
    });

    const { mindId, client } = await importWordBytes(core, dataDir, bytes, {
      name: "Footnote Equation.docx",
      origin: "own",
    });
    const doc = readMind(client).toJSON();
    const fn = doc.content?.[0]?.content?.find((n: JSONContent) => n.type === FOOTNOTE_NODE);
    expect(fn).toBeDefined();
    expect(
      fn?.content?.some(
        (n: JSONContent) => n.type === WORD_ATOM_NODE && n.attrs?.kind === "equation",
      ),
    ).toBe(true);

    // Edit words in the footnote and verify the edit exports while keeping the original equation.
    editMind(client, (blocks) => {
      const next = structuredClone(blocks);
      const noteNode = next[0]?.content?.find((n) => n.type === FOOTNOTE_NODE);
      const lastText = noteNode?.content?.at(-1);
      if (lastText?.type === "text") lastText.text = " revised.";
      return next;
    });
    await client.settled();

    const exported = await core.exportMind(mindId, { format: "docx" });
    const fnXml = part(unzip(exported.data), "word/footnotes.xml");
    expect(fnXml).toContain("revised.");
    expect(fnXml).toContain(INLINE_ENERGY_OMML);
  });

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
      if (next[0]?.content?.[2]?.text) next[0].content[2].text = " always holds.";
      if (next[1]?.content?.[1]?.attrs) next[1].content[1].attrs.latex = "a^2 + b^2 = c^2";
      if (next[2]?.content)
        next[2].content = next[2].content.filter((c) => c.type !== "inlineMath");
      if (next[3]?.type === "blockMath" && next[3].attrs) {
        next[3].attrs.latex = "\\int_{0}^{1} x^2 dx = \\frac{1}{3}";
      }
      return next;
    });
    await client.settled();

    const exported = await core.exportMind(mindId, { format: "docx" });
    const docXml = part(unzip(exported.data), "word/document.xml");
    const paras = [...docXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((m) => m[0]);
    expect(paras).toHaveLength(4);
    expect(paras[0]?.match(/<m:oMath[\s>]/g)).toHaveLength(1);
    expect(paras[0]).toContain("always holds.");
    expect(paras[1]?.match(/<m:oMath[\s>]/g)).toHaveLength(1);
    expect(paras[2]?.match(/<m:oMath[\s>]/g)).toBeNull();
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
