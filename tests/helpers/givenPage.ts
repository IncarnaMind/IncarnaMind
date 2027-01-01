/**
 * Saved web pages, Markdown and plain text, one a seed, with the lines a reader of each sees: in
 * the encodings such files have, under their headings, tables with their merged cells.
 */
import { encodable, encode } from "./encodings";
import { givenFigure } from "./givenFigures";
import type { GivenLine, GivenText } from "./givenText";
import { type Random, type SentLanguage, sentWords } from "./sentWords";

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

interface Piece {
  html: string;
  shown: string;
}

function outline() {
  const path: string[] = [];
  return {
    at: () => path.filter(Boolean).join(" > "),
    depth: () => path.length,
    enter(level: number, text: string) {
      path.length = level - 1;
      path[level - 1] = text;
    },
  };
}

const LABELS = {
  en: { item: "Item", region: "Region", group: "Whole year", names: ["Budget", "Actual"] },
  "zh-CN": { item: "项目", region: "地区", group: "全年", names: ["预算", "实际"] },
} as const satisfies Record<SentLanguage, unknown>;

const written = (charset: string, text: string, other = (letter: string) => letter) =>
  Buffer.from(
    charset === "utf-8"
      ? text
      : encode(
          charset,
          [...text].map((each) => (encodable(charset, each) ? each : other(each))).join(""),
        ),
  );

