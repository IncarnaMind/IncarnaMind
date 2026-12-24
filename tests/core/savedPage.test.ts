/** A page a browser saved is read as the same page fetched by its address is: its article (#5152). */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Document } from "../../src/core/api";
import { extractUnits } from "../../src/core/documents/formats";
import type { ViewerTarget } from "../../src/renderer/src/store";
import { readDocumentText, shownTextOf } from "../../src/renderer/src/viewer/documentText";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder } from "../helpers/documents";
import { CHROME, pageHtml, type SiteLanguage } from "../helpers/linkedBriefing";

const bytes = (html: string) => new TextEncoder().encode(html);
const read = async (html: string) =>
  (await extractUnits("html", bytes(html))).map((unit) => unit.text).join("\n");

const PARAGRAPHS: Record<SiteLanguage, string[]> = {
  en: [
    "The council counted passengers at both piers through 2025, and publishes the figures here for residents, for visitors and for the press, who often ask for them.",
    "Cyclists make up 18% of passengers, and walkers 61%; the rest come by car or by bus from the villages inland.",
    "The figures come from the gates. Staff read the counters each evening and enter them in a register that is checked monthly.",
  ],
  "zh-CN": [
    "市政府2025年全年在两个码头统计乘客人数，并在此向市民和媒体公布，供大家查阅和引用。",
    "骑自行车的乘客占18%，步行的占61%，其余乘客乘坐汽车或从内陆村庄乘巴士前来。",
    "数据来自闸口。工作人员每晚读取计数器并登记，登记簿每月核对一次，保存三年。",
  ],
};
const TITLE = { en: "Who takes the ferry", "zh-CN": "谁在乘坐渡轮" };
const page = (language: SiteLanguage, paragraphs = PARAGRAPHS[language]) =>
  pageHtml({ title: TITLE[language], paragraphs }, language);
const savedFromUrl = (html: string) =>
  html.replace(
    "<html",
    "\n<!-- saved from url=(0040)https://www.kestrelbay.example/cyclists -->\n<html",
  );
const withFilesBeside = (html: string) =>
  html
    .replace(
      "</head>",
      '<link rel="stylesheet" href="./Who takes the ferry_files/site.css"></head>',
    )
    .replace("</nav>", "</nav><img src='https://cdn.example/a_files'>");
const withSingleFile = (html: string) =>
  html.replace("<html", "<!--\n Page saved with SingleFile \n url: https://a.example \n--><html");

describe.each(["en", "zh-CN"] as const)("a page a browser saved (%s)", (language) => {
  // protects=the site's menu, its related articles, its readers' comments and its cookie notice can't back or contradict a sentence; fails_when=one of them is read as the Document's text
  test.each([
    ["Chrome's note", savedFromUrl],
    ["the folder beside it", withFilesBeside],
    ["SingleFile's note", withSingleFile],
  ])("told by %s, only its article is read", async (_how, saved) => {
    const text = await read(saved(page(language)));
    expect(text).toContain(TITLE[language]);
    for (const each of PARAGRAPHS[language]) expect(text).toContain(each);
    const { menu, cookies, related, comments, footer } = CHROME[language];
    for (const each of [menu[2], cookies, ...related, ...comments, footer])
      expect(text).not.toContain(each);
  });

  test("any other .html file is read whole", async () => {
    const text = await read(page(language));
    expect(text).toContain(CHROME[language].comments[1]);
    expect(text).toContain(CHROME[language].menu[2]);
  });

  // protects=nothing of a saved page is lost where the article found is hardly the page, or leaves out a table; fails_when=the figures the User cites are gone from the Document
  test("a page whose article is a small part of it is read whole", async () => {
    const listing = Array.from({ length: 40 }, (_, at) => PARAGRAPHS[language][at % 3]).map(
      (each, at) => `<li><a href="/${at}">${at + 1}. ${each}</a></li>`,
    );
    const text = await read(
      savedFromUrl(page(language)).replace("</main>", `</main><ul>${listing.join("")}</ul>`),
    );
    expect(text).toContain(`40. ${PARAGRAPHS[language][0]}`);
  });

  test("a page with a table outside its article is read whole", async () => {
    const table = `<div class="sidebar"><table>${[
      ["2024", "17%"],
      ["2025", "18%"],
    ]
      .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`)
      .join("")}</table></div>`;
    const text = await read(savedFromUrl(page(language)).replace("<footer>", `${table}<footer>`));
    expect(text).toContain("17%");
  });
});

test("a report another program wrote with its own files folder is read whole", async () => {
  for (const generator of ["pandoc", "quarto-1.4", "Microsoft Word 15"]) {
    const html = withFilesBeside(page("en")).replace(
      "<head>",
      `<head><meta name="generator" content="${generator}">`,
    );
    expect(await read(html), generator).toContain(CHROME.en.footer);
    const turned = html.replace(/name="generator" (content="[^"]+")/, '$1 name="generator"');
    expect(await read(turned), generator).toContain(CHROME.en.footer);
  }
});

test("a page of a site made with WordPress is read as its article", async () => {
  const html = withFilesBeside(page("en")).replace(
    "<head>",
    '<head><meta name="generator" content="WordPress 6.8">',
  );
  expect(await read(html)).not.toContain(CHROME.en.footer);
});

test("a saved page too short to be an article is read whole", async () => {
  const text = await read(savedFromUrl(page("en", ["Cyclists make up 18% of passengers."])));
  expect(text).toContain("Cyclists make up 18% of passengers.");
  expect(text).toContain(CHROME.en.footer);
});

// protects=the viewer shows a saved page as it was read, and a quote from one added before this still opens at its place; fails_when=the quote is not found in the page the viewer shows
test("the viewer shows the article, and the whole page for a quote that is only there", async () => {
  const file = bytes(savedFromUrl(page("en")));
  const text = await readDocumentText({ id: "page", kind: "html" } as Document, file);
  if (text === null) throw new Error("Not text.");
  const shown = (target: object) => shownTextOf(text, target as ViewerTarget);
  expect(shown({})).not.toContain("Reader Sam");
  expect(shown({ quote: PARAGRAPHS.en[1] })).not.toContain("Reader Sam");
  expect(shown({ quote: CHROME.en.comments[1] })).toContain("Reader Sam");
  expect(shown({ quote: "Nobody said this at all, anywhere." })).not.toContain("Reader Sam");
});

test("added as a file, it is a Document of its article", async () => {
  const core = startCore(await createTempDataFolder());
  const path = join(await createSourceFolder(), "Who takes the ferry.html");
  await writeFile(path, savedFromUrl(page("en")));
  const [document] = await addAndProcess(core, [path]);
  if (!document) throw new Error("Not added.");
  expect(document).toMatchObject({ kind: "html", status: "ready" });
  const said = JSON.stringify(await core.readDocumentText(document.id));
  expect(said).toContain("Cyclists make up 18% of passengers");
  expect(said).not.toContain("Reader Sam");
});
