import { execFileSync } from "node:child_process";
import { accessSync, constants as fsConstants, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { DOMParser, type Element } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import {
  buildEverydayEditNote,
  buildEverydayFolderDocs,
  buildEverydayLargePdf,
} from "../../eval/ownAiLive/everydayFixtures";
import { hasExactFigure } from "../../eval/ownAiLive/everydayScoring";
import { TEST_DOCUMENTS } from "../../eval/ownAiLive/fixtures";
import { extractText } from "../../src/core/documents/extract";
import { resolvePart } from "../../src/core/documents/formats/zip";
import { part, unzip } from "../helpers/docx";
import { corePropertiesXml, docxOf } from "../helpers/office";

const OFFICE_DOCUMENT_REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const WORKSHEET_REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const STYLES_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";
const HEADER_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header";
const FOOTER_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer";
const COMMENTS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";
const CORE_PROPERTIES_REL =
  "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";
const WORKBOOK_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
const WORKSHEET_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
const STYLES_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml";
const WORD_MAIN_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const WORD_STYLES_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml";
const WORD_HEADER_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml";
const WORD_FOOTER_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml";
const WORD_COMMENTS_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml";
const CORE_PROPERTIES_CONTENT_TYPE = "application/vnd.openxmlformats-package.core-properties+xml";

function parseXmlStrict(xml: string, label: string): Element {
  const issues: string[] = [];
  const doc = new DOMParser({
    onError: (level, msg) => {
      issues.push(`${level}: ${msg}`);
    },
  }).parseFromString(xml, "text/xml");
  expect(issues, `XML errors in ${label}`).toEqual([]);
  if (!doc.documentElement) throw new Error(`Missing root element in ${label}`);
  return doc.documentElement;
}

function directChildren(node: Element, localName?: string): Element[] {
  const out: Element[] = [];
  for (let cur = node.firstChild; cur; cur = cur.nextSibling) {
    if (cur.nodeType !== 1) continue;
    const el = cur as Element;
    if (!localName || el.localName === localName || el.nodeName === localName) {
      out.push(el);
    }
  }
  return out;
}

function ownerPartOfRels(relsPath: string): string {
  if (relsPath === "_rels/.rels") return "";
  return relsPath.replace(/(^|\/)_rels\/([^/]+)\.rels$/, "$1$2");
}

function inspectOpcPackage(bytes: Uint8Array, label: string) {
  const parts = unzip(bytes);

  expect(parts.has("[Content_Types].xml"), `${label}: missing [Content_Types].xml`).toBe(true);
  const contentTypesRoot = parseXmlStrict(
    part(parts, "[Content_Types].xml"),
    `${label}:[Content_Types].xml`,
  );
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();
  for (const el of directChildren(contentTypesRoot)) {
    if (el.localName === "Default") {
      const ext = el.getAttribute("Extension")?.toLowerCase() ?? "";
      const ct = el.getAttribute("ContentType") ?? "";
      if (ext && ct) defaults.set(ext, ct);
    } else if (el.localName === "Override") {
      const partName = el.getAttribute("PartName") ?? "";
      const ct = el.getAttribute("ContentType") ?? "";
      if (partName && ct) overrides.set(partName, ct);
    }
  }

  for (const name of parts.keys()) {
    if (name === "[Content_Types].xml") continue;
    const dot = name.lastIndexOf(".");
    const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
    const contentType = overrides.get(`/${name}`) ?? defaults.get(ext);
    expect(contentType, `${label}: part "${name}" has no declared ContentType`).toBeTruthy();
  }

  // Every XML and .rels part in the package parses cleanly.
  for (const [name, buf] of parts) {
    if (name.endsWith(".xml") || name.endsWith(".rels")) {
      parseXmlStrict(buf.toString("utf8"), `${label}:${name}`);
    }
  }

  // Root relationships exist and point at an existing officeDocument part.
  expect(parts.has("_rels/.rels"), `${label}: missing _rels/.rels`).toBe(true);
  const rootRelsRoot = parseXmlStrict(part(parts, "_rels/.rels"), `${label}:_rels/.rels`);
  const rootRels = directChildren(rootRelsRoot, "Relationship");
  const officeDocRel = rootRels.find((rel) => rel.getAttribute("Type") === OFFICE_DOCUMENT_REL);
  expect(officeDocRel, `${label}: _rels/.rels has no officeDocument relationship`).toBeDefined();
  const officeDocTarget = resolvePart("", officeDocRel?.getAttribute("Target") ?? "");
  expect(
    parts.has(officeDocTarget),
    `${label}: root officeDocument target "${officeDocTarget}" does not exist`,
  ).toBe(true);

  // Every relationship target in every .rels part resolves to an existing part.
  const relsByPath = new Map<
    string,
    { id: string; type: string; target: string; resolved: string }[]
  >();
  for (const [name, buf] of parts) {
    if (!name.endsWith(".rels")) continue;
    const relsRoot = parseXmlStrict(buf.toString("utf8"), `${label}:${name}`);
    const owner = ownerPartOfRels(name);
    const list: { id: string; type: string; target: string; resolved: string }[] = [];
    for (const rel of directChildren(relsRoot, "Relationship")) {
      const targetMode = rel.getAttribute("TargetMode") ?? "";
      if (targetMode === "External") continue;
      const target = rel.getAttribute("Target") ?? "";
      const resolved = resolvePart(owner, target);
      expect(
        parts.has(resolved),
        `${label}: ${name} relationship target "${target}" -> "${resolved}" does not exist`,
      ).toBe(true);
      list.push({
        id: rel.getAttribute("Id") ?? "",
        type: rel.getAttribute("Type") ?? "",
        target,
        resolved,
      });
    }
    relsByPath.set(name, list);
  }

  return { parts, defaults, overrides, officeDocTarget, relsByPath };
}

function inspectWordOverrides(pkg: ReturnType<typeof inspectOpcPackage>, label: string): void {
  expect(pkg.officeDocTarget, `${label}: root officeDocument target`).toBe("word/document.xml");
  expect(
    pkg.overrides.get("/word/document.xml"),
    `${label}: missing Word main document ContentType Override`,
  ).toBe(WORD_MAIN_CONTENT_TYPE);
  expect(
    pkg.overrides.get("/word/styles.xml"),
    `${label}: missing Word styles ContentType Override`,
  ).toBe(WORD_STYLES_CONTENT_TYPE);

  const docRels = pkg.relsByPath.get("word/_rels/document.xml.rels") ?? [];
  for (const rel of docRels) {
    if (rel.type === HEADER_REL) {
      expect(
        pkg.overrides.get(`/${rel.resolved}`),
        `${label}: missing header Override for /${rel.resolved}`,
      ).toBe(WORD_HEADER_CONTENT_TYPE);
    } else if (rel.type === FOOTER_REL) {
      expect(
        pkg.overrides.get(`/${rel.resolved}`),
        `${label}: missing footer Override for /${rel.resolved}`,
      ).toBe(WORD_FOOTER_CONTENT_TYPE);
    } else if (rel.type === COMMENTS_REL) {
      expect(
        pkg.overrides.get(`/${rel.resolved}`),
        `${label}: missing comments Override for /${rel.resolved}`,
      ).toBe(WORD_COMMENTS_CONTENT_TYPE);
    }
  }
  if (pkg.parts.has("word/comments.xml")) {
    expect(
      pkg.overrides.get("/word/comments.xml"),
      `${label}: missing comments Override for /word/comments.xml`,
    ).toBe(WORD_COMMENTS_CONTENT_TYPE);
  }
  const rootRels = pkg.relsByPath.get("_rels/.rels") ?? [];
  for (const rel of rootRels) {
    if (rel.type === CORE_PROPERTIES_REL) {
      expect(
        pkg.overrides.get(`/${rel.resolved}`),
        `${label}: missing core-properties Override for /${rel.resolved}`,
      ).toBe(CORE_PROPERTIES_CONTENT_TYPE);
    }
  }
}

/** Verifies raw PDF container validity: %PDF header, parseable xref table with valid object offsets, trailer, startxref, and %%EOF. */
function inspectPdfStructure(bytes: Uint8Array, label: string): void {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  expect(text, `${label}: missing %PDF header`).toMatch(/^%PDF-\d+\.\d+\r?\n/);
  expect(text, `${label}: missing %%EOF marker`).toMatch(/%%EOF\r?\n?$/);

  const tailMatch = /startxref\r?\n(\d+)\r?\n%%EOF\r?\n?$/.exec(text);
  expect(tailMatch, `${label}: missing startxref before %%EOF`).not.toBeNull();
  const xrefOffset = Number(tailMatch?.[1] ?? -1);
  expect(xrefOffset, `${label}: invalid startxref offset`).toBeGreaterThan(0);
  expect(xrefOffset, `${label}: startxref past end of file`).toBeLessThan(text.length);

  const xrefSection = text.slice(xrefOffset);
  expect(xrefSection, `${label}: startxref does not point at xref table`).toMatch(/^xref\r?\n/);

  const lines = xrefSection.split(/\r?\n/);
  let idx = 1;
  const inUseOffsets = new Map<number, { offset: number; gen: number }>();
  let totalEntries = 0;
  while (idx < lines.length && lines[idx] !== "trailer") {
    const headerMatch = /^(\d+)\s+(\d+)$/.exec((lines[idx] ?? "").trim());
    expect(
      headerMatch,
      `${label}: malformed xref subsection header "${lines[idx]}"`,
    ).not.toBeNull();
    const firstObj = Number(headerMatch?.[1] ?? 0);
    const count = Number(headerMatch?.[2] ?? 0);
    expect(count, `${label}: xref subsection count must be positive`).toBeGreaterThan(0);
    idx += 1;
    for (let i = 0; i < count; i += 1) {
      const entryLine = lines[idx + i] ?? "";
      const entryMatch = /^(\d{10})\s+(\d{5})\s+([fn])\s*$/.exec(entryLine);
      expect(entryMatch, `${label}: malformed xref entry "${entryLine}"`).not.toBeNull();
      if (entryMatch?.[3] === "n") {
        inUseOffsets.set(firstObj + i, {
          offset: Number(entryMatch[1]),
          gen: Number(entryMatch[2]),
        });
      }
    }
    totalEntries += count;
    idx += count;
  }

  expect(lines[idx], `${label}: xref table missing trailer keyword`).toBe("trailer");
  expect(inUseOffsets.size, `${label}: xref table has no in-use objects`).toBeGreaterThan(0);
  for (const [objNum, { offset, gen }] of inUseOffsets) {
    const prefix = `${objNum} ${gen} obj`;
    expect(
      text.slice(offset, offset + prefix.length),
      `${label}: xref offset ${offset} does not point at "${prefix}"`,
    ).toBe(prefix);
  }

  const trailerBlock = lines.slice(idx + 1).join("\n");
  const sizeMatch = /\/Size\s+(\d+)/.exec(trailerBlock);
  const rootMatch = /\/Root\s+(\d+)\s+(\d+)\s+R/.exec(trailerBlock);
  expect(Number(sizeMatch?.[1]), `${label}: trailer /Size mismatch`).toBe(totalEntries);
  expect(rootMatch, `${label}: trailer missing /Root`).not.toBeNull();
  expect(
    inUseOffsets.has(Number(rootMatch?.[1] ?? -1)),
    `${label}: trailer /Root object missing from xref`,
  ).toBe(true);
}

function findTextutil(): string | null {
  if (process.platform !== "darwin") return null;
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const candidate of [...dirs.map((d) => join(d, "textutil")), "/usr/bin/textutil"]) {
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

const TEXTUTIL = findTextutil();

describe("everyday fixture package validity (#4392)", () => {
  for (const lang of ["en", "zh"] as const) {
    it(`generates valid OOXML .xlsx workbooks with root rels, worksheet Overrides, and styles (${lang})`, async () => {
      const folder = buildEverydayFolderDocs(lang);
      const workbooks = folder.documents.filter((d) => d.kind === "xlsx");
      expect(workbooks.length).toBeGreaterThan(0);

      for (const doc of workbooks) {
        const bytes = Buffer.isBuffer(doc.content) ? doc.content : Buffer.from(doc.content);
        const pkg = inspectOpcPackage(bytes, `${lang}/${doc.filename}`);
        expect(pkg.officeDocTarget).toBe("xl/workbook.xml");
        expect(pkg.overrides.get("/xl/workbook.xml")).toBe(WORKBOOK_CONTENT_TYPE);

        const wbRels = pkg.relsByPath.get("xl/_rels/workbook.xml.rels") ?? [];
        const worksheetRels = wbRels.filter((r) => r.type === WORKSHEET_REL);
        expect(worksheetRels.length).toBeGreaterThan(0);
        for (const ws of worksheetRels) {
          expect(
            pkg.overrides.get(`/${ws.resolved}`),
            `${lang}/${doc.filename}: missing worksheet ContentType Override for /${ws.resolved}`,
          ).toBe(WORKSHEET_CONTENT_TYPE);
        }

        const stylesRel = wbRels.find((r) => r.type === STYLES_REL);
        expect(stylesRel, `${lang}/${doc.filename}: missing styles relationship`).toBeDefined();
        if (stylesRel) {
          expect(pkg.overrides.get(`/${stylesRel.resolved}`)).toBe(STYLES_CONTENT_TYPE);
        }

        const wbRoot = parseXmlStrict(
          part(pkg.parts, "xl/workbook.xml"),
          `${lang}/${doc.filename}:xl/workbook.xml`,
        );
        const sheetsEl = directChildren(wbRoot, "sheets")[0];
        expect(sheetsEl).toBeDefined();
        const sheetEls = sheetsEl ? directChildren(sheetsEl, "sheet") : [];
        expect(sheetEls.length).toBe(worksheetRels.length);
        const relIds = new Set(worksheetRels.map((r) => r.id));
        for (const sheetEl of sheetEls) {
          const rid = sheetEl.getAttribute("r:id") ?? "";
          expect(relIds.has(rid), `${lang}/${doc.filename}: sheet r:id "${rid}" missing`).toBe(
            true,
          );
        }

        const extracted = await extractText("xlsx", new Uint8Array(bytes));
        const text = extracted.units.map((u) => u.text).join("\n");
        expect(hasExactFigure(text, doc.fact.figure)).toBe(true);
      }
    });

    it(`generates valid OOXML .docx packages with root rels, content types, and parseable XML (${lang})`, async () => {
      const folder = buildEverydayFolderDocs(lang);
      const wordDocs = folder.documents.filter((d) => d.kind === "docx");
      expect(wordDocs.length).toBeGreaterThan(0);

      for (const doc of wordDocs) {
        const bytes = Buffer.isBuffer(doc.content) ? doc.content : Buffer.from(doc.content);
        const pkg = inspectOpcPackage(bytes, `${lang}/${doc.filename}`);
        inspectWordOverrides(pkg, `${lang}/${doc.filename}`);

        const extracted = await extractText("docx", new Uint8Array(bytes));
        const text = extracted.units.map((u) => u.text).join("\n");
        expect(hasExactFigure(text, doc.fact.figure)).toBe(true);
      }
    });

    it(`generates valid .pdf files (header, xref, %%EOF, page count) (${lang})`, async () => {
      const large = buildEverydayLargePdf(lang);
      inspectPdfStructure(large.pdfBytes, `${lang}/${large.filename}`);
      const largeParsed = await extractText("pdf", new Uint8Array(large.pdfBytes));
      expect(largeParsed.pageCount).toBe(large.pageCount);
      expect(largeParsed.units).toHaveLength(large.pageCount);

      const folder = buildEverydayFolderDocs(lang);
      const pdfDocs = folder.documents.filter((d) => d.kind === "pdf");
      expect(pdfDocs.length).toBeGreaterThan(0);
      for (const doc of pdfDocs) {
        const bytes = Buffer.isBuffer(doc.content) ? doc.content : Buffer.from(doc.content);
        inspectPdfStructure(bytes, `${lang}/${doc.filename}`);
        const parsed = await extractText("pdf", new Uint8Array(bytes));
        expect(parsed.pageCount, `${lang}/${doc.filename}`).toBe(doc.pages);
        expect(parsed.units, `${lang}/${doc.filename}`).toHaveLength(doc.pages);
      }
    }, 60_000);

    it(`generates non-empty Markdown and text fixtures holding their planted facts (${lang})`, async () => {
      const folder = buildEverydayFolderDocs(lang);
      const markdownDocs = folder.documents.filter((d) => d.kind === "markdown");
      expect(markdownDocs.length).toBeGreaterThan(0);
      for (const doc of markdownDocs) {
        const text = Buffer.isBuffer(doc.content) ? doc.content.toString("utf8") : doc.content;
        expect(text.trim().length, `${lang}/${doc.filename} must not be empty`).toBeGreaterThan(0);
        expect(text, `${lang}/${doc.filename} contains NUL or replacement char`).not.toMatch(
          /[\0\uFFFD]/,
        );
        expect(hasExactFigure(text, doc.fact.figure), `${lang}/${doc.filename}`).toBe(true);
        const extracted = await extractText("markdown", new TextEncoder().encode(text));
        expect(extracted.units.length, `${lang}/${doc.filename} extracted units`).toBeGreaterThan(
          0,
        );
      }

      const edit = buildEverydayEditNote(lang);
      expect(edit.noteTitle.trim().length).toBeGreaterThan(0);
      expect(edit.standaloneFilename.trim().length).toBeGreaterThan(0);
      expect(edit.paragraphs.length).toBeGreaterThan(0);
      for (const [idx, para] of edit.paragraphs.entries()) {
        expect(para.trim().length, `${lang} edit paragraph ${idx + 1}`).toBeGreaterThan(0);
        expect(para).not.toMatch(/[\0\uFFFD]/);
      }
    });

    it.skipIf(!TEXTUTIL)(
      `converts every generated .docx with macOS textutil and keeps its planted fact (${lang})`,
      () => {
        if (!TEXTUTIL) return;
        const folder = buildEverydayFolderDocs(lang);
        const wordDocs = folder.documents.filter((d) => d.kind === "docx");
        expect(wordDocs.length).toBeGreaterThan(0);
        const dir = mkdtempSync(join(tmpdir(), `everyday-textutil-${lang}-`));
        try {
          for (const doc of wordDocs) {
            const filePath = join(dir, doc.filename);
            writeFileSync(filePath, doc.content);
            const txt = execFileSync(TEXTUTIL, ["-convert", "txt", "-stdout", filePath], {
              encoding: "utf8",
              timeout: 30_000,
            });
            expect(
              hasExactFigure(txt, doc.fact.figure),
              `textutil output for ${lang}/${doc.filename} missing ${doc.fact.figure}`,
            ).toBe(true);
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );
  }

  it("writes Content_Types Overrides for every optional part docxOf emits", () => {
    const bytes = docxOf(
      [
        {
          text: "First section body.",
          heading: 1,
          endsSection: { header: "Section 1 Header", footer: "Section 1 Footer" },
        },
        {
          text: "Second section body with comment.",
          comment: { text: "Reviewer note", author: "Tester" },
        },
      ],
      {
        header: "Final Header",
        footer: "Final Footer",
        coreXml: corePropertiesXml({ title: "Package Check" }),
        embedded: [{ name: "Sheet.xlsx", data: Buffer.from("placeholder") }],
      },
    );
    const pkg = inspectOpcPackage(bytes, "docxOf(full)");
    inspectWordOverrides(pkg, "docxOf(full)");
    expect(pkg.overrides.get("/word/embeddings/Sheet.xlsx")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
  });

  it("keeps built-in live profile Markdown fixture documents non-empty", () => {
    expect(TEST_DOCUMENTS.length).toBeGreaterThan(0);
    for (const doc of TEST_DOCUMENTS) {
      expect(doc.content.trim().length, `${doc.filename} must not be empty`).toBeGreaterThan(0);
    }
  });
});
