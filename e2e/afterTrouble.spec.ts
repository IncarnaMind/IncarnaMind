import { existsSync } from "node:fs";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { FakeScanScript } from "../src/core/documents/scan/fake";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import { buildPdf } from "../tests/helpers/pdf";
import { paragraph, wordFile } from "../tests/helpers/word";
import { expectDocumentStatus, openDocumentFromAll } from "./all";
import {
  capture,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  runCommandNamed,
  useLocalChatModel as selectLocalChatModel,
  setLanguage,
  setWindowSize,
  transcriptSaved,
} from "./app";

/*
 * What IncarnaMind offers after something went wrong or was left unfinished, each offer pressed as
 * a person would and looked at for what it did (#332), at the width of a small laptop.
 */

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  for (const dir of [dataDir, sources]) await removeDataFolder(dir);
});

const theMeeting = async (window: Page) =>
  (await coreOf(window)).evaluate(async (core) => (await core.listMeetings())[0] ?? null);

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);

  // protects=a shared window that couldn't be read offers another try, notes filled in while another page is in front are one press away, and a Transcript whose speakers weren't told apart still opens (#332); fails_when=a press does nothing or opens something else; no_claim=why a real model or window fails, which the test's stand-ins are told to.
  test(`a call's offers after a window it couldn't read, notes filled in elsewhere and speakers not told apart (${language})`, async () => {
    test.setTimeout(150_000);
    const page = join(sources, "deck.html");
    await writeFile(
      page,
      '<!doctype html><title>Pricing deck</title><body style="font: 40px sans-serif">$45 a seat</body>',
    );
    const scans = join(sources, "scans.json");
    const unread = Array.from({ length: 20 }, (_, at) => [at + 1, { fail: "The model stopped." }]);
    await writeFile(scans, JSON.stringify({ pages: Object.fromEntries(unread) }));
    const first = await launchApp(dataDir, { fakeChat: true, sharedWindow: page, scans });
    let mindId: string | undefined;
    let meetingId: string | undefined;
    try {
      const { app, window } = first;
      await setWindowSize(app, window, 1024, 700);
      await dismissChatSetup(window);
      await selectLocalChatModel(window);
      await setLanguage(window, language);
      await recordMeeting(window);

      const line = window.getByTestId("meeting-screen-line");
      const picker = window.getByTestId("screen-picker");
      await pointAndClick(window, line.getByTestId("meeting-screen-choose"));
      await pointAndClick(window, picker.getByTestId("screen-picker-window"));
      await pointAndClick(window, picker.getByTestId("screen-picker-read"));
      await expect(line).toHaveAttribute("data-problem", "failed", { timeout: 20_000 });
      await capture(window, `screen-failed-${language}`);
      await pointAndClick(window, line.getByTestId("meeting-screen-retry"));
      await expect(picker.getByTestId("screen-picker-window")).toHaveText("Pricing deck");
      await pointAndClick(
        window,
        picker.getByRole("button", { name: t("meetings.screen.picker.cancel") }),
      );
      await expect(picker).toBeHidden();

      // Its Note closed and the call stopped from ⌘K: the notes are filled in out of sight.
      await firstTranscriptLine(window);
      const notes = window.getByTestId("mind-editor");
      await pointAndClick(window, notes);
      await window.keyboard.type("Pricing");
      const tab = window.locator('[data-testid="mind-tab"][aria-selected="true"]');
      const name = (await tab.textContent()) ?? "";
      ({ mindId, id: meetingId } = (await theMeeting(window)) ?? {});
      await window.keyboard.press("ControlOrMeta+w");
      await expect(notes).toHaveCount(0);
      await runCommandNamed(window, "meeting.stop", "meetings.command.stop");
      await expect.poll(async () => (await theMeeting(window))?.status).toBe("stopped");
      const show = window.getByTestId("meeting-fill-show");
      await expect(show).toBeVisible({ timeout: 40_000 });
      await capture(window, `notes-filled-elsewhere-${language}`);
      await pointAndClick(window, show);
      await expect(tab).toContainText(name);
      await expect(notes.locator(".generated-text").first()).toBeVisible();
      await transcriptSaved(window);
    } finally {
      await first.app.close();
    }

    const record = join(dataDir, "Transcripts", `${meetingId}.json`);
    const saved = JSON.parse(await readFile(record, "utf8"));
    await writeFile(record, JSON.stringify({ ...saved, speakers: "failed" }));
    const next = await launchApp(dataDir);
    try {
      const { app, window } = next;
      await setWindowSize(app, window, 1024, 700);
      await window.locator(`[data-testid="mind-tab"][data-mind-id="${mindId}"]`).click();
      const open = window.getByTestId("meeting-transcript-open");
      await expect(open).toHaveText(t("meetings.transcript.open"));
      await capture(window, `speakers-not-told-apart-${language}`);
      await pointAndClick(window, open);
      await expect(
        window.getByTestId("meeting-sheet").getByTestId("transcript-line").first(),
      ).toBeVisible();
    } finally {
      await next.app.close();
    }
  });
}

