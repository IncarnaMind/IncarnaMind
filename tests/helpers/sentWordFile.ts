/**
 * Word files as offices send them, one a seed: some twenty kinds of part in random order and number
 * (numbered headings and a table of contents of them, a header that repeats one, footnotes, other
 * people's comments and tracked changes, references, text boxes, merged cells and a sum, a chart
 * with its workbook, content controls, sentences cut into many runs), in English or Chinese. Every
 * sentence holds a figure no other has, so what a file still says, and where, can be told exactly.
 */

import { unzip } from "./docx";
import { fileProperties } from "./fileProperties";
import { xlsxOf } from "./office";
import { inManner, MANNERS, type Random, type SentLanguage, sentWords } from "./sentWords";
import {
  field,
  NUMBERING,
  note,
  noteMark,
  PNG,
  paragraph,
  picture,
  run,
  STYLES,
  textBox,
  tracked,
  wordFile,
} from "./word";
import { buildZip } from "./zip";

export interface SentFile {
  bytes: Buffer;
  language: SentLanguage;
  people: readonly string[];
  /** A sentence with a figure the file doesn't hold yet. */
  sentence(): string;
  figure(): string;
}

const W15 = "http://schemas.microsoft.com/office/word/2012/wordml";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const DATE = 'w:date="2026-10-02T09:00:00Z"';

const TYPES = (extended: boolean, chart: boolean) =>
  [
    '<Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
    extended
      ? '<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/>'
      : "",
    chart
      ? '<Override PartName="/word/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>'
      : "",
    "</Types>",
  ].join("");

/** The text in several runs, cut where Word cuts it: anywhere, a spelling mark or a bookmark between. */
function cut(text: string, { next }: Random, format: Parameters<typeof run>[1] = {}): string {
  const letters = [...text];
  const pieces: string[] = [];
  while (letters.length > 0) pieces.push(letters.splice(0, 1 + Math.floor(next() * 9)).join(""));
  return pieces
    .map((piece, at) => {
      const own = run(piece, next() < 0.2 ? { ...format, b: true } : format);
      const mark = next();
      const cutRun = own.replace("<w:r>", `<w:r w:rsidR="00${(100_000 + at).toString(16)}">`);
      return mark < 0.1
        ? `<w:proofErr w:type="spellStart"/>${cutRun}<w:proofErr w:type="spellEnd"/>`
        : cutRun;
    })
    .join("");
}

