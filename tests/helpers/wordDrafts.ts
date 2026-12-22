/**
 * Random pairs of drafts of one Word file, the same for a seed on every machine: Blocks of every
 * kind a Word import makes, then the edits people make to them.
 */
import type { random } from "./random";
import {
  escapeXml,
  field,
  NUMBERING,
  note,
  noteMark,
  PNG,
  paragraph,
  picture,
  run,
  table,
  textBox,
  wordFile,
} from "./word";

type Random = ReturnType<typeof random>;

interface Piece {
  kind:
    | "text"
    | "note"
    | "endnote"
    | "math"
    | "field"
    | "picture"
    | "break"
    | "tab"
    | "link"
    | "bookmark"
    | "box";
  text: string;
  bold?: boolean;
  italic?: boolean;
}

interface Cell {
  paragraphs: Piece[][];
  /** How many columns it takes. */
  across?: number;
  /** "restart" starts a cell merged down, "continue" is under one. */
  down?: "restart" | "continue";
}

type Line = {
  kind: "line";
  style?: "Title" | "Heading1" | "Heading2" | "Heading3";
  list?: { id: 1 | 2; level: 0 | 1 };
  pieces: Piece[];
};

type Part =
  | Line
  | { kind: "table"; rows: Cell[][] }
  | { kind: "math"; text: string }
  | { kind: "control"; lines: Line[] }
  | { kind: "pageBreak" }
  | { kind: "sectionBreak" };

const WORDS =
  "agreement borrower lender shall deliver audited accounts within ninety days notice of each year the a and rent property term payment under clause liable costs written consent party reasonable date 借款人 应当 提交 报表".split(
    " ",
  );

const MATH = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const OTHER_PNG = Buffer.concat([PNG, Buffer.from([0])]);

const upTo = (r: Random, most: number) => 1 + Math.floor(r.next() * most);
const sentence = (r: Random, most = 14): string =>
  `${Array.from({ length: upTo(r, most) + 1 }, () => r.pick(WORDS)).join(" ")}. `;

function piece(r: Random): Piece {
  const kind = r.pick([
    "text",
    "text",
    "text",
    "note",
    "endnote",
    "math",
    "field",
    "picture",
    "break",
    "tab",
    "link",
    "bookmark",
    "box",
  ] as const);
  const made: Piece = { kind, text: sentence(r, 6) };
  if (kind === "text" && r.next() < 0.5) made[r.pick(["bold", "italic"] as const)] = true;
  return made;
}

function pieces(r: Random): Piece[] {
  const made: Piece[] = [{ kind: "text", text: sentence(r) }];
  while (r.next() < 0.4) made.push(piece(r), { kind: "text", text: sentence(r) });
  return made;
}

const line = (r: Random): Line => ({ kind: "line", pieces: pieces(r) });

const cell = (r: Random): Cell => ({
  paragraphs: Array.from({ length: r.next() < 0.2 ? 2 : 1 }, () =>
    r.next() < 0.1 ? [] : r.next() < 0.2 ? pieces(r) : [{ kind: "text", text: sentence(r, 4) }],
  ),
});

function grid(r: Random): Cell[][] {
  const columns = upTo(r, 3) + 1;
  const rows = Array.from({ length: upTo(r, 3) + 1 }, () =>
    Array.from({ length: columns }, () => cell(r)),
  );
  const merged = r.pick(["across", "down", "none", "none"] as const);
  if (merged === "across") mergeAcross(rows[rows.length - 1] as Cell[]);
  if (merged === "down") mergeDown(rows);
  return rows;
}

function mergeAcross(row: Cell[]): void {
  if (row.length < 2 || row.some(({ across, down }) => across || down)) return;
  row.splice(0, 2, { ...(row[0] as Cell), across: 2 });
}

function mergeDown(rows: Cell[][]): void {
  const [first, second] = [rows[0]?.[0], rows[1]?.[0]];
  if (!first || !second || first.across || second.across || first.down) return;
  first.down = "restart";
  second.down = "continue";
  second.paragraphs = [[]];
}

