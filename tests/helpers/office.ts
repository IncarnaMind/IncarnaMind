/**
 * Small Office files built in the tests, for cases the committed fixtures
 * (tests/fixtures/formats/) don't cover: huge sheets, long sections, files
 * that can't be read, and core properties of any kind (creation dates).
 * Written with the test zip helper; nothing here
 * is a real Office library.
 */
import { buildZip } from "./zip";

const escapeXml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const CONTENT_TYPES = (overrides: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides}</Types>`;

const columnName = (index: number) => {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
};

/**
 * docProps/core.xml as Office writes it, with these dates (W3CDTF) and
 * properties, if given. Its author (dc:creator) is "IncarnaMind tests"
 * unless another is given.
 */
export function corePropertiesXml(dates: {
  created?: string;
  modified?: string;
  title?: string;
  creator?: string;
  language?: string;
}): string {
  const date = (name: string, value: string | undefined) =>
    value === undefined
      ? ""
      : `<dcterms:${name} xsi:type="dcterms:W3CDTF">${escapeXml(value)}</dcterms:${name}>`;
  const text = (name: string, value: string | undefined) =>
    value === undefined ? "" : `<${name}>${escapeXml(value)}</${name}>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${text("dc:creator", dates.creator ?? "IncarnaMind tests")}${text("dc:title", dates.title)}${text("dc:language", dates.language)}${date("created", dates.created)}${date("modified", dates.modified)}</cp:coreProperties>`;
}

/** What a package holds besides its content. */
export interface PackageOptions {
  /** The core properties part as written (see `corePropertiesXml`), with the package's relationship to it. */
  coreXml?: string;
  /** Where the core properties part is, if not docProps/core.xml. */
  corePath?: string;
}

/** The package's own `_rels/.rels`, holding these relationships. */
const packageRelationships = (relationships: readonly string[]) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships.join("")}</Relationships>`;

/** The core properties part, and its relationship for the package's own `_rels/.rels`. */
function coreProperties(options: PackageOptions): {
  part: { name: string; data: string } | null;
  relationship: string | null;
} {
  if (options.coreXml === undefined) return { part: null, relationship: null };
  const path = options.corePath ?? "docProps/core.xml";
  return {
    part: { name: path, data: options.coreXml },
    relationship: `<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="${path}"/>`,
  };
}

/** The core properties part, and (for a package with no other relationships) its own `_rels/.rels`. */
const coreEntries = (options: PackageOptions) => {
  const { part, relationship } = coreProperties(options);
  return part && relationship
    ? [{ name: "_rels/.rels", data: packageRelationships([relationship]) }, part]
    : [];
};

export interface SheetInput {
  name: string;
  /** Rows from 1; numbers are stored as numbers, strings inline. */
  rows: (string | number)[][];
  /** Excel hides it from the tabs: "hidden", or "veryHidden", which only a developer can show. */
  state?: "hidden" | "veryHidden";
}

/** A sheet of an .xlsx written as XML, for the look the sheet preview reads. */
export interface RawSheet {
  name: string;
  /** What goes inside <worksheet>: <sheetViews>, <cols>, <sheetData>, <drawing>… */
  xml: string;
  /** The sheet's relationships, as <Relationship> elements. */
  rels?: string;
  state?: "hidden" | "veryHidden";
}

/**
 * An .xlsx put together from raw parts: its sheets, styles.xml, a theme, shared
 * strings and any other parts (drawings, media, charts, comments).
 */
