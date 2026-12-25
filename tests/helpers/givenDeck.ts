/**
 * PowerPoint files, one a seed, with what each slide shows: its title, boxes, tables, charts and
 * notes, in the order a slide is read as.
 */
import { givenFigure } from "./givenFigures";
import type { GivenLine, GivenText } from "./givenText";
import { pptxOf, rel, type SlideInput, sp, txBody, xfrm } from "./pptx";
import { type Random, sentWords } from "./sentWords";
import { escapeXml, PNG } from "./word";
import type { ZipInput } from "./zip";

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${OFFICE}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const MATH = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const COMPATIBLE = "http://schemas.openxmlformats.org/markup-compatibility/2006";

interface Piece {
  xml: string;
  shown: string;
}

const frame = (id: number, uri: string, inside: string) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Frame ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="2400000"/><a:ext cx="6000000" cy="1800000"/></p:xfrm><a:graphic><a:graphicData uri="${uri}">${inside}</a:graphicData></a:graphic></p:graphicFrame>`;

const newer = (choice: string, fallback: string) =>
  `<mc:AlternateContent xmlns:mc="${COMPATIBLE}"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14">${choice}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;

export function givenDeck(rng: Random): GivenText {
  const { next, pick } = rng;
  const chance = (of: number) => next() < of;
  const upTo = (most: number) => 1 + Math.floor(next() * most);
  const { language, words, figure, sentence } = sentWords(rng);
  const lines: GivenLine[] = [];
  const leftOut: GivenText["leftOut"] = [];
  const parts: ZipInput[] = [{ name: "ppt/media/image1.png", data: PNG }];
  const gone = (how: string) => {
    const text = figure();
    leftOut.push({ text, how });
    return text;
  };

  const run = (text: string, format = "", inside = "") =>
    `<a:r><a:rPr lang="${language === "en" ? "en-US" : "zh-CN"}"${format}>${inside}</a:rPr><a:t>${escapeXml(text)}</a:t></a:r>`;
  const cut = (text: string) => {
    const letters = [...text];
    const runs: string[] = [];
    while (letters.length > 0)
      runs.push(run(letters.splice(0, upTo(9)).join(""), chance(0.2) ? ' b="1"' : ""));
    return runs.join("");
  };
  const said = (text = sentence()): Piece => ({
    xml: chance(0.4) ? cut(text) : run(text),
    shown: text,
  });
  const p = (xml: string, pPr = "") => `<a:p>${pPr}${xml}</a:p>`;
  const ways: Record<string, () => Piece> = {
    plain: () => said(),
    link: () => {
      const shown = figure();
      return { xml: run(shown, "", '<a:hlinkClick r:id="rLink"/>'), shown };
    },
    field: () => {
      const shown = figure();
      return {
        xml: `<a:fld id="{B1A2C3D4-0000-4000-8000-000000000001}" type="datetime1"><a:rPr/><a:t>${shown}</a:t></a:fld>`,
        shown,
      };
    },
    "raised note mark": () => {
      const shown = figure();
      return { xml: run(shown) + run("2", ' baseline="30000"'), shown: `${shown}²` };
    },
    fraction: () => {
      const [above, below] = [figure(), figure()];
      const one = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
      return {
        xml: newer(
          `<a14:m><m:oMath xmlns:m="${MATH}"><m:f><m:num>${one(above)}</m:num><m:den>${one(below)}</m:den></m:f></m:oMath></a14:m>`,
          run(" "),
        ),
        shown: `${above}/${below}`,
      };
    },
  };
  const paragraphs = (at: string, where: string): string =>
    Array.from({ length: upTo(4) }, () => {
      const how = pick(Object.keys(ways));
      const inside = (ways[how] as () => Piece)();
      const [before, after] = [said(`${pick(words.subjects)} `), said(` ${pick(words.ends)}`)];
      if (chance(0.12)) {
        const second = said();
        lines.push({ text: before.shown + inside.shown, how: `${where}: ${how}`, at });
        lines.push({ text: second.shown, how: `${where}: after a line break`, at });
        return p(`${before.xml}${inside.xml}<a:br/>${second.xml}`);
      }
      lines.push({ text: before.shown + inside.shown + after.shown, how: `${where}: ${how}`, at });
      return p(
        before.xml + inside.xml + after.xml,
        pick(["", '<a:pPr lvl="1"/>', '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>']),
      );
    }).join("");

  const table = (at: string): string => {
    const cell = (xml: string, attrs = "") =>
      `<a:tc${attrs}><a:txBody><a:bodyPr/><a:lstStyle/>${xml || "<a:p/>"}</a:txBody><a:tcPr/></a:tc>`;
    const wide = 1 + upTo(3);
    const groups = chance(0.3);
    const names = Array.from({ length: wide }, (_, column) =>
      chance(0.5)
        ? `${2023 + column}`
        : `${pick(language === "en" ? ["Budget", "Actual"] : ["预算", "实际"])} ${column + 1}`,
    );
    const label = language === "en" ? "Item" : "项目";
    const rows: string[] = [];
    const group = language === "en" ? "Whole year" : "全年";
    if (groups) {
      rows.push(
        cell("") +
          cell(p(run(group)), ` gridSpan="${wide}"`) +
          cell("", ' hMerge="1"').repeat(wide - 1),
      );
      lines.push({
        text: ["", group, ...names.slice(1).fill("")].join("\t"),
        how: "table: group",
        at,
      });
    }
    rows.push([label, ...names].map((each) => cell(p(run(each)))).join(""));
    lines.push({ text: [label, ...names].join("\t"), how: "table: heading", at });
    const heads = [[], ...names.map((name) => (groups ? [group, name] : [name]))];
    for (let row = 0; row < 1 + upTo(5); row++) {
      const own = `${pick(words.subjects)} ${row + 1}`;
      const shown = [own];
      let how = "table";
      const cells = names.map(() => {
        const { shown: text } = givenFigure(rng, figure());
        const way = next();
        const second = figure();
        if (way < 0.06) {
          shown.push("");
          return cell("");
        }
        if (way < 0.12) {
          how = "table: two paragraphs in a cell";
          shown.push(`${text} ${second}`);
          return cell(p(run(text)) + p(run(second)));
        }
        if (way < 0.18) {
          how = "table: a line break in a cell";
          shown.push(`${text} ${second}`);
          return cell(p(`${run(text)}<a:br/>${run(second)}`));
        }
        if (way < 0.22) {
          how = "table: a tab in a cell";
          shown.push(`${text} ${second}`);
          return cell(p(run(`${text}\t${second}`)));
        }
        shown.push(text);
        return cell(p(chance(0.3) ? cut(text) : run(text)));
      });
      rows.push(cell(p(run(own))) + cells.join(""));
      lines.push({ text: shown.join("\t"), how, at, heads });
    }
    return frame(
      4,
      "http://schemas.openxmlformats.org/drawingml/2006/table",
      `<a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${'<a:gridCol w="2000000"/>'.repeat(wide + 1)}</a:tblGrid>${rows.map((row) => `<a:tr h="360000">${row}</a:tr>`).join("")}</a:tbl>`,
    );
  };

  const chart = (at: string): string => {
    const share = chance(0.3);
    const digits = () => figure().replace(",", "");
    const title = `${pick(words.headings)} ${figure()}`;
    lines.push({ text: title, how: "chart: title", at });
    const labels = language === "en" ? ["Q1", "Q2", "Q3"] : ["一季度", "二季度", "三季度"];
    const series = (language === "en" ? ["North", "South"] : ["北区", "南区"]).map(
      (name, index) => {
        const values = labels.map(() => (share ? `0.${digits()}` : digits()));
        lines.push({ text: name, how: "chart: series", at });
        lines.push({
          text: values
            .map((value, place) => {
              const tenths = Math.round(Number(value.slice(2)) / 100);
              const shown = share
                ? `${(tenths / 10).toFixed(1)}%`
                : value.replace(/(\d{3})$/, ",$1");
              return `${labels[place]}: ${shown}`;
            })
            .join(", "),
          how: share ? "chart: shares" : "chart: values",
          at,
        });
        const points = (all: readonly string[]) =>
          `<c:ptCount val="${all.length}"/>${all.map((value, idx) => `<c:pt idx="${idx}"><c:v>${value}</c:v></c:pt>`).join("")}`;
        return `<c:ser><c:idx val="${index}"/><c:order val="${index}"/><c:tx><c:strRef><c:f>Data!$A$1</c:f><c:strCache>${points([name])}</c:strCache></c:strRef></c:tx><c:dLbls><c:showVal val="1"/></c:dLbls><c:cat><c:strRef><c:f>Data!$A$2:$A$4</c:f><c:strCache>${points(labels)}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$4</c:f><c:numCache><c:formatCode>${share ? "0.0%" : "#,##0"}</c:formatCode>${points(values)}</c:numCache></c:numRef></c:val></c:ser>`;
      },
    );
    parts.push({
      name: `ppt/charts/chart${at}.xml`,
      data: `${HEAD}<c:chartSpace xmlns:c="${CHART}" ${NS}><c:chart><c:title><c:tx><c:rich><a:bodyPr/>${p(run(title))}</c:rich></c:tx></c:title><c:plotArea><c:barChart>${series.join("")}</c:barChart></c:plotArea></c:chart></c:chartSpace>`,
    });
    return frame(5, CHART, `<c:chart xmlns:c="${CHART}" r:id="rChart"/>`);
  };

  const slides = Array.from({ length: 2 + upTo(4) }, (_, index): SlideInput => {
    const at = `${index + 1}`;
    const rels = [rel("rLink", "hyperlink", "https://example.com/report", true)];
    const heading = `${pick(words.headings)} ${figure()}`;
    const shapes: string[] = [];
    if (chance(0.9)) {
      lines.push({ text: heading, how: "title", at });
      shapes.push(
        sp({
          id: 2,
          name: "Title 1",
          ph: '<p:ph type="title"/>',
          body: txBody(p(said(heading).xml)),
        }),
      );
    }
    if (chance(0.8))
      shapes.push(
        sp({
          id: 3,
          name: "Content 2",
          ph: '<p:ph idx="1"/>',
          spPr: xfrm(457200, 1100000, 8000000, 1200000),
          body: txBody(paragraphs(at, "box")),
        }),
      );
    if (chance(0.3))
      shapes.push(
        `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="10" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp({ id: 11, name: "Inside", body: txBody(paragraphs(at, "group")) })}</p:grpSp>`,
      );
    if (chance(0.25)) {
      const box = sp({ id: 12, name: "Newer", body: txBody(paragraphs(at, "newer box")) });
      shapes.push(newer(box, box));
    }
    if (chance(0.5)) shapes.push(table(at));
    if (chance(0.4)) {
      rels.push(rel("rChart", "chart", `../charts/chart${at}.xml`));
      shapes.push(chart(at));
    }
    if (chance(0.3)) {
      const alt = sentence();
      lines.push({ text: alt, how: "picture", at });
      rels.push(rel("rImage", "image", "../media/image1.png"));
      shapes.push(
        `<p:pic><p:nvPicPr><p:cNvPr id="6" name="Picture 5" descr="${alt}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rImage"/></p:blipFill><p:spPr>${xfrm(7000000, 200000, 900000, 900000)}</p:spPr></p:pic>`,
      );
    }
    if (chance(0.5))
      shapes.push(
        sp({
          id: 7,
          name: "Footer 6",
          ph: '<p:ph type="ftr" sz="quarter" idx="11"/>',
          body: txBody(p(run(gone("footer")))),
        }),
      );
    if (chance(0.5)) {
      parts.push(
        {
          name: `ppt/notesSlides/notesSlide${at}.xml`,
          data: `${HEAD}<p:notes ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp({ id: 2, name: "Notes 1", ph: '<p:ph type="body" idx="1"/>', body: txBody(paragraphs(at, "notes")) })}</p:spTree></p:cSld></p:notes>`,
        },
        {
          name: `ppt/notesSlides/_rels/notesSlide${at}.xml.rels`,
          data: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rLink", "hyperlink", "https://example.com/report", true)}</Relationships>`,
        },
      );
      rels.push(rel("rNotes", "notesSlide", `../notesSlides/notesSlide${at}.xml`));
    }
    return {
      shapes: shapes.join(""),
      rels: rels.join(""),
      ...(index > 0 && chance(0.2) && { attrs: 'show="0"' }),
    };
  });
  return { bytes: pptxOf({ slides, parts }), language, lines, leftOut };
}