function parts(r: Random): Part[] {
  const kind = r.pick([
    "line",
    "line",
    "line",
    "line",
    "heading",
    "list",
    "list",
    "table",
    "table",
    "math",
    "picture",
    "control",
    "empty",
    "pageBreak",
    "sectionBreak",
  ] as const);
  switch (kind) {
    case "heading":
      return [
        {
          kind: "line",
          style: r.pick(["Title", "Heading1", "Heading2", "Heading3"] as const),
          pieces: [{ kind: "text", text: sentence(r, 4) }],
        },
      ];
    case "list": {
      const id = r.pick([1, 2] as const);
      return Array.from({ length: upTo(r, 4) }, (_, at) => ({
        ...line(r),
        list: { id, level: at > 0 && r.next() < 0.3 ? (1 as const) : (0 as const) },
      }));
    }
    case "table":
      return [{ kind: "table", rows: grid(r) }];
    case "math":
      return [{ kind: "math", text: r.pick(["a+b", "x-y", "c=d"]) }];
    case "picture":
      return [{ kind: "line", pieces: [{ kind: "picture", text: sentence(r, 2) }] }];
    case "control":
      return [{ kind: "control", lines: Array.from({ length: upTo(r, 2) }, () => line(r)) }];
    case "empty":
      return [{ kind: "line", pieces: [] }];
    case "pageBreak":
    case "sectionBreak":
      return [{ kind }];
    default:
      return [line(r)];
  }
}

function linesIn(part: Part): Piece[][] {
  switch (part.kind) {
    case "line":
      return [part.pieces];
    case "control":
      return part.lines.map((each) => each.pieces);
    case "table":
      return part.rows.flatMap((row) =>
        row.filter((each) => each.down !== "continue").flatMap((each) => each.paragraphs),
      );
    default:
      return [];
  }
}

function changeWords(r: Random, held: Piece[]): void {
  const texts = held.filter((each) => each.text);
  if (texts.length === 0) {
    held.push({ kind: "text", text: sentence(r) });
    return;
  }
  const chosen = r.pick(texts);
  const words = chosen.text.trim().split(" ");
  const at = Math.floor(r.next() * words.length);
  words.splice(at, r.pick([0, 1, 1, 2]), ...(r.next() < 0.75 ? [r.pick(WORDS)] : []));
  chosen.text = `${words.join(" ")} `;
}

function changePieces(r: Random, held: Piece[]): void {
  const at = Math.floor(r.next() * held.length);
  const chosen = held[at];
  const how = r.next();
  if (how < 0.35 || !chosen) held.splice(at, 0, piece(r));
  else if (how < 0.6) held.splice(at, 1);
  else if (chosen.kind === "text") chosen[r.pick(["bold", "italic"] as const)] = r.next() < 0.7;
  else held[at] = { ...piece(r), text: chosen.text };
}

function changeTable(r: Random, rows: Cell[][]): void {
  const at = Math.floor(r.next() * rows.length);
  const plain = rows.every((row) => row.every(({ across, down }) => !across && !down));
  const columns = rows[0]?.length ?? 0;
  const how = r.pick([
    "addRow",
    "removeRow",
    "addColumn",
    "removeColumn",
    "across",
    "down",
  ] as const);
  if (how === "across") mergeAcross(rows[at] as Cell[]);
  else if (how === "down") mergeDown(rows);
  else if (!plain) return;
  else if (how === "addRow")
    rows.splice(
      at,
      0,
      Array.from({ length: columns }, () => cell(r)),
    );
  else if (how === "removeRow" && rows.length > 1) rows.splice(at, 1);
  else if (how === "addColumn") for (const row of rows) row.push(cell(r));
  else if (how === "removeColumn" && columns > 1) for (const row of rows) row.splice(0, 1);
}

/** One edit to a draft, as a person makes it. Returns what it was. */
function edit(r: Random, draft: Part[]): string {
  const at = Math.floor(r.next() * draft.length);
  const part = draft[at] as Part;
  const how = r.pick([
    "words",
    "words",
    "words",
    "words",
    "pieces",
    "pieces",
    "table",
    "add",
    "remove",
    "style",
    "split",
    "join",
    "move",
    "copy",
  ] as const);
  const lines = linesIn(part);
  switch (how) {
    case "words":
      if (lines.length > 0) changeWords(r, r.pick(lines));
      break;
    case "pieces":
      if (lines.length > 0) changePieces(r, r.pick(lines));
      break;
    case "table":
      if (part.kind === "table") changeTable(r, part.rows);
      break;
    case "add":
      draft.splice(at, 0, ...parts(r));
      break;
    case "remove":
      if (draft.length > 1) draft.splice(at, 1);
      break;
    case "style":
      if (part.kind !== "line") break;
      if (part.list) part.list = { id: r.pick([1, 2] as const), level: r.pick([0, 1] as const) };
      else part.style = part.style ? undefined : r.pick(["Heading1", "Heading2"] as const);
      break;
    case "split":
      if (part.kind === "line" && part.pieces.length > 1)
        draft.splice(at + 1, 0, { ...part, pieces: part.pieces.splice(1) });
      break;
    case "join": {
      const next = draft[at + 1];
      if (part.kind === "line" && next?.kind === "line") {
        part.pieces.push(...next.pieces);
        draft.splice(at + 1, 1);
      }
      break;
    }
    case "move":
      draft.splice(Math.floor(r.next() * draft.length), 0, ...draft.splice(at, 1));
      break;
    case "copy":
      draft.splice(at, 0, structuredClone(part));
      break;
  }
  return how;
}