export function xlsxPackage(input: {
  sheets: readonly RawSheet[];
  styles?: string;
  theme?: string;
  sharedStrings?: readonly string[];
  /** The sheet the workbook opens at, by its place among all sheets. */
  activeTab?: number;
  /** Whether the workbook uses Excel's 1904 date system (`<workbookPr date1904="1"/>`). */
  date1904?: boolean;
  parts?: readonly { name: string; data: string | Buffer }[];
}): Buffer {
  const ns = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
  const rel = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const relationships = (body: string) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
  const workbookRels = [
    ...input.sheets.map((_, index) =>
      rel(`rId${index + 1}`, "worksheet", `worksheets/sheet${index + 1}.xml`),
    ),
    input.styles ? rel("rIdS", "styles", "styles.xml") : "",
    input.theme ? rel("rIdT", "theme", "theme/theme1.xml") : "",
    input.sharedStrings ? rel("rIdSS", "sharedStrings", "sharedStrings.xml") : "",
  ].join("");
  const overrides = [
    ["workbook", "sheet.main"],
    ...input.sheets.map((_, index) => [`worksheets/sheet${index + 1}`, "worksheet"]),
    ...(input.styles ? [["styles", "styles"]] : []),
    ...(input.sharedStrings ? [["sharedStrings", "sharedStrings"]] : []),
  ]
    .map(
      ([part, type]) =>
        `<Override PartName="/xl/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`,
    )
    .join("");
  const workbookPr = input.date1904 ? `<workbookPr date1904="1"/>` : "";
  const view =
    input.activeTab === undefined
      ? ""
      : `<bookViews><workbookView activeTab="${input.activeTab}"/></bookViews>`;
  const entries: { name: string; data: string | Buffer }[] = [
    { name: "[Content_Types].xml", data: CONTENT_TYPES(overrides) },
    { name: "_rels/.rels", data: relationships(rel("rId1", "officeDocument", "xl/workbook.xml")) },
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook ${ns}>${workbookPr}${view}<sheets>${input.sheets
        .map(
          (sheet, index) =>
            `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}"${sheet.state ? ` state="${sheet.state}"` : ""} r:id="rId${index + 1}"/>`,
        )
        .join("")}</sheets></workbook>`,
    },
    { name: "xl/_rels/workbook.xml.rels", data: relationships(workbookRels) },
    ...input.sheets.flatMap((sheet, index) => [
      {
        name: `xl/worksheets/sheet${index + 1}.xml`,
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${ns}>${sheet.xml}</worksheet>`,
      },
      ...(sheet.rels
        ? [
            {
              name: `xl/worksheets/_rels/sheet${index + 1}.xml.rels`,
              data: relationships(sheet.rels),
            },
          ]
        : []),
    ]),
  ];
  if (input.styles) {
    entries.push({
      name: "xl/styles.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet ${ns}>${input.styles}</styleSheet>`,
    });
  }
  if (input.theme) entries.push({ name: "xl/theme/theme1.xml", data: input.theme });
  if (input.sharedStrings) {
    entries.push({
      name: "xl/sharedStrings.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst ${ns}>${input.sharedStrings.join("")}</sst>`,
    });
  }
  entries.push(...(input.parts ?? []));
  return buildZip(entries);
}

/** An .xlsx with these sheets, in order, values unformatted. */
export function xlsxOf(sheets: readonly SheetInput[], options: PackageOptions = {}): Buffer {
  const sheetXml = (sheet: SheetInput) => {
    const rows = sheet.rows
      .map((cells, index) => {
        const row = index + 1;
        const xml = cells
          .map((value, column) => {
            const ref = `${columnName(column)}${row}`;
            return typeof value === "number"
              ? `<c r="${ref}"><v>${value}</v></c>`
              : `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
          })
          .join("");
        return `<row r="${row}">${xml}</row>`;
      })
      .join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  };
  return buildZip([
    {
      name: "[Content_Types].xml",
      data: CONTENT_TYPES(
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`,
      ),
    },
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
        .map(
          (sheet, index) =>
            `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}"${sheet.state ? ` state="${sheet.state}"` : ""} r:id="rId${index + 1}"/>`,
        )
        .join("")}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map(
          (_, index) =>
            `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
        )
        .join("")}</Relationships>`,
    },
    ...sheets.map((sheet, index) => ({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      data: sheetXml(sheet),
    })),
    ...coreEntries(options),
  ]);
}

/** A comment on a paragraph of a .docx: its text, and its author, if it names one. */
export interface DocxCommentInput {
  text: string;
  author?: string;
  /**
   * Where Word marks it: a range over the paragraph's text and a reference
   * mark after it ("reference", as Word writes it), or only the range's start.
   */
  mark?: "reference" | "start";
}

/** A Word section's header and footer, each one paragraph of text; Word shows them on its every page. */
export interface DocxRunning {
  header?: string;
  footer?: string;
}

/** Parts of a .docx, by name ("word/header1.xml"), written as broken XML, as a damaged file has them. */
interface DocxDamage {
  broken?: readonly string[];
  /** Files embedded in the text, as Insert › Object keeps a workbook: under word/embeddings/. */
  embedded?: readonly { name: string; data: Buffer }[];
}

const WORD_MAIN = "application/vnd.openxmlformats-officedocument.wordprocessingml";

const EMBEDDED_CONTENT_TYPES: Readonly<Record<string, string>> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  bin: "application/vnd.openxmlformats-officedocument.oleObject",
};

const embeddedContentType = (name: string): string => {
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  return EMBEDDED_CONTENT_TYPES[ext] ?? "application/octet-stream";
};