// protects=a scanned page that couldn't be read is named above the PDF, and Try again reads it (#332); fails_when=Try again reads nothing, or the line stays after the page is read; no_claim=why the real model fails on a page, which the stand-in is told to.
test("a scan with a page that couldn't be read says which, and Try again reads it", async () => {
  const script = join(sources, "scans.json");
  const read: FakeScanScript = {
    pages: { 1: { lines: ["The quay is 3 km long."] }, 2: { lines: ["Moorings cost £40."] } },
  };
  const failing: FakeScanScript = { pages: { ...read.pages, 2: { fail: "The model stopped." } } };
  await writeFile(script, JSON.stringify(failing));
  const file = join(sources, "Scan.pdf");
  const picture = (id: string) => readFile(join(__dirname, "../tests/fixtures/scans", `${id}.jpg`));
  await writeFile(
    file,
    buildPdf([{ scan: await picture("en-clean") }, { scan: await picture("en-noisy") }]),
  );
  const first = await launchApp(dataDir, { scans: script });
  try {
    await dismissChatSetup(first.window);
    await first.window.getByTestId("add-documents-input").setInputFiles([file]);
    await expectDocumentStatus(first.window, "Scan", "failed", { timeout: 30_000 });
  } finally {
    await first.app.close();
  }

  await writeFile(script, JSON.stringify(read));
  const { app, window } = await launchApp(dataDir, { scans: script });
  try {
    // The pages are read, so the Document is named after its first line.
    await openDocumentFromAll(window, "The quay is");
    const line = window.getByTestId("viewer").getByTestId("scan-unread");
    await expect(line).toContainText("2");
    await capture(window, "scan-page-unread");
    await pointAndClick(window, line.getByTestId("scan-retry"));
    await expect(line).toHaveCount(0);
    await expectDocumentStatus(window, "Scan", "ready", { timeout: 30_000 });
    await expect
      .poll(async () =>
        (await coreOf(window)).evaluate(
          async (core) => (await core.searchDocumentText("Moorings")).length,
        ),
      )
      .toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});

/** A program that answers as LibreOffice does: a file's copy is the one of its name in `copies`. */
async function installLibreOffice(folder: string, copies: string): Promise<void> {
  const program = join(folder, "soffice");
  await writeFile(
    program,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "LibreOffice 25.2.0.3"; exit 0; fi
while [ $# -gt 1 ]; do
  if [ "$1" = "--outdir" ]; then out="$2"; fi
  shift
done
name=$(basename "$1")
cp "${copies}/\${name%.*}.docx" "$out/\${name%.*}.docx"
`,
  );
  await chmod(program, 0o755);
}

// protects=Convert with LibreOffice from a file skipped as it was added, from a Document whose name hides an older format, whose copy then opens, and from Import a Word file… (#332); fails_when=a press adds no copy, the viewer stays on the file that can't be read, or the import stays refused; no_claim=what the real LibreOffice makes of a file.
test("an older Word file is converted from each place that offers it", async () => {
  test.skip(
    process.platform !== "linux" || existsSync("/usr/bin/soffice"),
    "The stand-in is found on the PATH, which only Linux without LibreOffice gets to.",
  );
  const bin = await createDataFolder();
  const copies = await createDataFolder();
  await writeFile(
    join(copies, "Lease.docx"),
    wordFile({ body: paragraph("Rent is due monthly.") }),
  );
  await writeFile(join(copies, "Renewal.docx"), wordFile({ body: paragraph("Renewed in June.") }));
  await installLibreOffice(bin, copies);
  const older = join(sources, "Lease.doc");
  const hidden = join(sources, "Renewal.docx");
  const legacy = Buffer.concat([
    Buffer.from("d0cf11e0a1b11ae1", "hex"),
    Buffer.alloc(2040),
    Buffer.from("WordDocument", "utf16le"),
    Buffer.alloc(1000),
  ]);
  for (const path of [older, hidden]) await writeFile(path, legacy);
  const { app, window } = await launchApp(dataDir, {
    extraEnv: { PATH: `${bin}:${process.env.PATH ?? ""}` },
  });
  const convertedFrom = async () =>
    (await coreOf(window)).evaluate(async (core) =>
      (await core.listDocuments()).flatMap((each) => each.convertedFrom ?? []).sort(),
    );
  try {
    await setWindowSize(app, window, 1024, 700);
    await dismissChatSetup(window);
    await window.getByTestId("add-documents-input").setInputFiles([older, hidden]);
    const sidebar = window.getByTestId("sidebar");
    // Both files are through, so the lines above Settings have stopped moving.
    await expect(sidebar.getByTestId("undo-line")).toContainText("1 couldn’t be read");
    const skipped = sidebar.getByTestId("skipped-files");
    await pointAndClick(window, skipped.getByTestId("skipped-files-show"));
    await expect(skipped.getByTestId("skipped-convert")).toBeVisible();
    await capture(window, "skipped-convert");
    await pointAndClick(window, skipped.getByTestId("skipped-convert"));
    await expect(skipped).toHaveCount(0);
    await expect.poll(convertedFrom).toEqual(["Lease.doc"]);

    await openDocumentFromAll(window, "Renewal");
    await capture(window, "viewer-convert");
    await pointAndClick(window, window.getByTestId("viewer").getByTestId("viewer-fix-convert"));
    await expect(window.getByTestId("viewer").getByText("Renewed in June.")).toBeVisible();
    await capture(window, "viewer-converted");
    expect(await convertedFrom()).toEqual(["Lease.doc", "Renewal.docx"]);

    await interceptOpenDialog(app, older);
    const dialog = await importWordFromMenu(window);
    await expect(dialog.getByTestId("word-import-refusal")).toBeVisible();
    await capture(window, "import-convert");
    await pointAndClick(window, dialog.getByTestId("word-import-convert"));
    await pointAndClick(window, dialog.getByTestId("word-import-confirm"));
    await expect(dialog).toBeHidden();
    await expect(window.locator('[data-testid="mind-editor"]:visible')).toContainText(
      "Rent is due monthly.",
    );
  } finally {
    await app.close();
    for (const dir of [bin, copies]) await removeDataFolder(dir);
  }
});
