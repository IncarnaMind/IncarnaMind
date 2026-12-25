/**
 * Decks as offices send them, one a seed: titles, bullets cut into runs, links and fields, a box in
 * a scaled group, a box an older PowerPoint draws from its own copy, merged cells, a chart with a
 * total its workbook works out, speaker notes, a hidden slide and
 * other people's comments, in English or Chinese.
 */
import { unzip } from "./docx";
import { fileProperties } from "./fileProperties";
import { xlsxPackage } from "./office";
import { pptxOf, rel, type SlideInput, sp, txBody, xfrm } from "./pptx";
import { type Random, type SentLanguage, sentWords } from "./sentWords";
import { escapeXml, PNG } from "./word";
import { buildZip, type ZipInput } from "./zip";

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${OFFICE}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const SLIDES = "application/vnd.openxmlformats-officedocument.presentationml";

export interface SentDeck {
  bytes: Buffer;
  language: SentLanguage;
  figure(): string;
  sentence(): string;
}

const frame = (id: number, name: string, uri: string, inside: string) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${name}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="2400000"/><a:ext cx="6000000" cy="1800000"/></p:xfrm><a:graphic><a:graphicData uri="${uri}">${inside}</a:graphicData></a:graphic></p:graphicFrame>`;

/** A chart of two columns and their total, and the workbook whose formulas work the total out. */
function chartParts(at: number, rows: readonly (readonly [number, number])[], title: string) {
  const column = (index: number) => rows.map((row) => (index < 2 ? row[index] : row[0] + row[1]));
  const letters = ["B", "C", "D"];
  const names = ["North", "South", "Total"];
  const last = rows.length + 1;
  const text = (ref: string, value: string) =>
    `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const sum = (index: number) => column(index).reduce<number>((all, each) => all + (each ?? 0), 0);
  const sheet = `<cols><col min="5" max="5" hidden="1"/></cols><sheetData><row r="1">${names.map((name, index) => text(`${letters[index]}1`, name)).join("")}</row>${rows
    .map(
      ([north, south], index) =>
        `<row r="${index + 2}">${text(`A${index + 2}`, `Q${index + 1}`)}<c r="B${index + 2}" s="0"><v>${north}</v></c><c r="C${index + 2}"><v>${south}</v></c><c r="D${index + 2}"><f>B${index + 2}+C${index + 2}</f><v>${north + south}</v></c></row>`,
    )
    .join(
      "",
    )}<row r="${last + 1}" hidden="1">${letters.map((letter, index) => `<c r="${letter}${last + 1}"><f>SUM(${letter}2:${letter}${last})</f><v>${sum(index)}</v></c>`).join("")}</row></sheetData>`;
  const series = names
    .map(
      (name, index) =>
        `<c:ser><c:idx val="${index}"/><c:order val="${index}"/><c:tx><c:strRef><c:f>Data!$${letters[index]}$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${name}</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:f>Data!$A$2:$A$${last}</c:f><c:strCache><c:ptCount val="${rows.length}"/>${rows.map((_, idx) => `<c:pt idx="${idx}"><c:v>Q${idx + 1}</c:v></c:pt>`).join("")}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$${letters[index]}$2:$${letters[index]}$${last}</c:f><c:numCache><c:formatCode>#,##0</c:formatCode><c:ptCount val="${rows.length}"/>${column(
          index,
        )
          .map((value, idx) => `<c:pt idx="${idx}"><c:v>${value}</c:v></c:pt>`)
          .join("")}</c:numCache></c:numRef></c:val></c:ser>`,
    )
    .join("");
  const parts: ZipInput[] = [
    {
      name: `ppt/charts/chart${at}.xml`,
      data: `${HEAD}<c:chartSpace xmlns:c="${CHART}" ${NS}><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart>${series}</c:barChart></c:plotArea></c:chart><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`,
    },
    {
      name: `ppt/charts/_rels/chart${at}.xml.rels`,
      data: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", "package", `../embeddings/Data${at}.xlsx`)}</Relationships>`,
    },
    {
      name: `ppt/embeddings/Data${at}.xlsx`,
      data: xlsxPackage({
        sheets: [
          { name: "Data", xml: sheet },
          {
            name: "Old",
            state: "hidden",
            xml: `<sheetData><row r="1"><c r="A1"><f>Data!B2*2</f><v>${(rows[0]?.[0] ?? 0) * 2}</v></c></row></sheetData>`,
          },
        ],
      }),
    },
  ];
  return parts;
}