/**
 * A .docx of these paragraphs; a heading has its level, and a paragraph may have a comment. A
 * paragraph may end a Word section with its own header and footer (`endsSection`); the last
 * section's are `options`' `header` and `footer`.
 */
export function docxOf(
  paragraphs: readonly {
    text: string;
    heading?: number;
    comment?: DocxCommentInput;
    endsSection?: DocxRunning;
  }[],
  options: PackageOptions & DocxRunning & DocxDamage = {},
): Buffer {
  const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
  const R = `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
  const comments: (DocxCommentInput & { id: number })[] = [];
  const runningParts: { name: string; id: string; tag: "hdr" | "ftr"; text: string }[] = [];
  const sectionProperties = (running: DocxRunning) => {
    const references = (["header", "footer"] as const).flatMap((kind) => {
      const text = running[kind];
      if (text === undefined) return [];
      const id = `rIdRunning${runningParts.length + 1}`;
      const name = `${kind}${runningParts.length + 1}.xml`;
      runningParts.push({ name, id, tag: kind === "header" ? "hdr" : "ftr", text });
      return [`<w:${kind}Reference w:type="default" r:id="${id}"/>`];
    });
    return `<w:sectPr>${references.join("")}</w:sectPr>`;
  };
  const body = paragraphs
    .map(({ text, heading, comment, endsSection }) => {
      const properties = `${heading ? `<w:pStyle w:val="Heading${heading}"/>` : ""}${endsSection ? sectionProperties(endsSection) : ""}`;
      const style = properties ? `<w:pPr>${properties}</w:pPr>` : "";
      const run = text ? `<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>` : "";
      if (!comment) return `<w:p>${style}${run}</w:p>`;
      const id = comments.push({ ...comment, id: comments.length }) - 1;
      const reference =
        comment.mark === "start"
          ? ""
          : `<w:commentRangeEnd w:id="${id}"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${id}"/></w:r>`;
      return `<w:p>${style}<w:commentRangeStart w:id="${id}"/>${run}${reference}</w:p>`;
    })
    .join("");
  const lastSection =
    options.header !== undefined || options.footer !== undefined ? sectionProperties(options) : "";
  const styles = [1, 2, 3]
    .map(
      (level) =>
        `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/></w:style>`,
    )
    .join("");
  const commentsXml = comments
    .map(
      ({ id, text, author }) =>
        `<w:comment w:id="${id}"${author === undefined ? "" : ` w:author="${escapeXml(author)}"`} w:date="2026-10-01T09:00:00Z"><w:p><w:r><w:annotationRef/></w:r><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p></w:comment>`,
    )
    .join("");
  const core = coreProperties(options);
  const overrides = [
    `<Override PartName="/word/document.xml" ContentType="${WORD_MAIN}.document.main+xml"/>`,
    `<Override PartName="/word/styles.xml" ContentType="${WORD_MAIN}.styles+xml"/>`,
    ...runningParts.map(
      ({ name, tag }) =>
        `<Override PartName="/word/${escapeXml(name)}" ContentType="${WORD_MAIN}.${tag === "hdr" ? "header" : "footer"}+xml"/>`,
    ),
    ...(comments.length > 0
      ? [`<Override PartName="/word/comments.xml" ContentType="${WORD_MAIN}.comments+xml"/>`]
      : []),
    ...(core.part
      ? [
          `<Override PartName="/${escapeXml(core.part.name)}" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`,
        ]
      : []),
    ...(options.embedded ?? []).map(
      ({ name }) =>
        `<Override PartName="/word/embeddings/${escapeXml(name)}" ContentType="${embeddedContentType(name)}"/>`,
    ),
  ].join("");
  return buildZip(
    [
      { name: "[Content_Types].xml", data: CONTENT_TYPES(overrides) },
      {
        name: "_rels/.rels",
        data: packageRelationships([
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>`,
          ...(core.relationship ? [core.relationship] : []),
        ]),
      },
      {
        name: "word/_rels/document.xml.rels",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${runningParts
          .map(
            ({ id, name, tag }) =>
              `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${tag === "hdr" ? "header" : "footer"}" Target="${name}"/>`,
          )
          .join("")}${
          comments.length > 0
            ? `<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>`
            : ""
        }${(options.embedded ?? [])
          .map(
            ({ name }, index) =>
              `<Relationship Id="rIdEmbedded${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/package" Target="embeddings/${name}"/>`,
          )
          .join("")}</Relationships>`,
      },
      ...(options.embedded ?? []).map(({ name, data }) => ({
        name: `word/embeddings/${name}`,
        data,
      })),
      {
        name: "word/document.xml",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W} ${R}><w:body>${body}${lastSection}</w:body></w:document>`,
      },
      ...runningParts.map(({ name, tag, text }) => ({
        name: `word/${name}`,
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:${tag} ${W}><w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p></w:${tag}>`,
      })),
      {
        name: "word/styles.xml",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W}>${styles}</w:styles>`,
      },
      ...(comments.length > 0
        ? [
            {
              name: "word/comments.xml",
              data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments ${W}>${commentsXml}</w:comments>`,
            },
          ]
        : []),
      ...(core.part ? [core.part] : []),
    ].map((entry) =>
      options.broken?.includes(entry.name)
        ? { ...entry, data: '<?xml version="1.0"?><!-- ' }
        : entry,
    ),
  );
}

/**
 * The start of an OLE compound file holding an "EncryptedPackage" stream:
 * what Office writes when a .docx, .pptx or .xlsx is saved with a password.
 */
export function encryptedOfficeFile(): Buffer {
  const header = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const name = Buffer.from("EncryptedPackage", "utf16le");
  return Buffer.concat([header, Buffer.alloc(504), name, Buffer.alloc(64)]);
}

/**
 * An OLE compound file with a directory (MS-CFB, 512-byte sectors): the streams at its top, and
 * storages each holding streams, as an object embedded in a file keeps them. Its streams are
 * empty: only what its directory names is read.
 */
export function compoundFile(top: string[], storages: Record<string, string[]> = {}): Buffer {
  const NONE = 0xffffffff;
  const END = 0xfffffffe;
  const entries: { name: string; type: number; right: number; child: number }[] = [
    { name: "Root Entry", type: 5, right: NONE, child: NONE },
  ];
  const chain = (members: { name: string; type: number; children?: string[] }[]): number => {
    let first = NONE;
    let previous: (typeof entries)[number] | null = null;
    for (const { name, type, children } of members) {
      const entry = { name, type, right: NONE, child: NONE };
      const index = entries.push(entry) - 1;
      if (children) entry.child = chain(children.map((child) => ({ name: child, type: 2 })));
      if (previous) previous.right = index;
      else first = index;
      previous = entry;
    }
    return first;
  };
  (entries[0] as (typeof entries)[number]).child = chain([
    ...top.map((name) => ({ name, type: 2 })),
    ...Object.entries(storages).map(([name, children]) => ({ name, type: 1, children })),
  ]);
  const directorySectors = Math.ceil(entries.length / 4);
  const file = Buffer.alloc(512 * (2 + directorySectors));
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(file, 0);
  file.writeUInt16LE(0x3e, 24);
  file.writeUInt16LE(3, 26);
  file.writeUInt16LE(0xfffe, 28);
  file.writeUInt16LE(9, 30);
  file.writeUInt16LE(6, 32);
  file.writeUInt32LE(1, 44);
  file.writeUInt32LE(1, 48);
  file.writeUInt32LE(0x1000, 56);
  file.writeUInt32LE(END, 60);
  file.writeUInt32LE(END, 68);
  file.writeUInt32LE(0, 76);
  for (let at = 1; at < 109; at++) file.writeUInt32LE(NONE, 76 + at * 4);
  const fat = 512;
  for (let at = 0; at < 128; at++) file.writeUInt32LE(NONE, fat + at * 4);
  file.writeUInt32LE(0xfffffffd, fat);
  for (let sector = 1; sector <= directorySectors; sector++) {
    file.writeUInt32LE(sector === directorySectors ? END : sector + 1, fat + sector * 4);
  }
  for (let index = 0; index < directorySectors * 4; index++) {
    const at = 1024 + index * 128;
    const entry = entries[index];
    file.writeUInt32LE(NONE, at + 68);
    file.writeUInt32LE(entry?.right ?? NONE, at + 72);
    file.writeUInt32LE(entry?.child ?? NONE, at + 76);
    if (!entry) continue;
    file.write(entry.name, at, "utf16le");
    file.writeUInt16LE((entry.name.length + 1) * 2, at + 64);
    file.writeUInt8(entry.type, at + 66);
    file.writeUInt8(1, at + 67);
    file.writeUInt32LE(END, at + 116);
  }
  return file;
}

/** An OLE compound file without one: a Word 97–2003 file renamed .docx. */
export function legacyOfficeFile(): Buffer {
  const header = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  return Buffer.concat([header, Buffer.alloc(504), Buffer.from("WordDocument", "utf16le")]);
}
