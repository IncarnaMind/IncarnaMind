/** The address a page saved as a file names as its own (#5152). */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core/core/types";
import { savedAddress } from "../../src/core/documents/formats/savedAddress";
import { METADATA_CURRENT_SINCE } from "../../src/core/documents/metadataVersion";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder } from "../helpers/documents";

const PAGE = "https://www.kestrelbay.example/fares?year=2025&zone=1";
const saved = (head: string, before = "", body = "") =>
  `${before}<html><head><title>Fares</title>${head}</head><body>${body}<p>£4.20</p></body></html>`;
const canonical = '<link rel="canonical" href="https://www.kestrelbay.example/tickets">';

// protects=a saved page is known by the address it was saved from, else by the one its own head gives; fails_when=a copy goes unrecognised, or is taken for another page
test.each([
  ["Chrome's note", saved(canonical, `<!-- saved from url=(0052)${PAGE} -->\n`), PAGE],
  [
    "SingleFile's note",
    saved(canonical, `<!--\n Page saved with SingleFile \n url: ${PAGE} \n saved date: Mon -->`),
    PAGE,
  ],
  ["its canonical link", saved(`<link href='${PAGE.replace("&", "&amp;")}' rel=canonical>`), PAGE],
  [
    "its canonical link, its & written bare",
    saved('<link rel="canonical" href="https://www.kestrelbay.example/?q=1&copy=2">'),
    "https://www.kestrelbay.example/?q=1&copy=2",
  ],
  [
    "its canonical link after a comment and a script that name the body",
    saved(`<!-- the <body> --><script>const tag = "<body>";</script>${canonical}`),
    "https://www.kestrelbay.example/tickets",
  ],
  ["its og:url", saved(`<meta content="${PAGE.replace("&", "&amp;")}" property="og:url"/>`), PAGE],
  [
    "the canonical link before og:url",
    saved(`<meta property="og:url" content="https://www.kestrelbay.example/">${canonical}`),
    "https://www.kestrelbay.example/tickets",
  ],
  [
    "the head, where it was saved again from a file",
    saved(canonical, "<!-- saved from url=(0021)file:///C:/fares.html -->"),
    "https://www.kestrelbay.example/tickets",
  ],
])("a saved page is known by %s", (_how, html, address) => {
  expect(savedAddress(html)).toBe(address);
});

test.each([
  ["none", saved("")],
  ["an address without its site", saved('<link rel="canonical" href="/fares">')],
  ["one on this computer", saved('<link rel="canonical" href="http://localhost:3000/fares">')],
  ["one in a comment", saved(`<!-- ${canonical} -->`)],
  ["one in a script", saved(`<script>const a = '${canonical}';</script>`)],
  ["one in its text", saved("", "", canonical)],
])("a page that names %s has no address", (_what, html) => {
  expect(savedAddress(html)).toBeNull();
});

test("a page of tags left open is given up on at once", () => {
  for (const open of ["<link rel='", "<meta ", "<script>", "<!-- ", "<!-- saved from url="]) {
    const before = performance.now();
    expect(savedAddress(`<html><head>${open.repeat(200_000)}`)).toBeNull();
    expect(performance.now() - before).toBeLessThan(2000);
  }
});

// protects=a saved page added before its address was kept is known by it after an update, and no other file is read again for it; fails_when=only pages added from now on are recognised, or every Document's file is read again
test("a page added earlier has its address read once, in the background", async () => {
  const dataDir = await createTempDataFolder();
  const folder = await createSourceFolder();
  await writeFile(join(folder, "Fares.html"), saved(canonical));
  await writeFile(join(folder, "Minutes.md"), "The fare is £4.20.");
  const first = startCore(dataDir);
  await addAndProcess(first, [join(folder, "Fares.html"), join(folder, "Minutes.md")]);
  first.close();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  db.run("UPDATE documents SET saved_from = NULL, metadata_version = ?", [
    BigInt(METADATA_CURRENT_SINCE),
  ]);
  db.close();

  const core = startCore(dataDir);
  const read: string[] = [];
  core.on("document.status", ({ kind }) => read.push(kind));
  await vi.waitFor(async () => {
    const page = (await core.listDocuments()).find(({ kind }) => kind === "html");
    expect(page).toMatchObject({
      savedFrom: "https://www.kestrelbay.example/tickets",
      title: "Fares",
    });
  });
  expect(read).toEqual(["html"]);
});