export function sentDeck(rng: Random): SentDeck {
  const { next, pick } = rng;
  const { language, words, figure, sentence } = sentWords(rng);
  const lang = language === "en" ? "en-US" : "zh-CN";
  const chance = (of: number) => next() < of;
  const run = (text: string, format = "", inside = "") =>
    `<a:r><a:rPr lang="${lang}"${format}${inside ? `>${inside}</a:rPr>` : "/>"}<a:t>${escapeXml(text)}</a:t></a:r>`;
  const cut = (text: string) => {
    const letters = [...text];
    const runs: string[] = [];
    while (letters.length > 0) {
      const piece = letters.splice(0, 1 + Math.floor(next() * 9)).join("");
      const how = next();
      runs.push(
        how < 0.2
          ? run(piece, ' b="1"')
          : how < 0.3
            ? run(piece, "", '<a:solidFill><a:srgbClr val="C00000"/></a:solidFill>')
            : how < 0.35
              ? `${run(piece)}${run("")}`
              : run(piece),
      );
    }
    return runs.join("");
  };
  const link = (text: string) => run(text, "", '<a:hlinkClick r:id="rLink"/>');
  const text = (inside = sentence()) => (chance(0.4) ? cut(inside) : run(inside));
  const paragraph = (runs: string, pPr = "") =>
    `<a:p>${pPr}${runs}${chance(0.3) ? `<a:endParaRPr lang="${lang}" dirty="0"/>` : ""}</a:p>`;
  const line = () => {
    const kind = next();
    const pPr = pick(["", '<a:pPr lvl="1"/>', '<a:pPr marL="0" indent="0"><a:buNone/></a:pPr>']);
    if (kind < 0.12)
      return paragraph(`${text()}<a:br><a:rPr lang="${lang}"/></a:br>${text()}`, pPr);
    if (kind < 0.24) return paragraph(text() + link(figure()) + text(), pPr);
    if (kind < 0.3)
      return paragraph(
        `${text()}<a:fld id="{B1A2C3D4-0000-4000-8000-000000000001}" type="datetime1"><a:rPr lang="${lang}"/><a:t>2026/10/2</a:t></a:fld>${text()}`,
        pPr,
      );
    if (kind < 0.36) return `<a:p>${pPr}<a:endParaRPr lang="${lang}"/></a:p>`;
    return paragraph(text(), pPr);
  };
  const lines = () => Array.from({ length: 1 + Math.floor(next() * 4) }, line).join("");

  const parts: ZipInput[] = [];
  const count = 2 + Math.floor(next() * 3);
  const slides = Array.from({ length: count }, (_, index): SlideInput => {
    const at = index + 1;
    const rels = [rel("rLink", "hyperlink", "https://example.com/report", true)];
    const said: string[] = [];
    const keep = (value: string) => {
      said.push(value);
      return value;
    };
    const heading = keep(`${pick(words.headings)} ${figure()}`);
    const shapes = [
      sp({
        id: 2,
        name: "Title 1",
        ph: '<p:ph type="title"/>',
        body: txBody(paragraph(chance(0.3) ? cut(heading) : run(heading))),
      }),
    ];
    const autofit = () =>
      pick([
        "<a:bodyPr/>",
        '<a:bodyPr wrap="square"><a:normAutofit fontScale="92500" lnSpcReduction="10000"/></a:bodyPr>',
        "<a:bodyPr><a:spAutoFit/></a:bodyPr>",
        "<a:bodyPr><a:noAutofit/></a:bodyPr>",
      ]);
    if (chance(0.8))
      shapes.push(
        sp({
          id: 3,
          name: "Content 2",
          ph: '<p:ph type="body" idx="1"/>',
          spPr: xfrm(457200, 1100000, 8000000, 1200000),
          body: txBody(paragraph(run(keep(sentence()))) + lines(), autofit()),
        }),
      );
    if (chance(0.3))
      shapes.push(
        `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="10" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="1000000" y="1000000"/><a:ext cx="3000000" cy="1000000"/><a:chOff x="0" y="0"/><a:chExt cx="6000000" cy="2000000"/></a:xfrm></p:grpSpPr>${sp({ id: 11, name: "Inside", spPr: xfrm(200000, 200000, 4000000, 1500000), body: txBody(lines(), autofit()) })}</p:grpSp>`,
      );
    if (chance(0.25)) {
      const box = sp({
        id: 12,
        name: "Newer",
        spPr: xfrm(5000000, 300000, 3000000, 900000),
        body: txBody(lines()),
      });
      shapes.push(
        `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14">${box}</mc:Choice><mc:Fallback>${box}</mc:Fallback></mc:AlternateContent>`,
      );
    }
    if (chance(0.4)) {
      const cell = (inside: string, attrs = "") =>
        `<a:tc${attrs}><a:txBody><a:bodyPr/><a:lstStyle/>${inside}</a:txBody><a:tcPr/></a:tc>`;
      const blank = `<a:p><a:endParaRPr lang="${lang}"/></a:p>`;
      const rows = [
        cell(paragraph(run(sentence())), ' gridSpan="2"') +
          cell(blank, ' hMerge="1"') +
          cell(paragraph(text(figure()))),
        cell(paragraph(text()), ' rowSpan="2"') +
          cell(paragraph(run(keep(figure())))) +
          cell(blank),
        cell(blank, ' vMerge="1"') + cell(lines()) + cell(paragraph(link(figure()))),
      ];
      shapes.push(
        frame(
          4,
          "Table 3",
          "http://schemas.openxmlformats.org/drawingml/2006/table",
          `<a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${'<a:gridCol w="2000000"/>'.repeat(3)}</a:tblGrid>${rows.map((row) => `<a:tr h="360000">${row}</a:tr>`).join("")}</a:tbl>`,
        ),
      );
    }
    if (chance(0.4)) {
      const value = () => Number(figure().replace(",", ""));
      parts.push(
        ...chartParts(
          at,
          [
            [value(), value()],
            [value(), value()],
          ],
          chance(0.5) ? pick(said) : sentence(),
        ),
      );
      rels.push(rel("rChart", "chart", `../charts/chart${at}.xml`));
      shapes.push(frame(5, "Chart 4", CHART, `<c:chart xmlns:c="${CHART}" r:id="rChart"/>`));
    }
    if (chance(0.3)) {
      rels.push(rel("rImage", "image", "../media/image1.png"));
      shapes.push(
        `<p:pic><p:nvPicPr><p:cNvPr id="6" name="Picture 5" descr="${chance(0.5) ? pick(said) : sentence()}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rImage"/></p:blipFill><p:spPr>${xfrm(7000000, 200000, 900000, 900000)}</p:spPr></p:pic>`,
      );
    }
    if (chance(0.5))
      shapes.push(
        sp({
          id: 7,
          name: "Slide Number 6",
          ph: '<p:ph type="sldNum" sz="quarter" idx="12"/>',
          body: txBody(
            `<a:p><a:fld id="{B1A2C3D4-0000-4000-8000-000000000002}" type="slidenum"><a:rPr lang="${lang}"/><a:t>${at}</a:t></a:fld><a:endParaRPr lang="${lang}"/></a:p>`,
          ),
        }),
      );
    if (chance(0.6)) {
      parts.push(
        {
          name: `ppt/notesSlides/notesSlide${at}.xml`,
          data: `${HEAD}<p:notes ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp({ id: 2, name: "Notes 1", ph: '<p:ph type="body" idx="1"/>', body: txBody(paragraph(text(chance(0.5) ? pick(said) : sentence())) + lines()) })}</p:spTree></p:cSld></p:notes>`,
        },
        {
          name: `ppt/notesSlides/_rels/notesSlide${at}.xml.rels`,
          data: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rLink", "hyperlink", "https://example.com/report", true)}${rel("rSlide", "slide", `../slides/slide${at}.xml`)}</Relationships>`,
        },
      );
      rels.push(rel("rNotes", "notesSlide", `../notesSlides/notesSlide${at}.xml`));
    }
    if (chance(0.4)) {
      parts.push({
        name: `ppt/comments/comment${at}.xml`,
        data: `${HEAD}<p:cmLst ${NS}><p:cm authorId="0" dt="2026-10-02T09:00:00.000" idx="${at}"><p:pos x="10" y="10"/><p:text>${pick(words.comments)} ${figure()}</p:text></p:cm></p:cmLst>`,
      });
      rels.push(rel("rComments", "comments", `../comments/comment${at}.xml`));
    }
    return {
      shapes: shapes.join(""),
      rels: rels.join(""),
      ...(index > 0 && chance(0.2) && { attrs: 'show="0"' }),
    };
  });
  const title = `${pick(words.headings)} ${figure()}`;
  const { parts: properties, relationships } = fileProperties(title, [title]);
  const plain = pptxOf({
    slides,
    layout: {
      shapes:
        sp({
          id: 2,
          name: "Title",
          ph: '<p:ph type="title"/>',
          spPr: xfrm(457200, 200000, 8000000, 700000),
          body: txBody("<a:p/>"),
        }) +
        sp({
          id: 3,
          name: "Body",
          ph: '<p:ph type="body" idx="1"/>',
          spPr: xfrm(457200, 1100000, 8000000, 3000000),
          body: txBody("<a:p/>"),
        }) +
        sp({
          id: 4,
          name: "Number",
          ph: '<p:ph type="sldNum" sz="quarter" idx="12"/>',
          spPr: xfrm(7000000, 4700000, 1500000, 300000),
          body: txBody("<a:p/>"),
        }),
    },
    parts: [
      ...parts,
      ...properties,
      { name: "ppt/media/image1.png", data: PNG },
      {
        name: "ppt/tableStyles.xml",
        data: `${HEAD}<a:tblStyleLst ${NS} def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
      },
      {
        name: "ppt/commentAuthors.xml",
        data: `${HEAD}<p:cmAuthorLst ${NS}><p:cmAuthor id="0" name="${words.people[0]}" initials="K" lastIdx="9" clrIdx="0"/></p:cmAuthorLst>`,
      },
      {
        name: "_rels/.rels",
        data: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", "officeDocument", "ppt/presentation.xml")}${relationships}</Relationships>`,
      },
    ],
  });
  const kinds: readonly (readonly [RegExp, string])[] = [
    [/^ppt\/presentation\.xml$/, `${SLIDES}.presentation.main+xml`],
    [/^ppt\/slideMasters\/[^/]*\.xml$/, `${SLIDES}.slideMaster+xml`],
    [/^ppt\/slideLayouts\/[^/]*\.xml$/, `${SLIDES}.slideLayout+xml`],
    [/^ppt\/slides\/[^/]*\.xml$/, `${SLIDES}.slide+xml`],
    [/^ppt\/notesSlides\/[^/]*\.xml$/, `${SLIDES}.notesSlide+xml`],
    [/^ppt\/comments\/[^/]*\.xml$/, `${SLIDES}.comments+xml`],
    [/^ppt\/commentAuthors\.xml$/, `${SLIDES}.commentAuthors+xml`],
    [/^ppt\/tableStyles\.xml$/, `${SLIDES}.tableStyles+xml`],
    [/^ppt\/theme\/[^/]*\.xml$/, "application/vnd.openxmlformats-officedocument.theme+xml"],
    [
      /^ppt\/charts\/[^/]*\.xml$/,
      "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
    ],
    [/^docProps\/core\.xml$/, "application/vnd.openxmlformats-package.core-properties+xml"],
    [
      /^docProps\/app\.xml$/,
      "application/vnd.openxmlformats-officedocument.extended-properties+xml",
    ],
  ];
  const files = [...unzip(plain)];
  const types = files
    .flatMap(([name]) => {
      const kind = kinds.find(([where]) => where.test(name));
      return kind ? [`<Override PartName="/${name}" ContentType="${kind[1]}"/>`] : [];
    })
    .join("");
  const bytes = buildZip(
    files.map(([name, data]) => ({
      name,
      data:
        name === "[Content_Types].xml"
          ? data
              .toString("utf8")
              .replace(
                "</Types>",
                `<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>${types}</Types>`,
              )
          : name === "ppt/_rels/presentation.xml.rels"
            ? data
                .toString("utf8")
                .replace(
                  "</Relationships>",
                  `${rel("rAuthors", "commentAuthors", "commentAuthors.xml")}</Relationships>`,
                )
            : data,
    })),
  );
  return { bytes, language, figure, sentence };
}