export function givenHtml(rng: Random): GivenText {
  const { next, pick } = rng;
  const chance = (of: number) => next() < of;
  const upTo = (most: number) => 1 + Math.floor(next() * most);
  const { language, words, figure, sentence } = sentWords(rng);
  const labels = LABELS[language];
  const lines: GivenLine[] = [];
  const leftOut: GivenText["leftOut"] = [];
  const where = outline();
  const closed = chance(0.8);
  const end = (name: string) => (closed ? `</${name}>` : "");
  const line = (text: string, how: string, heads?: GivenLine["heads"]) =>
    lines.push({ text, how, at: where.at(), ...(heads && { heads }) });
  const gone = (how: string) => {
    const text = figure();
    leftOut.push({ text, how });
    return text;
  };

  const ways: Record<string, () => Piece> = {
    plain: () => {
      const shown = figure();
      return { html: shown, shown };
    },
    "cut by markup": () => {
      const shown = figure();
      return { html: `<b>${shown.slice(0, 2)}</b><span>${shown.slice(2)}</span>`, shown };
    },
    link: () => {
      const shown = figure();
      return { html: `<a href="https://example.com/?a=1&b=2">${shown}</a>`, shown };
    },
    "raised note mark": () => {
      const shown = figure();
      return { html: `${shown}<sup>2</sup>`, shown: `${shown}²` };
    },
    "line break": () => {
      const [first, second] = [figure(), figure()];
      return { html: `${first}<br>${second}`, shown: `${first} ${second}` };
    },
    comment: () => {
      const shown = figure();
      return {
        html: `<!-- ${gone("comment")} -->${shown}<script>var a = "${gone("script")}";</script>`,
        shown,
      };
    },
    entity: () => {
      const shown = figure();
      return { html: `&pound;${shown}&nbsp;&amp;&#32;R&amp;D`, shown: `£${shown} & R&D` };
    },
    "hidden words": () => {
      const shown = figure();
      return { html: `${shown}<span style="display:none">${gone("hidden words")}</span>`, shown };
    },
  };
  const around = (): Piece & { how: string } => {
    const how = pick(Object.keys(ways));
    const inside = (ways[how] as () => Piece)();
    const [before, after] = [pick(words.subjects), pick(words.ends)];
    return {
      how,
      html: `${before} ${inside.html} ${after}`,
      shown: `${before} ${inside.shown} ${after}`,
    };
  };

  const table = () => {
    const wide = upTo(3) + 1;
    const grouped = chance(0.35);
    const rowsGrouped = chance(0.35);
    const lead = rowsGrouped ? 2 : 1;
    const names = Array.from({ length: wide }, (_, at) =>
      chance(0.5) ? `${2023 + at}` : `${pick(labels.names)} ${at + 1}`,
    );
    const rows: string[] = [];
    if (grouped) {
      rows.push(
        `${`<th>${end("th")}`.repeat(lead)}<th colspan="${wide}">${labels.group}${end("th")}`,
      );
      line([...Array(lead).fill(""), labels.group].join("\t"), "table: group");
    }
    const leads = rowsGrouped ? [labels.region, labels.item] : [labels.item];
    rows.push([...leads, ...names].map((each) => `<th>${each}${end("th")}`).join(""));
    line([...leads, ...names].join("\t"), "table: heading");
    const heads = [
      ...leads.map(() => []),
      ...names.map((name) => (grouped ? [labels.group, name] : [name])),
    ];
    let group = "";
    const count = chance(0.1) ? 150 : 1 + upTo(6);
    for (let at = 0; at < count; at++) {
      const starts = at % 2 === 0;
      if (starts) group = `${pick(words.headings)} ${figure()}`;
      const own = `${pick(words.subjects)} ${at + 1}`;
      const shown = rowsGrouped ? [group, own] : [own];
      let how = rowsGrouped && !starts ? "table: under a merged cell" : "table";
      const cells = names.map(() => {
        const { shown: text } = givenFigure(rng, figure());
        const way = next();
        const second = figure();
        if (way < 0.06) {
          shown.push("");
          return `<td>${end("td")}`;
        }
        if (way < 0.1) {
          how = "table: two paragraphs in a cell";
          shown.push(`${text} ${second}`);
          return `<td><p>${text}</p><p>${second}</p>${end("td")}`;
        }
        if (way < 0.14) {
          how = "table: a line break in a cell";
          shown.push(`${text} ${second}`);
          return `<td>${text}<br>${second}${end("td")}`;
        }
        if (way < 0.2) {
          how = "table: a raised mark";
          shown.push(`${text}¹`);
          return `<td>${text}<sup>1</sup>${end("td")}`;
        }
        shown.push(text);
        return `<td>${chance(0.2) ? `<b>${text}</b>` : text}${end("td")}`;
      });
      const span =
        rowsGrouped && starts
          ? `<td${at + 1 < count ? ' rowspan="2"' : ""}>${group}${end("td")}`
          : "";
      rows.push(`${span}<td>${own}${end("td")}${cells.join("")}`);
      line(shown.join("\t"), how, heads);
    }
    return `<table>\n${rows.map((row) => `<tr>${row}${end("tr")}\n`).join("")}</table>`;
  };

  const parts: Record<string, () => string> = {
    paragraph: () => {
      const { html, shown, how } = around();
      line(shown, how);
      return `<p>${html}${end("p")}`;
    },
    division: () => {
      const { html, shown, how } = around();
      line(shown, how);
      return `<div><div class="note">${html}</div></div>`;
    },
    list: () => {
      const tag = pick(["ul", "ol"]);
      return `<${tag}>${Array.from({ length: 3 }, () => {
        const { html, shown, how } = around();
        line(shown, `list: ${how}`);
        return `<li>${html}${end("li")}\n`;
      }).join("")}</${tag}>`;
    },
    definitions: () => {
      const [term, said] = [`${pick(words.headings)} ${figure()}`, sentence()];
      line(term, "definition");
      line(said, "definition");
      return `<dl><dt>${term}</dt><dd>${said}</dd></dl>`;
    },
    code: () => {
      const [first, second] = [sentence(), `  a < b = ${figure()}`];
      line(first, "code");
      line(second, "code");
      return `<pre>${escapeHtml(`${first}\n${second}`)}</pre>`;
    },
    table,
  };
  const body: string[] = [];
  for (let at = 5 + upTo(12); at > 0; at--) {
    if (chance(0.25)) {
      const level = upTo(Math.min(4, where.depth() + 1));
      const text = `${pick(words.headings)} ${figure()}`;
      where.enter(level, text);
      line(text, "heading");
      body.push(`<h${level}>${text}</h${level}>`);
    }
    body.push((parts[pick(Object.keys(parts))] as () => string)());
  }
  const charset = pick(language === "en" ? ["utf-8", "windows-1252"] : ["utf-8", "gbk"]);
  const named = chance(0.8);
  const meta = named
    ? pick([
        `<meta charset="${charset}">`,
        `<meta http-equiv="Content-Type" content="text/html; charset=${charset}">`,
      ])
    : "";
  const html = `<!DOCTYPE html>\n<html><head>${meta}<title>${gone("page title")}</title><style>.a{width:${gone("style")}px}</style></head>\n<body>\n${body.join("\n")}\n</body></html>`;
  return {
    bytes: written(charset, html, (letter) => `&#${letter.codePointAt(0)};`),
    language,
    lines,
    leftOut,
  };
}

