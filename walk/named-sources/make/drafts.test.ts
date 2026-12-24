import { mkdirSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { escapeXml, note, noteMark, paragraph, run, STYLES, table, wordFile } from "../../../tests/helpers/word";
import { EN, reviewEn, reviewZh, shortEn, ZH } from "./drafts.mjs";
import { entryEn, entryZh, short } from "./paperPages.mjs";

const OUT = new URL("../files/drafts/", import.meta.url).pathname;
const P: Record<string, any> = {
  ...EN,
  ...ZH,
  fairbanks14: { key: "fairbanks14", authors: [{ family: "Fairbanks", given: "Tom" }, { family: "Osei", given: "Yaw" }], year: 2014, title: "Monthly letters and electricity use", journal: "Tariff Studies", vol: 18, no: 2, first: 90 },
  tanaka12: { key: "tanaka12", authors: [{ family: "Tanaka", given: "Rei" }, { family: "Abe", given: "Shun" }, { family: "Kudo", given: "Mio" }], year: 2012, title: "Comparison with neighbours: a field experiment", journal: "Energy Behaviour Review", vol: 1, no: 1, first: 5 },
  wang15: { key: "wang15", authors: [{ literal: "王建国" }, { literal: "赵明" }, { literal: "钱进" }], year: 2015, title: "短信提醒与家庭节电", journal: "能源与社会", no: 1, first: 14 },
};
// What a line written with its source in plain words cites, so the numbered draft gives its number.
const LITERAL: [string, string][] = [
  ["International Metering Council (2023)", "imc23"], ["Mueller and Bauer (2020)", "mueller20"], ["Müller and Bauer (2020)", "mueller20"],
  ["Chen (2019)", "chenw19"], ["Fairbanks and Osei (2014)", "fairbanks14"], ["(Tanaka et al., 2012)", "tanaka12"], ["Van der Meer and Smit (2022)", "vandermeer22"],
  ["(Kowalczyk, 2016, p. 47)", "kowalczyk16"], ["(Hartley, 2014, cited in Kowalczyk, 2016)", "hartley14"],
  ["Zhang, Li and Wang (2020)", "zhang20a"], ["Li and Zhao (2019)", "li19"], ["Liu (2018)", "liu18"], ["Wang et al. (2015)", "wang15"], ["王建国等（2015）", "wang15"],
];
type Style = "zotero" | "endnote" | "word";
const field = (instruction: string, runs: string) =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${escapeXml(instruction)} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${runs}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const isZh = (p: any) => Boolean(ZH[p.key]) || p.key === "wang15";
const surname = (p: any) => (isZh(p) ? (p.authors.length === 1 ? p.authors[0].literal : p.authors.length === 2 ? `${p.authors[0].literal}和${p.authors[1].literal}` : `${p.authors[0].literal}等`) : short(p));

function drawn(sections: any[], style: Style) {
  const order: string[] = [];
  const num = (key: string) => {
    if (!order.includes(key)) order.push(key);
    return order.indexOf(key) + 1;
  };
  const ranges = (numbers: number[]) => {
    const out: string[] = [];
    const list = [...numbers].sort((a, b) => a - b);
    for (let i = 0; i < list.length; ) {
      let j = i;
      while (list[j + 1] === (list[j] as number) + 1) j++;
      out.push(j - i >= 2 ? `${list[i]}–${list[j]}` : list.slice(i, j + 1).join(", "));
      i = j + 1;
    }
    return `[${out.join(", ")}]`;
  };
  const code = (keys: string[], shown: string) => {
    if (style === "zotero")
      return `ADDIN ZOTERO_ITEM CSL_CITATION ${JSON.stringify({ citationID: keys.join("_"), properties: { formattedCitation: shown, plainCitation: shown }, citationItems: keys.map((key) => ({ id: key, uris: [`http://zotero.org/users/local/abc/items/${key.toUpperCase()}`], itemData: { id: key, type: "article-journal", title: P[key].title, author: P[key].authors, issued: { "date-parts": [[P[key].year]] } } })), schema: "https://github.com/citation-style-language/schema/raw/master/csl-citation.json" })}`;
    if (style === "endnote") return `ADDIN EN.CITE <EndNote>${keys.map((key) => `<Cite><Author>${P[key].authors[0].family ?? P[key].authors[0].literal}</Author><Year>${P[key].year}</Year><RecNum>${num(key)}</RecNum></Cite>`).join("")}</EndNote>`;
    return `CITATION ${keys.join(" \\m ")} \\l 2052`;
  };
  let cited = 0;
  const cite = (keys: string[]) => {
    if (style === "zotero") {
      const shown = `(${keys.map((key) => `${surname(P[key]).replace(" and ", " & ")}, ${P[key].year}${P[key].suffix ?? ""}`).join("; ")})`;
      return { text: ` ${shown}`, xml: run(" ") + field(code(keys, shown), run(shown)) };
    }
    const shown = ranges(keys.map(num));
    // Half of the numbered draft's marks are raised, as styles differ; the Chinese one raises them all.
    const raised = style === "word" || cited++ % 2 === 0;
    const text = `${raised ? "" : " "}${shown}`;
    return { text, xml: (raised ? "" : run(" ")) + field(code(keys, shown), run(shown, raised ? { vertical: "superscript" } : {})) };
  };
  const named = (key: string) => {
    const p = P[key];
    if (style === "zotero") {
      const year = `(${p.year}${p.suffix ?? ""})`;
      return { text: `${surname(p)} ${year}`, xml: run(`${surname(p)} `) + field(code([key], year), run(year)) };
    }
    const mark = cite([key]);
    return { text: surname(p) + mark.text, xml: run(surname(p)) + mark.xml };
  };
  const line = (given: string) => {
    let t = given;
    if (style !== "zotero" && sections !== shortEn)
      for (const [literal, key] of LITERAL)
        t = t.replace(literal, literal.startsWith("(") ? (literal.includes("p. 47") ? `(p. 47) {{${key}}}` : `{{${key}}}`) : `${literal.replace(/\s?[（(]\d{4}[)）]$/, "")}{{${key}}}`);
    t = t.replace(/ \{\{/g, "{{");
    const parts = t.split(/(\[\[[a-z0-9]+\]\]|\{\{[a-z0-9|]+\}\})/).filter(Boolean);
    const made = parts.map((part) => {
      const name = /^\[\[(.+)\]\]$/.exec(part)?.[1];
      if (name) return named(name);
      const keys = /^\{\{(.+)\}\}$/.exec(part)?.[1];
      if (keys) return cite(keys.split("|"));
      return { text: part, xml: run(part) };
    });
    return { text: made.map((m) => m.text).join(""), xml: made.map((m) => m.xml).join("") };
  };
  return { line, order, num };
}

const each = (keys: string[], zhText: boolean) =>
  keys.map((key) => {
    const d = P[key].p;
    const c = `{{${key}}}`;
    return zhText
      ? [`${d.city}的试验为期${d.months}个月，参加的家庭有${d.n}户${c}。`, `试验之前，每户平均每年用电${d.base}千瓦时${c}。`, `试验期间的下降幅度为${d.red}${c}。`, `有${d.left}的家庭中途停止或退出${c}。`]
      : [`The trial in ${d.city} lasted ${d.months} months and kept ${d.n.toLocaleString("en-US")} households to the end ${c}.`, `They were given ${d.device}, and before that they used ${d.base} kWh a year on average ${c}.`, `Electricity use fell by ${d.red}, and by ${d.evening} between five and nine in the evening ${c}.`, `By the last month ${d.left} had stopped or dropped out, and ${d.liked} said they would like to keep it ${c}.`];
  });

function make(name: string, title: string, sections: any[], style: Style | "plain", chinese: boolean) {
  const st: Style = style === "plain" ? "zotero" : style;
  const { line, order, num } = drawn(sections, st);
  const answers: any[] = [];
  const body: string[] = [paragraph(title, { style: "Title" })];
  if (style !== "plain")
    body.push(paragraph(field('TOC \\o "1-3" \\h', run(sections.map(([h]) => h).join("  ")))));
  const footnotes: string[] = [];
  const own = '<w:spacing w:line="480" w:lineRule="auto"/>';
  const para = (xml: string) => paragraph(xml).replace("<w:p>", `<w:p><w:pPr>${own}</w:pPr>`);
  const entries = new Set<string>();
  for (const [heading, items] of sections) {
    body.push(paragraph(heading, { style: "Heading1" }));
    let texts: string[] = [];
    const flush = () => {
      if (texts.length) body.push(para(texts.join(chinese ? "" : run(" "))));
      texts = [];
    };
    for (const item of items) {
      let raw = typeof item === "string" ? item : item.t;
      if (raw.includes("[19]")) raw = raw.replace("[19]", "[99]");
      const { text, xml } = line(raw);
      if (typeof item !== "string") answers.push({ id: item.id, text, right: item.right, why: item.why });
      texts.push(xml);
      if (texts.length === 4) flush();
    }
    if (footnotes.length < 2 && style !== "plain") {
      const id = footnotes.length + 1;
      footnotes.push(note("footnote", id, [chinese ? (id === 1 ? "杭州的试验有356户家庭参加。" : "成都的试验只有4个月。") : id === 1 ? "The council counted 38 field trials between 2010 and 2022." : "The trial in Leeds lasted 12 months."]));
      texts.push(noteMark("footnote", id));
    }
    flush();
  }
  if (style !== "plain") {
    const keys = chinese ? ["zhang20a", "li19", "chen21", "sun22", "wu23", "zhang20b", "ma16"] : ["okafor21", "brandt19a", "brandt19b", "sato22", "duarte20", "abara15", "lindqvist18", "moreau17", "chenw19", "cheny19", "mueller20", "oconnor21", "vandermeer22", "singh23", "rossi24"];
    body.push(paragraph(chinese ? "2.5 各项试验" : "6 The trials one by one", { style: "Heading1" }));
    for (const lines of each(keys, chinese)) body.push(para(lines.map((l) => line(l).xml).join(chinese ? "" : run(" "))));
    const studies = new Map<string, string>();
    const row = (key: string, red?: string) => {
      const study = line(`[[${key}]]`);
      studies.set(key, study.text);
      return [study.xml, run(P[key].p.city), run(P[key].p.n.toLocaleString("en-US")), run(red ?? P[key].p.red)].map((x) => paragraph(x));
    };
    const wrong = chinese ? "chen21" : "moreau17";
    body.push(paragraph(chinese ? "表1 试验一览" : "Table 1 The trials at a glance"));
    body.push(table([(chinese ? ["文献", "城市", "户数", "用电量下降"] : ["Study", "City", "Households", "Fall in electricity use"]).map((h) => paragraph(run(h, { b: true }))), ...keys.slice(0, 8).map((key) => row(key, key === wrong ? (chinese ? "3.5%" : "6.5%") : undefined))]));
    answers.push({ id: "table-cell", text: `${studies.get(wrong)} — ${P[wrong].p.city}; ${P[wrong].p.n.toLocaleString("en-US")}; ${chinese ? "3.5%" : "6.5%"}`, right: "contradicted", why: P[wrong].p.red });
  }
  if (style === "zotero") for (const key of ["fairbanks14", "tanaka12", "imc23", "mueller20", "chenw19", "vandermeer22", "hartley14"]) num(key);
  if (style === "zotero") for (const key of Object.keys(EN).filter((k) => new RegExp(k).test(JSON.stringify(sections)))) num(key);
  body.push(paragraph(chinese ? "参考文献" : "References", { style: "Heading1" }));
  const entry = (key: string) => (isZh(P[key]) && chinese ? entryZh(P[key]) : chinese ? `${P[key].authors.map((x: any) => `${x.family.toUpperCase()} ${x.given[0]}`).join(", ")}. ${P[key].title}[J]. ${P[key].journal}, ${P[key].year}, ${P[key].vol}(${P[key].no}): ${P[key].first}-${P[key].first + 3}.` : entryEn(P[key]));
  if (style === "plain")
    for (const t of ["Li, J., & Zhao, M. (2019). A field trial of live prices in winter. Power Economics Research, (6), 45–48. (In Chinese)", "Liu, Y. (2018). Energy apps and household electricity use: a survey. Energy and Society, (4), 60–63. (In Chinese)", "Wang, J., Zhao, M., & Qian, J. (2015). Text messages and saving at home. Energy and Society, (1), 14–17. (In Chinese)", "Zhang, W., Li, J., & Wang, L. (2020). Feedback on electricity use and saving at home. Energy and Society, (2), 21–24. (In Chinese)"]) body.push(paragraph(t));
  else {
    const list = style === "zotero" ? order.map(entry).sort((a, b) => a.localeCompare(b, "en")) : order.map((key, i) => `[${i + 1}] ${entry(key)}`);
    const start = style === "zotero" ? "ADDIN ZOTERO_BIBL {\"uncited\":[],\"omitted\":[],\"custom\":[]} CSL_BIBLIOGRAPHY" : style === "endnote" ? "ADDIN EN.REFLIST" : "BIBLIOGRAPHY";
    list.forEach((t, i) =>
      body.push(
        `<w:p>${i === 0 ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${escapeXml(start)} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` : ""}${run(t)}${i === list.length - 1 ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : ""}</w:p>`,
      ),
    );
  }
  const missing = order.length + 1;
  const xml = body.join("").replaceAll("[99]", `[${missing}]`);
  for (const a of answers) a.text = a.text.replace("[99]", `[${missing}]`);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(
    `${OUT}${name}.docx`,
    wordFile({
      body: xml,
      styles: `${STYLES}<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/></w:style><w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>`,
      ...(footnotes.length && { footnotes: footnotes.join("") }),
      footers: { rIdF1: `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${field("PAGE", run("1"))}</w:p>` },
      sectPr: '<w:footerReference w:type="default" r:id="rIdF1"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/><w:pgNumType w:start="17"/>',
    }),
  );
  writeFileSync(`${OUT}${name}.answers.json`, JSON.stringify(answers, null, 1));
  return [name, answers.length, order.length, entries.size];
}

it("writes the drafts", () => {
  console.log(
    make("Literature review draft", "Feedback on electricity use at home: a review", reviewEn, "zotero", false),
    make("Background report", "Feedback on electricity use at home: background report", reviewEn, "endnote", false),
    make("第二章 文献综述", "第二章 文献综述", reviewZh, "word", true),
    make("Short note on Chinese trials", "Chinese trials of electricity feedback", shortEn, "plain", false),
  );
});
