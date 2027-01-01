/** The web pages a file links to, as its check card counts them (#5152). */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test, vi } from "vitest";
import type { Core } from "../../src/core";
import { translate } from "../../src/shared/i18n";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { readRecord } from "../../src/core/checkRecord/read";
import type { PageFetch } from "../../src/core/documents/web/fetch";
import { linkedPagesBetween, pagesNotAdded } from "../../src/renderer/src/editor/linkedPages";
import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { parseCheckRoot } from "../../src/renderer/src/replyDoc";
import { buildAgentShim } from "../helpers/agents";
import { checkingCore } from "../helpers/checkedFiles";
import { addAndProcess, createSourceFolder, waitForProcessing } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import {
  briefing,
  LINES,
  SITE_HOST,
  type SiteLanguage,
  siteAnswer,
} from "../helpers/linkedBriefing";
import { buildPdf } from "../helpers/pdf";
import { note, noteMark, paragraph, run, wordFile } from "../helpers/word";

const SITE = `https://${SITE_HOST}`;
const PDF = buildPdf([{ lines: ["The annual report counts 48 trained volunteers."] }]);

/** The made-up site, answered here: nothing leaves the test. */
const siteFetch =
  (language: SiteLanguage, heard: string[]): PageFetch =>
  async (address) => {
    let url = new URL(address);
    heard.push(url.pathname);
    let answer = siteAnswer(language, url.pathname, PDF);
    if (answer !== "never" && answer.headers?.Location) {
      url = new URL(answer.headers.Location, url);
      answer = siteAnswer(language, url.pathname, PDF);
    }
    if (answer === "never") throw new DOMException("No answer", "TimeoutError");
    const response = new Response(answer.body === undefined ? null : Buffer.from(answer.body), {
      status: answer.status,
      headers: { "Content-Type": "text/html; charset=utf-8", ...answer.headers },
    });
    Object.defineProperty(response, "url", { value: url.href });
    return response as Awaited<ReturnType<PageFetch>>;
  };

async function setUp(language: SiteLanguage) {
  const heard: string[] = [];
  const started = await checkingCore(
    (line) => (line.includes("18%") ? "supported" : "not found"),
    undefined,
    {
      webPages: { fetch: siteFetch(language, heard) },
    },
  );
  const { core } = started;
  const folder = await core.createLibraryGroup({ name: "Briefing", description: "" });
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: false,
  });
  const add = async (name: string, bytes: Buffer) => {
    const path = join(await createSourceFolder(), name);
    await writeFile(path, bytes);
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("Not added.");
    await core.assignDocumentGroup(document.id, folder.id);
    return document;
  };
  return { ...started, folder, heard, add };
}

async function viewOf(core: Core, documentId: string, folderId: string) {
  const checkDoc = await core.readCheckDoc({ kind: "file", documentId });
  if (!checkDoc) throw new Error("The card has nothing to read.");
  const documents = await core.listDocuments();
  return evaluateFileCheck(checkDoc, {
    documents,
    keptCitationTexts: [],
    folderId,
    keptInside: null,
  });
}

beforeAll(buildAgentShim, 60_000);

// protects=pressing Check on a draft whose sources are links says how many linked pages are missing, all of them, before anything is fetched, and what is left once they are added; fails_when=a footnote's or the list's links aren't counted, a page added under an address that moved is still missing, or a page is fetched by itself
test.each(["en", "zh-CN"] as const)(
  "a briefing with 15 links: all are missing, then only those that couldn't be added (%s)",
  async (language) => {
    const { core, folder, heard, add } = await setUp(language);
    const file = await add("Briefing.docx", briefing(language, SITE));
    // Nothing to check against yet: the card opens all the same.
    await core.checkItem({ item: { kind: "file", documentId: file.id } });

    const before = await viewOf(core, file.id, folder.id);
    expect(before.linkedPages).toEqual(LINES[language].map(({ path }) => `${SITE}${path}`));
    expect(pagesNotAdded(before.linkedPages, await core.listDocuments())).toHaveLength(15);
    expect(heard).toEqual([]);

    const failed: Record<string, string> = {};
    for (const address of before.linkedPages) {
      const result = await core.saveWebPage({ address, folderId: folder.id });
      if (result.outcome === "failed") {
        failed[new URL(address).pathname] = result.failure.reason;
      } else await waitForProcessing(core, [result.document.id], 60_000);
    }
    expect(failed).toEqual({
      "/members": "needs-sign-in",
      "/meetings": "not-found",
      "/live": "not-text",
      "/paper": "cookie-notice",
      "/weather": "timed-out",
    });
    const missing = pagesNotAdded(before.linkedPages, await core.listDocuments());
    expect(missing.map((each) => new URL(each).pathname).sort()).toEqual(
      Object.keys(failed).sort(),
    );
  },
  60_000,
);

const HYPERLINK = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";