function written(draft: readonly Part[], pictureData: Buffer): Buffer {
  const notes = { footnote: [] as string[], endnote: [] as string[] };
  let bookmarks = 0;
  const pieceXml = ({ kind, text, bold, italic }: Piece): string => {
    switch (kind) {
      case "note":
      case "endnote": {
        const of = kind === "note" ? "footnote" : "endnote";
        const id = notes[of].length + 1;
        notes[of].push(note(of, id, [text]));
        return noteMark(of, id);
      }
      case "math":
        return `<m:oMath ${MATH}><m:r><m:t>${escapeXml(text)}</m:t></m:r></m:oMath>`;
      case "field":
        return field("REF clause", text);
      case "picture":
        return picture("rIdPicture", text);
      case "break":
        return "<w:r><w:br/></w:r>";
      case "tab":
        return "<w:r><w:tab/></w:r>";
      case "link":
        return `<w:hyperlink r:id="rIdLink">${run(text)}</w:hyperlink>`;
      case "bookmark": {
        bookmarks += 1;
        return `<w:bookmarkStart w:id="${bookmarks}" w:name="mark${bookmarks}"/>${run(text)}<w:bookmarkEnd w:id="${bookmarks}"/>`;
      }
      case "box":
        return textBox([text]);
      default:
        return run(text, { b: bold, i: italic });
    }
  };
  const lineXml = ({ pieces: held, style, list }: Line): string =>
    paragraph(held.map(pieceXml).join(""), { style, numId: list?.id, ilvl: list?.level });
  const cellXml = ({ paragraphs, across, down }: Cell): string => {
    const merged = down ? `<w:vMerge${down === "restart" ? ' w:val="restart"' : ""}/>` : "";
    return `<w:tcPr>${across ? `<w:gridSpan w:val="${across}"/>` : ""}${merged}</w:tcPr>${paragraphs
      .map((held) => lineXml({ kind: "line", pieces: held }))
      .join("")}`;
  };
  const partXml = (part: Part): string => {
    switch (part.kind) {
      case "line":
        return lineXml(part);
      case "table":
        return table(
          part.rows.map((row) => row.map(cellXml)),
          Math.max(
            ...part.rows.map((row) => row.reduce((sum, { across }) => sum + (across ?? 1), 0)),
          ),
        );
      case "math":
        return `<w:p><m:oMathPara ${MATH}><m:oMath><m:r><m:t>${part.text}</m:t></m:r></m:oMath></m:oMathPara></w:p>`;
      case "control":
        return `<w:sdt><w:sdtPr><w:alias w:val="Clause"/></w:sdtPr><w:sdtContent>${part.lines.map(lineXml).join("")}</w:sdtContent></w:sdt>`;
      case "pageBreak":
        return paragraph('<w:r><w:br w:type="page"/></w:r>');
      case "sectionBreak":
        return paragraph("", { sectPr: '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>' });
    }
  };
  const body = draft.map(partXml).join("");
  return wordFile({
    body,
    numbering: NUMBERING,
    ...(notes.footnote.length > 0 && { footnotes: notes.footnote.join("") }),
    ...(notes.endnote.length > 0 && { endnotes: notes.endnote.join("") }),
    rels: `<Relationship Id="rIdLink" Type="${REL}/hyperlink" Target="https://example.com/terms" TargetMode="External"/>`,
    media: { rIdPicture: { name: "media/image1.png", data: pictureData } },
  });
}

/** Two drafts of a Word file, and the kinds of edits between them. */
export function randomDrafts(r: Random): { one: Buffer; two: Buffer; edits: string[] } {
  const first: Part[] = Array.from({ length: upTo(r, 7) }, () => parts(r)).flat();
  const second = structuredClone(first);
  const edits = Array.from({ length: upTo(r, 4) }, () => edit(r, second));
  const otherPicture = r.next() < 0.1;
  if (otherPicture) edits.push("picture");
  return { one: written(first, PNG), two: written(second, otherPicture ? OTHER_PNG : PNG), edits };
}
