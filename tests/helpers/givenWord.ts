/**
 * Word files, one a seed, with what each holds and where: every line a reader of the page sees, in
 * order, under its headings, and what the app says it leaves out.
 */

import type { GivenLine, GivenText } from "./givenText";
import {
  controlled,
  GIVEN_NUMBERING,
  GIVEN_STYLES,
  inChinese,
  type Piece,
  wordPieces,
} from "./givenWordParts";
import { wordTable } from "./givenWordTable";
import type { Random } from "./sentWords";
import { note, noteMark, paragraph, run, textBox, tracked, wordFile } from "./word";

const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const DATE = 'w:date="2026-10-02T09:00:00Z"';

/** How the pages of a file made to be printed are laid out; its words are the same. */
const LAYOUTS = {
  plain: { sectPr: '<w:pgSz w:w="11906" w:h="16838"/>' },
  "two columns": {
    sectPr:
      '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="850" w:header="567" w:footer="567" w:gutter="0"/><w:cols w:num="2" w:space="567"/>',
    settings: "<w:autoHyphenation/>",
  },
  landscape: { sectPr: '<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>' },
} as const;
export type WordLayout = keyof typeof LAYOUTS;

export function givenWord(rng: Random, layout: WordLayout = "plain"): GivenText {
  const { next, pick } = rng;
  const chance = (of: number) => next() < of;
  const pieces = wordPieces(rng);
  const { language, words, figure, sentence, leftOut, id, who, said, around, ways, gone } = pieces;
  const sections: { at: string; lines: GivenLine[]; comments: GivenLine[] }[] = [
    { at: "", lines: [], comments: [] },
  ];
  const section = () => sections.at(-1) as (typeof sections)[number];
  const line = (text: string, how: string, heads?: GivenLine["heads"]) =>
    section().lines.push({
      text: text.replace(/^ +| +$/g, ""),
      how,
      at: section().at,
      ...(heads && { heads }),
    });

  const numbered = chance(0.5);
  const counts = [0, 0, 0];
  const path: string[] = [];
  const contents: string[] = [];
  const clauses = [0, 0];
  const footnotes: string[] = [];
  const endnotes: string[] = [];
  const comments: string[] = [];
  const moved: string[] = [];

  const styleOf = (level: number) => (language === "en" ? `Heading${level}` : `${level}`);
  const heading = (level: number) => {
    const own = `${pick(words.headings)} ${figure()}`;
    let shown = own;
    if (numbered) {
      counts[level - 1] = (counts[level - 1] ?? 0) + 1;
      counts.fill(0, level);
      shown = `${counts.slice(0, level).join(".")}${level === 1 ? "." : ""} ${own}`;
    }
    path.length = level - 1;
    path[level - 1] = shown;
    sections.push({ at: path.filter(Boolean).join(" > "), lines: [], comments: [] });
    line(shown, "heading");
    contents.push(numbered ? shown.replace(" ", "\t") : shown);
    return paragraph(run(own), {
      style: styleOf(level),
      ...(numbered && { numId: 3, ilvl: level - 1 }),
    });
  };
  const comment = () => {
    const own = id();
    const text = `${pick(words.comments)} ${figure()}`;
    comments.push(
      `<w:comment w:id="${own}" w:author="${who()}" ${DATE}><w:p><w:r><w:annotationRef/></w:r>${run(text)}</w:p></w:comment>`,
    );
    section().comments.push({ text, how: "comment", at: section().at });
    return own;
  };
  const say = (how: string, ...all: Piece[]) => {
    line(all.map((each) => each.shown).join(""), how);
    return `<w:p>${all.map((each) => each.xml).join("")}</w:p>`;
  };

  const parts: Record<string, () => string> = {
    plain: () => say("plain", said()),
    way: () => {
      const how = pick(Object.keys(ways));
      return say(how, around((ways[how] as () => Piece)()));
    },
    otherWay: () => {
      const how = pick(Object.keys(ways));
      return say(how, around((ways[how] as () => Piece)()));
    },
    bullets: () =>
      Array.from({ length: 3 }, () => {
        const item = said();
        line(item.shown, "bullet");
        return paragraph(item.xml, { numId: 1, ilvl: chance(0.3) ? 1 : 0 });
      }).join(""),
    clause: () => {
      const deep = clauses[0] !== 0 && chance(0.4);
      if (deep) clauses[1] = (clauses[1] ?? 0) + 1;
      else {
        clauses[0] = (clauses[0] ?? 0) + 1;
        clauses[1] = 0;
      }
      const item = said();
      const number = deep
        ? `（${inChinese(clauses[1] ?? 0)}）`
        : `第${inChinese(clauses[0] ?? 0)}条`;
      line(`${number} ${item.shown}`, "clause");
      return paragraph(item.xml, { numId: 4, ilvl: deep ? 1 : 0 });
    },
    breaks: () => {
      const [first, second, third] = [said(), said(), said()];
      line(first.shown, "line break");
      line(`${second.shown}\t${third.shown}`, "tab");
      return `<w:p>${first.xml}<w:r><w:br/></w:r>${second.xml}<w:r><w:tab/></w:r>${third.xml}</w:p>`;
    },
    comment: () => {
      const own = comment();
      const inside = said();
      line(inside.shown, "with a comment");
      return `<w:p><w:commentRangeStart w:id="${own}"/>${inside.xml}<w:commentRangeEnd w:id="${own}"/><w:r><w:commentReference w:id="${own}"/></w:r></w:p>`;
    },
    footnote: () => {
      const kind = pick(["footnote", "endnote"] as const);
      const notes = kind === "footnote" ? footnotes : endnotes;
      const text = sentence();
      notes.push(text);
      const [before, after] = [said(), said()];
      line(before.shown + after.shown, `with a ${kind}`);
      return `<w:p>${before.xml}${noteMark(kind, notes.length + 1)}${after.xml}</w:p>`;
    },
    removed: () => {
      const text = sentence();
      leftOut.push({ text, how: "deleted paragraph" });
      return `<w:p><w:pPr><w:rPr><w:del w:id="${id()}" w:author="${who()}" ${DATE}/></w:rPr></w:pPr>${tracked("del", id(), who(), text)}</w:p>`;
    },
    moved: () => {
      const text = sentence();
      moved.push(text);
      return `<w:p><w:moveFromRangeStart w:id="${id()}" w:name="move${moved.length}"/><w:moveFrom w:id="${id()}" w:author="${who()}" ${DATE}>${run(text)}</w:moveFrom></w:p>`;
    },
    textBox: () => {
      const inside = [sentence(), figure()];
      const text = said(`${figure()} ${pick(words.headings)}`);
      line(text.shown, "beside a text box");
      for (const each of inside) line(each, "text box");
      return `<w:p>${textBox(inside).replace('id="2"', `id="${id()}"`)}${text.xml}</w:p>`;
    },
    blockControl: () =>
      controlled(id(), say("block in a control", said()) + say("block in a control", said())),
    blockCustom: () =>
      `<w:customXml w:element="clause">${say("block in custom XML", said())}</w:customXml>`,
    empty: () => "<w:p/>",
    table: () => wordTable(rng, pieces, line),
    long: () => Array.from({ length: 90 }, () => say("long section", said())).join(""),
  };

  const title = `${pick(words.headings)} ${figure()}`;
  line(title, "title");
  const usual = Object.keys(parts).filter((kind) => kind !== "long");
  const body: string[] = [];
  const headed = chance(0.8);
  for (let at = 4 + Math.floor(next() * 14); at > 0; at--) {
    if (headed && chance(0.3))
      body.push(heading(1 + Math.floor(next() * Math.min(3, path.length + 1))));
    body.push((parts[chance(0.02) ? "long" : pick(usual)] as () => string)());
  }
  for (const text of moved) {
    line(text, "moved here");
    body.push(
      `<w:p><w:moveTo w:id="${id()}" w:author="${who()}" ${DATE}>${run(text)}</w:moveTo></w:p>`,
    );
  }

  const listed = contents.length > 0 && chance(0.4);
  const front = listed
    ? contents.map((text, at) => {
        const [first = "", rest] = text.split("\t");
        const begin =
          at === 0
            ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'
            : "";
        const last =
          at === contents.length - 1 ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : "";
        const tab = "<w:r><w:tab/></w:r>";
        return {
          text: `${text}\t${at + 1}`,
          xml: `<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>${begin}${run(first)}${rest === undefined ? "" : tab + run(rest)}${tab}${run(`${at + 1}`)}${last}</w:p>`,
        };
      })
    : [];
  const [start] = sections;
  start?.lines.splice(1, 0, ...front.map(({ text }) => ({ text, how: "contents", at: "" })));

  const running = chance(0.6);
  const bytes = wordFile({
    styles: GIVEN_STYLES,
    numbering: GIVEN_NUMBERING,
    body:
      paragraph(title, { style: "Title" }) + front.map(({ xml }) => xml).join("") + body.join(""),
    ...(comments.length > 0 && { comments: comments.join("") }),
    ...(footnotes.length > 0 && {
      footnotes: footnotes.map((text, at) => note("footnote", at + 2, [text])).join(""),
    }),
    ...(endnotes.length > 0 && {
      endnotes: endnotes.map((text, at) => note("endnote", at + 2, [text])).join(""),
    }),
    ...(running && {
      headers: { rIdH1: paragraph(run(gone("header"))) },
      footers: { rIdF1: paragraph(run(gone("footer"))) },
    }),
    ...LAYOUTS[layout],
    sectPr: `${running ? '<w:headerReference w:type="default" r:id="rIdH1"/><w:footerReference w:type="default" r:id="rIdF1"/>' : ""}${LAYOUTS[layout].sectPr}`,
    rels: `<Relationship Id="rIdLink" Type="${OFFICE}/hyperlink" Target="https://example.com/report" TargetMode="External"/>`,
  });
  const notes = [...footnotes, ...endnotes].map((text) => ({ text, how: "note", at: "notes" }));
  return {
    bytes,
    language,
    lines: [...sections.flatMap((each) => [...each.lines, ...each.comments]), ...notes],
    leftOut,
  };
}