export function givenMarkdown(rng: Random): GivenText {
  const { next, pick } = rng;
  const chance = (of: number) => next() < of;
  const upTo = (most: number) => 1 + Math.floor(next() * most);
  const { language, words, figure, sentence } = sentWords(rng);
  const labels = LABELS[language];
  const where = outline();
  const lines: GivenLine[] = [];
  const source: string[] = [];
  const line = (text: string, how: string, heads?: GivenLine["heads"]) => {
    lines.push({ text, how, at: where.at(), ...(heads && { heads }) });
    source.push(text);
  };
  const parts: Record<string, () => void> = {
    paragraph: () => {
      line(sentence(), "paragraph");
      if (chance(0.3)) line(sentence(), "paragraph");
    },
    marked: () =>
      line(`**${sentence()}** _${figure()}_ [${figure()}](https://example.com)`, "marked"),
    list: () => {
      for (let at = 1; at <= 3; at++) line(`${pick(["- ", `${at}. `, "* "])}${sentence()}`, "list");
    },
    quote: () => line(`> ${sentence()}`, "quote"),
    code: () => {
      line("```", "fence");
      line(`# ${sentence()}`, "code");
      line("```", "fence");
    },
    long: () => {
      for (let at = 0; at < 160; at++) line(sentence(), "long section");
    },
    table: () => {
      const names = labels.names.map((name, at) => `${name} ${at + 1}`);
      line(`| ${labels.item} | ${names.join(" | ")} |`, "table: heading");
      line("| --- | --: | --: |", "table: rule");
      for (let at = chance(0.15) ? 200 : upTo(6); at > 0; at--)
        line(
          `| ${pick(words.subjects)} ${at} | ${givenFigure(rng, figure()).shown} | ${figure()} |`,
          "table",
          [[], ...names.map((name) => [name])],
        );
    },
  };
  for (let at = 5 + upTo(12); at > 0; at--) {
    if (chance(0.3)) {
      const level = upTo(Math.min(4, where.depth() + 1));
      const text = `${pick(words.headings)} ${figure()}`;
      where.enter(level, text);
      line(`${"#".repeat(level)} ${text}${chance(0.1) ? " #" : ""}`, "heading");
      if (chance(0.7)) source.push("");
    }
    const kind = chance(0.04) ? "long" : pick(Object.keys(parts).filter((each) => each !== "long"));
    (parts[kind] as () => void)();
    source.push("");
  }
  return { bytes: encodeText(rng, language, source), language, lines, leftOut: [] };
}

export function givenPlainText(rng: Random): GivenText {
  const { next, pick } = rng;
  const { language, words, figure, sentence } = sentWords(rng);
  const lines: GivenLine[] = [];
  const source: string[] = [];
  for (let at = 5 + Math.floor(next() * (next() < 0.1 ? 400 : 60)); at > 0; at--) {
    const kind = next();
    const text =
      kind < 0.15
        ? ""
        : kind < 0.3
          ? `${pick(words.subjects)}\t${givenFigure(rng, figure()).shown}\t${figure()}`
          : kind < 0.33
            ? Array.from({ length: 60 }, sentence).join(" ")
            : `${kind < 0.4 ? "  " : ""}${sentence()}`;
    source.push(text);
    if (text) lines.push({ text, how: "line", at: `${source.length}` });
  }
  return { bytes: encodeText(rng, language, source), language, lines, leftOut: [] };
}

/** The file as an editor saves it: its encoding, with or without a mark, and its line ends. */
function encodeText({ next, pick }: Random, language: SentLanguage, source: readonly string[]) {
  const text = source.join(pick(["\n", "\n", "\r\n"])) + (next() < 0.7 ? "\n" : "");
  const kind = pick(
    language === "en"
      ? ["utf-8", "utf-8", "mark", "utf-16le", "windows-1252"]
      : ["utf-8", "utf-8", "mark", "utf-16le", "gbk"],
  );
  if (kind === "mark") return Buffer.from(`\ufeff${text}`);
  if (kind === "utf-16le") return Buffer.from(`\ufeff${text}`, "utf16le");
  return encodable(kind, text) ? written(kind, text) : Buffer.from(text);
}