export function sentWordFile(rng: Random, options?: { legacyParts?: boolean }): SentFile {
  const { next, pick } = rng;
  const { language, words, figure, sentence } = sentWords(rng);
  let ids = 100;
  const id = () => ++ids;
  const comments: string[] = [];
  const extended: string[] = [];
  const footnotes: string[] = [];
  const endnotes: string[] = [];
  const headings: { text: string; bookmark: string }[] = [];
  let chart: number[] | null = null;
  let pictures = 0;
  let hasAuthorless = false;
  const authorAttr = (who: string | null) => (who === null ? "" : `w:author="${who}" `);
  const pickWordAuthor = (): string | null => {
    const r = next();
    if (r < 0.25) {
      hasAuthorless = true;
      return "";
    }
    if (r < 0.45) {
      hasAuthorless = true;
      return null;
    }
    return pick(words.people);
  };
  const delRun = (who: string | null, val: string) =>
    `<w:del w:id="${id()}" ${authorAttr(who)}${DATE}><w:r><w:delText xml:space="preserve">${val}</w:delText></w:r></w:del>`;

  const text = (inside = sentence()) => (next() < 0.4 ? cut(inside, rng) : run(inside));
  const comment = (parent: string | null) => {
    const own = id();
    const paraId = (0x2a000000 + own).toString(16).toUpperCase();
    const who = pick(words.people);
    comments.push(
      `<w:comment w:id="${own}" w:author="${who}" ${DATE} w:initials="K"><w:p w14:paraId="${paraId}"><w:r><w:annotationRef/></w:r>${run(`${pick(words.comments)} ${figure()}`)}</w:p></w:comment>`,
    );
    extended.push(
      `<w15:commentEx w15:paraId="${paraId}"${parent ? ` w15:paraIdParent="${parent}"` : ""} w15:done="0"/>`,
    );
    return { own, paraId };
  };
  const start = (own: number) => `<w:commentRangeStart w:id="${own}"/>`;
  const end = (own: number) =>
    `<w:commentRangeEnd w:id="${own}"/><w:r><w:commentReference w:id="${own}"/></w:r>`;
  const wholeChange = (kind: "ins" | "del") => {
    if (!options?.legacyParts && kind === "del") {
      const who = pick(words.people);
      return `<w:p><w:pPr><w:rPr><w:del w:id="${id()}" w:author="${who}" ${DATE}/></w:rPr></w:pPr>${tracked("del", id(), who, `${sentence()} ${figure()}`)}</w:p>`;
    }
    return `<w:p><w:pPr><w:rPr><w:${kind} w:id="${id()}" w:author="${pick(words.people)}" ${DATE}/></w:rPr></w:pPr>${tracked(kind, id(), pick(words.people), sentence())}</w:p>`;
  };

  const parts: Record<string, () => string> = {
    plain: () => paragraph(text()),
    two: () => paragraph(text() + text()),
    heading: () => {
      const inside = `${pick(words.headings)} ${figure()}`;
      const bookmark = `_Ref${id()}`;
      const numbered = next() < 0.6;
      headings.push({ text: inside, bookmark });
      const own = id();
      return paragraph(
        `<w:bookmarkStart w:id="${own}" w:name="${bookmark}"/>${run(inside)}<w:bookmarkEnd w:id="${own}"/>`,
        { style: `Heading${1 + Math.floor(next() * 2)}`, ...(numbered && { numId: 2 }) },
      );
    },
    list: () =>
      [0, 1, 0].map((ilvl) => paragraph(text(), { numId: pick([1, 2]), ilvl: ilvl && 1 })).join(""),
    comment: () => {
      const root = comment(null);
      const reply = next() < 0.4 ? comment(root.paraId) : null;
      const inside = `${start(root.own)}${reply ? start(reply.own) : ""}${text()}${end(root.own)}${reply ? end(reply.own) : ""}`;
      return paragraph(next() < 0.5 ? inside + text() : text() + inside);
    },
    commentOverTwo: () => {
      const { own } = comment(null);
      return paragraph(text() + start(own) + text()) + paragraph(text() + end(own) + text());
    },
    replaced: () => {
      const who = pick(words.people);
      return paragraph(
        `${text()}${tracked("del", id(), who, figure())}${tracked("ins", id(), who, figure())}${text()}`,
      );
    },
    added: () => paragraph(text() + tracked("ins", id(), pick(words.people), sentence())),
    paragraphAdded: () => wholeChange("ins"),
    paragraphRemoved: () => wholeChange("del"),
    reformatted: () =>
      paragraph(
        `<w:r><w:rPr><w:i/><w:rPrChange w:id="${id()}" w:author="${pick(words.people)}" ${DATE}><w:rPr/></w:rPrChange></w:rPr><w:t>${sentence()}</w:t></w:r>`,
      ),
    footnote: () => {
      const own = footnotes.length + 2;
      footnotes.push(note("footnote", own, [sentence()]));
      return paragraph(text() + noteMark("footnote", own) + text());
    },
    endnote: () => {
      const own = endnotes.length + 2;
      endnotes.push(note("endnote", own, [sentence()]));
      return paragraph(text() + noteMark("endnote", own));
    },
    reference: () => {
      const target = headings.length > 0 ? pick(headings) : null;
      return target
        ? paragraph(`${run(words.see)}${field(`REF ${target.bookmark} \\h`, target.text)}${text()}`)
        : paragraph(text());
    },
    link: () =>
      paragraph(
        `${text()}<w:hyperlink r:id="rIdLink">${run(figure(), { u: true })}</w:hyperlink>${text()}`,
      ),
    table: () => {
      const cell = (inside: string, tcPr = "") =>
        `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>${paragraph(inside)}</w:tc>`;
      const row = (cells: string) => `<w:tr>${cells}</w:tr>`;
      const values = [figure(), figure(), figure()];
      const sum = values.reduce((total, each) => total + Number(each.replace(",", "")), 0);
      const summed = next() < 0.5;
      const merged = next() < 0.5;
      const wide = (inside: string) =>
        merged ? cell(inside, '<w:gridSpan w:val="2"/>') : cell(inside) + cell("");
      const manner = pick(MANNERS);
      const total = inManner(manner, sum.toLocaleString("en-US"));
      return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[
        row(wide(text()) + cell(run(figure()))),
        ...values.map((value, at) =>
          row(
            cell(
              at === 0 || !merged ? run(figure()) : "",
              merged ? `<w:vMerge${at === 0 ? ' w:val="restart"' : ""}/>` : "",
            ) +
              cell(run(pick(words.subjects))) +
              cell(run(inManner(manner, value))),
          ),
        ),
        row(wide(run(words.total)) + cell(summed ? field("=SUM(ABOVE)", total) : run(total))),
      ].join("")}</w:tbl>`;
    },
    textBox: () => paragraph(textBox([sentence()]).replace('id="2"', `id="${id()}"`) + text()),
    picture: () => {
      pictures++;
      return paragraph(picture("rIdPicture", sentence()).replaceAll('id="1"', `id="${id()}"`));
    },
    chart: () => {
      if (chart) return paragraph(text());
      chart = [figure(), figure()].map((each) => Number(each.replace(",", "")));
      return `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="3000000" cy="2000000"/><wp:docPr id="${id()}" name="Chart"/><a:graphic><a:graphicData uri="${CHART}"><c:chart xmlns:c="${CHART}" r:id="rIdChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    },
    control: () =>
      `<w:p>${text()}<w:sdt><w:sdtPr><w:alias w:val="Amount"/><w:id w:val="${id()}"/><w:text/></w:sdtPr><w:sdtContent>${run(figure())}</w:sdtContent></w:sdt>${text()}</w:p>`,
    blockControl: () =>
      `<w:sdt><w:sdtPr><w:alias w:val="Clause"/><w:id w:val="${id()}"/></w:sdtPr><w:sdtContent>${paragraph(text())}${paragraph(text())}</w:sdtContent></w:sdt>`,
    caption: () =>
      paragraph(`${run("Table ")}${field("SEQ Table \\* ARABIC", "1")}${run(` ${sentence()}`)}`),
    breaks: () =>
      paragraph(
        `${text()}<w:r><w:br/></w:r>${text()}<w:r><w:tab/></w:r>${text()}<w:r><w:br w:type="page"/></w:r>`,
      ),
    section: () =>
      `<w:p><w:pPr><w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr></w:pPr>${text()}</w:p>`,
    equation: () => paragraph(`<m:oMath><m:r><m:t>x=${figure()}</m:t></m:r></m:oMath>${text()}`),
    empty: () => "<w:p/>",
    ...(options?.legacyParts
      ? {}
      : {
          tableRemovedRow: () => {
            const who = pickWordAuthor();
            const other = words.people.find((each) => each !== who) ?? words.people[0] ?? "Bob";
            const cell = (inside: string, tcPr = "") =>
              `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>${paragraph(inside)}</w:tc>`;
            const row = (cells: string, trPr = "") => `<w:tr>${trPr}${cells}</w:tr>`;
            const vmerge = next() < 0.5;
            const delBody = next() < 0.5;
            const nestedOther = other !== who && next() < 0.5;
            const delCell = (val: string, bold = false) =>
              delBody ? delRun(who, val) : run(val, bold ? { b: true } : {});
            const thirdCell = nestedOther
              ? `${delCell(`${pick(words.subjects)} ${figure()} `)}${tracked(next() < 0.5 ? "ins" : "del", id(), other, `${pick(words.subjects)} ${figure()} `)}${delCell(figure())}`
              : delCell(`${figure()} ${figure()}`, true);
            return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[
              row(
                cell(run(pick(words.headings))) +
                  cell(run(pick(words.subjects))) +
                  cell(run(figure())),
              ),
              row(
                cell(run(pick(words.subjects)), vmerge ? '<w:vMerge w:val="restart"/>' : "") +
                  cell(run(pick(words.subjects))) +
                  cell(run(figure())),
              ),
              row(
                cell(vmerge ? "" : delCell(pick(words.subjects)), vmerge ? "<w:vMerge/>" : "") +
                  cell(delCell(pick(words.subjects))) +
                  cell(thirdCell),
                `<w:trPr><w:del w:id="${id()}" ${authorAttr(who)}${DATE}/></w:trPr>`,
              ),
              row(
                cell(vmerge ? "" : run(pick(words.subjects)), vmerge ? "<w:vMerge/>" : "") +
                  cell(run(pick(words.subjects))) +
                  cell(run(figure())),
              ),
            ].join("")}</w:tbl>`;
          },
          tableInsertedRow: () => {
            const who = pick(words.people);
            const other = words.people.find((each) => each !== who) ?? who;
            const cell = (inside: string, tcPr = "") =>
              `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>${paragraph(inside)}</w:tc>`;
            const row = (cells: string, trPr = "") => `<w:tr>${trPr}${cells}</w:tr>`;
            const secondCell =
              other !== who
                ? `${tracked("ins", id(), who, `${figure()} ${figure()} `)}${tracked("del", id(), other, `${pick(words.subjects)} ${figure()} `)}${tracked("ins", id(), who, figure())}`
                : tracked("ins", id(), who, figure());
            return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[
              row(cell(run(pick(words.headings))) + cell(run(figure()))),
              row(
                cell(tracked("ins", id(), who, pick(words.subjects))) + cell(secondCell),
                `<w:trPr><w:ins w:id="${id()}" w:author="${who}" ${DATE}/></w:trPr>`,
              ),
              row(cell(run(pick(words.subjects))) + cell(run(figure()))),
            ].join("")}</w:tbl>`;
          },
          tableTrackedColumn: () => {
            const who = pick(words.people);
            const isDel = next() < 0.6;
            const tag = isDel ? "w:cellDel" : "w:cellIns";
            const runKind = isDel ? "del" : "ins";
            const cell = (inside: string, tcPr = "") =>
              `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>${paragraph(inside)}</w:tc>`;
            const row = (cells: string) => `<w:tr>${cells}</w:tr>`;
            const trackedCol = (val: string) =>
              cell(
                tracked(runKind, id(), who, val),
                `<${tag} w:id="${id()}" w:author="${who}" ${DATE}/>`,
              );
            return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[
              row(cell(run(pick(words.headings))) + cell(run(figure())) + trackedCol(figure())),
              row(cell(run(pick(words.subjects))) + cell(run(figure())) + trackedCol(figure())),
              row(cell(run(pick(words.subjects))) + cell(run(figure())) + trackedCol(figure())),
            ].join("")}</w:tbl>`;
          },
          tableWholeRemoved: () => {
            const who = pickWordAuthor();
            const cell = (inside: string) =>
              `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${paragraph(inside)}</w:tc>`;
            const row = (cells: string) =>
              `<w:tr><w:trPr><w:del w:id="${id()}" ${authorAttr(who)}${DATE}/></w:trPr>${cells}</w:tr>`;
            return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[
              row(cell(delRun(who, pick(words.headings))) + cell(delRun(who, figure()))),
              row(
                cell(delRun(who, pick(words.subjects))) +
                  cell(delRun(who, `${figure()} ${figure()}`)),
              ),
            ].join("")}</w:tbl>`;
          },
          tableVMergeTracked: () => {
            const who = pick(words.people);
            const cell = (inside: string, tcPr = "") =>
              `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>${paragraph(inside)}</w:tc>`;
            const row = (cells: string) => `<w:tr>${cells}</w:tr>`;
            const contChange =
              next() < 0.5
                ? cell(tracked("ins", id(), who, pick(words.subjects)), "<w:vMerge/>")
                : cell(
                    "",
                    `<w:vMerge/><w:cellMerge w:id="${id()}" w:author="${who}" ${DATE} w:vMerge="cont"/>`,
                  );
            return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[
              row(cell(run(pick(words.headings)), '<w:gridSpan w:val="2"/>') + cell(run(figure()))),
              row(
                cell(run(pick(words.subjects)), '<w:vMerge w:val="restart"/>') +
                  cell(run(pick(words.subjects))) +
                  cell(run(figure())),
              ),
              row(contChange + cell(run(pick(words.subjects))) + cell(run(figure()))),
            ].join("")}</w:tbl>`;
          },
        }),
  };

  const title = `${pick(words.headings)} ${figure()}`;
  const kinds = Object.keys(parts);
  const body = Array.from({ length: 4 + Math.floor(next() * 12) }, () =>
    (parts[pick(kinds)] as () => string)(),
  );
  const contents = headings
    .map(({ text: inside }, at) => {
      const begin =
        at === 0
          ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'
          : "";
      const last = at === headings.length - 1 ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : "";
      return `<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>${begin}${run(inside)}<w:r><w:tab/></w:r>${run("1")}${last}</w:p>`;
    })
    .join("");
  const first = headings[0]?.text ?? title;
  const repeats = next() < 0.6;
  const chartValues = chart as number[] | null;
  const { parts: properties, relationships } = fileProperties(title, [
    title,
    ...headings.map((each) => each.text),
  ]);
  const points = (chartValues ?? [])
    .map((value, idx) => `<c:pt idx="${idx}"><c:v>${value}</c:v></c:pt>`)
    .join("");
  const bytes = wordFile({
    styles: `${STYLES}<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/></w:style>`,
    numbering: NUMBERING,
    body: paragraph(title, { style: "Title" }) + (next() < 0.5 ? contents : "") + body.join(""),
    ...(comments.length > 0 && { comments: comments.join("") }),
    ...(footnotes.length > 0 && { footnotes: footnotes.join("") }),
    ...(endnotes.length > 0 && { endnotes: endnotes.join("") }),
    settings: next() < 0.3 ? "<w:trackRevisions/>" : "",
    ...(repeats && {
      headers: {
        rIdH1: paragraph(run(sentence())) + paragraph(field('STYLEREF "heading 1"', first)),
      },
      footers: { rIdF1: paragraph(`${run(title)}${field("PAGE", "1")}`) },
      sectPr:
        '<w:headerReference w:type="default" r:id="rIdH1"/><w:footerReference w:type="default" r:id="rIdF1"/><w:pgSz w:w="11906" w:h="16838"/>',
    }),
    ...(pictures > 0 && { media: { rIdPicture: { name: "media/image1.png", data: PNG } } }),
    rels: [
      `<Relationship Id="rIdLink" Type="${OFFICE}/hyperlink" Target="https://example.com/report" TargetMode="External"/>`,
      extended.length > 0
        ? '<Relationship Id="rIdExtended" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>'
        : "",
      chartValues
        ? `<Relationship Id="rIdChart" Type="${OFFICE}/chart" Target="charts/chart1.xml"/>`
        : "",
    ].join(""),
    packageRels: relationships,
    parts: [
      ...properties,
      ...(extended.length > 0
        ? [
            {
              name: "word/commentsExtended.xml",
              data: `<w15:commentsEx xmlns:w15="${W15}">${extended.join("")}</w15:commentsEx>`,
            },
          ]
        : []),
      ...(chartValues
        ? [
            {
              name: "word/charts/chart1.xml",
              data: `<c:chartSpace xmlns:c="${CHART}" xmlns:r="${OFFICE}"><c:chart><c:plotArea><c:barChart><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numRef><c:f>Data!$A$1:$A$2</c:f><c:numCache><c:formatCode>#,##0</c:formatCode><c:ptCount val="2"/>${points}</c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart><c:externalData r:id="rId1"/></c:chartSpace>`,
            },
            {
              name: "word/charts/_rels/chart1.xml.rels",
              data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${OFFICE}/package" Target="../embeddings/Data.xlsx"/></Relationships>`,
            },
            {
              name: "word/embeddings/Data.xlsx",
              data: xlsxOf([{ name: "Data", rows: chartValues.map((value) => [value]) }]),
            },
          ]
        : []),
    ],
  });
  const typed = [...unzip(bytes)].map(([name, data]) => ({
    name,
    data:
      name === "[Content_Types].xml"
        ? data
            .toString("utf8")
            .replace("</Types>", TYPES(extended.length > 0, chartValues !== null))
        : data,
  }));
  return {
    bytes: buildZip(typed),
    language,
    people: hasAuthorless ? [...words.people, ""] : words.people,
    sentence,
    figure,
  };
}
