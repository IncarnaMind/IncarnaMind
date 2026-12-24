/** What a browser puts in the folder beside a page it saves isn't a Document of its own (#5152). */
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test } from "vitest";
import type { Core } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, linkAndProcess } from "../helpers/documents";
import { buildPdf } from "../helpers/pdf";

const PAGE = "<html><body><h1>Fares</h1><p>The single fare is £4.60.</p></body></html>";
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function savedPages() {
  const folder = await createSourceFolder();
  const put = async (...parts: [...string[], string | Uint8Array]) => {
    const contents = parts.pop() as string | Uint8Array;
    const path = join(folder, ...(parts as string[]));
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, contents);
    return path;
  };
  await put("Fares.html", PAGE);
  await put("Fares_files", "logo.png", PIXEL);
  await put("Fares_files", "saved_resource.html", "<p>An advertisement.</p>");
  await put("Fares_files", "site.css", "body{}");
  await put("Fares_files", "timetable.pdf", buildPdf([{ lines: ["The first boat is at 6.10."] }]));
  await put("票价.htm", PAGE);
  await put("票价.files", "图标.png", PIXEL);
  // No page of that name: the User's own folder.
  await put("Harbour_files", "pier.png", PIXEL);
  // A folder in it is no browser's: a report's charts.
  await put("Report.html", PAGE);
  await put("Report_files", "figure-html", "berths.png", PIXEL);
  return { folder, put };
}
const namesIn = async (core: Core) =>
  (await core.listDocuments()).map((each) => basename(each.path)).sort();

// protects=linking a folder of saved pages adds the pages and the User's files, not the logos, advertisements and frames saved with them; fails_when=one of those becomes a Document a sentence can be checked against
test("a Linked folder leaves out what a browser saved beside a page", async () => {
  const { folder } = await savedPages();
  const core = startCore(await createTempDataFolder());
  expect(await core.previewLinkedFolder(folder)).toMatchObject({ files: 6 });
  await linkAndProcess(core, folder);
  expect(await namesIn(core)).toEqual(
    ["Fares.html", "Report.html", "berths.png", "pier.png", "timetable.pdf", "票价.htm"].sort(),
  );
});

// protects=nothing of the User's Library goes away by itself; fails_when=a Document added from such a folder before is taken as gone once the folder is linked or looked at again
test("one added already stays, and so does one the User adds themselves", async () => {
  const { folder } = await savedPages();
  const core = startCore(await createTempDataFolder());
  const [logo] = await addAndProcess(core, [join(folder, "Fares_files", "logo.png")]);
  await linkAndProcess(core, folder);
  const kept = (await core.listDocuments()).find((each) => each.id === logo?.id);
  expect(kept).toMatchObject({ fileStatus: "available" });
  expect(await namesIn(core)).toContain("logo.png");
  expect(await namesIn(core)).not.toContain("saved_resource.html");
});

test("such a folder linked itself is read like any other", async () => {
  const { folder } = await savedPages();
  const core = startCore(await createTempDataFolder());
  await linkAndProcess(core, join(folder, "Fares_files"));
  expect(await namesIn(core)).toEqual(["logo.png", "saved_resource.html", "timetable.pdf"]);
});

test("a page still in iCloud keeps the files saved beside it out too", async () => {
  const { folder, put } = await savedPages();
  await put(".Tides.html.icloud", "placeholder\n");
  await put("Tides_files", "map.png", PIXEL);
  const core = startCore(await createTempDataFolder());
  await linkAndProcess(core, folder);
  expect(await namesIn(core)).not.toContain("map.png");
});