// protects=only pages the text itself rests on are offered; fails_when=a letterhead, a signature, a mail address, a paper's DOI or an address on this computer is counted
test("links outside the text, and those that aren't pages to add, aren't counted", async () => {
  const { core, folder, add } = await setUp("en");
  const rels: string[] = [];
  const link = (target: string, words: string) => {
    const id = `rIdLink${rels.length + 1}`;
    rels.push(
      `<Relationship Id="${id}" Type="${HYPERLINK}" Target="${target}" TargetMode="External"/>`,
    );
    return `<w:hyperlink r:id="${id}">${run(words, { u: true })}</w:hyperlink>`;
  };
  const file = await add(
    "Letter.docx",
    wordFile({
      headers: { rIdH1: paragraph("Kestrel Bay https://header.example/letterhead") },
      footers: { rIdF1: paragraph("https://footer.example/legal") },
      sectPr:
        '<w:headerReference w:type="default" r:id="rIdH1"/><w:footerReference w:type="default" r:id="rIdF1"/>',
      body: [
        paragraph(`${run("The ")}${link(`${SITE}/fares`, "single fare")}${run(" is £4.20.")}`),
        paragraph(
          `${run("The same page again: ")}${link(`http://kestrelbay.example/fares/`, "fares")}${run(".")}`,
        ),
        paragraph(
          "The timetable is at https://timetable.example/spring, says the office. The fares are elsewhere.",
        ),
        paragraph(
          ["The ferry runs daily.", "Best regards,", "Jo", "https://jo.example/one-paragraph"]
            .map((line) => run(line))
            .join("<w:r><w:br/></w:r>"),
        ),
        paragraph(
          `${run("Write to ")}${link("mailto:ann@kestrelbay.example", "Ann")}${run(" for more.")}`,
        ),
        paragraph(
          `${run("The ")}${link("http://192.168.1.4/admin", "router")}${run(" was replaced twice.")}`,
        ),
        paragraph(
          `${run("The ")}${link("http://intranet/pay", "pay table")}${run(" lists 57 people.")}`,
        ),
        paragraph(`${run("A study found a 14% fall")}${noteMark("endnote", 1)}${run(".")}`),
        paragraph(
          `${run("A ")}${link("https://doi.org/10.1000/xyz123", "paper")}${run(" found the same.")}`,
        ),
        paragraph("Best regards,"),
        paragraph("Jo Lindqvist"),
        paragraph("https://jo.example/about"),
      ].join(""),
      endnotes: note("endnote", 1, ["https://study.example/ferries"]),
      rels: rels.join(""),
    }),
  );
  await core.checkItem({ item: { kind: "file", documentId: file.id } });
  expect((await viewOf(core, file.id, folder.id)).linkedPages).toEqual([
    `${SITE}/fares`,
    "https://timetable.example/spring",
    "https://study.example/ferries",
  ]);

  const checkDoc = await core.readCheckDoc({ kind: "file", documentId: file.id });
  if (!checkDoc) throw new Error("The card has nothing to read.");
  const { root, doc } = parseCheckRoot(checkDoc.state);
  const bySentence: string[][] = [];
  root.descendants((node, at) => {
    const second = node.isTextblock ? node.textContent.indexOf("The fares are") : -1;
    if (second < 0) return true;
    const from = at + 1;
    bySentence.push(
      linkedPagesBetween(root, from, from + second),
      linkedPagesBetween(root, from + second, from + node.content.size),
    );
    return false;
  });
  doc.destroy();
  expect(bySentence).toEqual([["https://timetable.example/spring"], []]);
});

// protects=a sentence's card names the page that sentence links to, and the exported record says which day the page that backs it was saved; fails_when=a neighbour's or a list's links are taken for the sentence's, or the File column gives the address without the day
test.each(["en", "zh-CN"] as const)(
  "a sentence's own links, and the day its page was saved in the record (%s)",
  async (language) => {
    const { core, folder, add, press } = await setUp(language);
    const file = await add("Briefing.docx", briefing(language, SITE));
    const saved = await core.saveWebPage({ address: `${SITE}/cyclists`, folderId: folder.id });
    if (saved.outcome !== "saved") throw new Error("Not saved.");
    await waitForProcessing(core, [saved.document.id]);
    await press({ kind: "file", documentId: file.id });

    const checkDoc = await core.readCheckDoc({ kind: "file", documentId: file.id });
    if (!checkDoc) throw new Error("The card has nothing to read.");
    const { root, doc } = parseCheckRoot(checkDoc.state);
    const linked: Record<string, string[]> = {};
    root.descendants((node, at) => {
      if (!node.isTextblock) return true;
      const line = LINES[language].find(({ text }) => node.textContent.startsWith(text));
      if (line)
        linked[line.path] = linkedPagesBetween(root, at + 1, at + 1 + node.content.size).map(
          (each) => new URL(each).pathname,
        );
      return false;
    });
    doc.destroy();
    expect(linked).toEqual(
      Object.fromEntries(
        LINES[language].map(({ path, how }) => [path, how === "list" ? [] : [path]]),
      ),
    );

    const client = await connectToFileCheck(core, file.id);
    const record = readRecord({
      fragment: client.blocks,
      language,
      documents: await core.listDocuments(),
      kept: [],
      folderId: folder.id,
      title: "",
      t: (key, params) => translate(language, key, params),
      model: () => null,
      readQuote: (attributes) => attributes.quote ?? null,
      personId: null,
    });
    const files = JSON.stringify(record).match(/"file":"[^"]+"/g) ?? [];
    expect(files.length).toBeGreaterThan(0);
    const year = String(new Date().getFullYear());
    for (const each of files) {
      expect(each).toContain(`${SITE}/cyclists`);
      expect(each).toMatch(language === "en" ? /saved \d+ \w+ \d{4}/ : /保存于 ?\d{4}年/);
      expect(each).toContain(year);
    }
  },
  60_000,
);
