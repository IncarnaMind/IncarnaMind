import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { Document } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import { allItem, documentInAll, fromAllItemMenu, openAll } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Which Notes cite a Document (#345): Get info's "Cited in" row, its list opening each Note at its
 * first Citation of the Document, and the delete line saying how many Notes cite what went. Each
 * test saves the window at 1440 and 900 wide.
 */

const PRIMARY = "ControlOrMeta";

const LEASE = buildPdf([{ lines: ["Lease", "The rent is 1,200 a month, due on the first."] }]);
const DEPOSIT = buildPdf([
  { lines: ["Deposit", "The deposit is held for the length of the lease."] },
]);

const NOTES = {
  en: ["Flat budget", "Move-in checklist", "Letter to the landlord"],
  "zh-CN": ["租房预算", "入住清单", "给房东的信"],
} as const;

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

async function still(window: Page, name: string): Promise<void> {
  await motionSettled(window);
  await window.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

/** A Note made as the User makes one, with a sentence citing the Document; its id. */
async function noteCiting(window: Page, title: string, lease: Document): Promise<string> {
  await newMind(window);
  const pane = frontMind(window);
  const id = (await pane.getAttribute("data-mind-id")) ?? "";
  await pane.getByTestId("mind-editor").evaluate(
    (dom, { documentId, contentHash }) => {
      (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "The rent is 1,200 a month." },
            {
              type: "citation",
              attrs: {
                passageId: "passage-1",
                documentId,
                documentName: "Lease",
                contentHash,
                pageFrom: 1,
                pageTo: 1,
                location: null,
                quote: "The rent is 1,200 a month, due on the first.",
                check: "found",
                checkReason: null,
              },
            },
          ],
        },
      ]);
    },
    { documentId: lease.id, contentHash: lease.contentHash },
  );
  await (await coreOf(window)).evaluate((core, [mindId, name]) => core.renameMind(mindId, name), [
    id,
    title,
  ] as const);
  return id;
}

async function openInfo(window: Page, name: string) {
  await openAll(window);
  await documentInAll(window, name).getByTestId("all-open").focus();
  await window.keyboard.press(`${PRIMARY}+i`);
  const panel = window.getByTestId("info-panel");
  await expect(panel).toBeVisible();
  return panel;
}

for (const language of ["en", "zh-CN"] as const) {
  test(`Get info says which Notes cite a Document and opens each at its Citation; deleting it says how many, and Undo brings their Citations back (${language})`, async () => {
    test.setTimeout(300_000);
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    await writeFile(join(sources, "Lease.pdf"), LEASE);
    await writeFile(join(sources, "Deposit.pdf"), DEPOSIT);
    const { app, window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Lease.pdf"), join(sources, "Deposit.pdf")]);
    const documents = await (await coreOf(window)).evaluate((core) => core.listDocuments());
    const lease = documents.find((each) => each.name === "Lease");
    if (!lease) throw new Error("Lease wasn't added.");

    let panel = await openInfo(window, "Lease");
    await expect(panel.getByTestId("info-folder")).toBeVisible();
    await expect(panel.getByTestId("info-cited-in")).toHaveCount(0);
    for (const [width, height] of [
      [1440, 900],
      [900, 640],
    ] as const) {
      await setWindowSize(app, window, width, height);
      await expect
        .poll(async () => {
          const box = await panel.boundingBox();
          return (
            box !== null && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height
          );
        })
        .toBe(true);
      await still(window, `345-${language}-${width}-panel-not-cited`);
    }
    await window.keyboard.press("Escape");
    await setWindowSize(app, window, 1440, 900);

    const [first, second, third] = NOTES[language];
    const ids: string[] = [];
    for (const title of [first, second, third]) ids.push(await noteCiting(window, title, lease));

    panel = await openInfo(window, "Lease");
    const count = panel.getByTestId("info-cited-in-count");
    await expect(count).toHaveText(t("info.citedIn.notes.other", { count: "3" }));
    await expect(panel.locator("dt", { hasText: t("info.citedIn") })).toBeVisible();
    await pointAndClick(window, count);
    const list = panel.getByTestId("info-cited-in-notes");
    await expect(list.getByRole("button")).toHaveText([third, second, first]);
    for (const [width, height] of [
      [1440, 900],
      [900, 640],
    ] as const) {
      await setWindowSize(app, window, width, height);
      await expect
        .poll(async () => {
          const box = await panel.boundingBox();
          return (
            box !== null && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height
          );
        })
        .toBe(true);
      await still(window, `345-${language}-${width}-panel-cited-in`);
    }
    await setWindowSize(app, window, 1440, 900);

    // Each opens its Note with its Citation of the Document selected, closing the panel.
    await pointAndClick(window, list.getByRole("button", { name: second }));
    await expect(panel).toBeHidden();
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect
      .poll(() =>
        editor.evaluate((dom) => {
          const { selection } = (dom as unknown as { editor: Editor }).editor.state;
          const node =
            "node" in selection
              ? (selection.node as { type: { name: string }; attrs: Record<string, unknown> })
              : null;
          return node ? `${node.type.name}:${node.attrs.documentId}` : null;
        }),
      )
      .toBe(`citation:${lease.id}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", ids[1] ?? "");
    const chip = frontMind(window).getByTestId("citation-chip");
    const before = await chip.getAttribute("data-check");

    // A Note in Recently deleted cites nothing; restored, it counts again.
    await (await coreOf(window)).evaluate((core, mindId) => core.deleteMind(mindId), ids[2] ?? "");
    panel = await openInfo(window, "Lease");
    await expect(panel.getByTestId("info-cited-in-count")).toHaveText(
      t("info.citedIn.notes.other", { count: "2" }),
    );
    await window.keyboard.press("Escape");
    await (await coreOf(window)).evaluate(
      (core, mindId) => core.restore([{ kind: "mind", id: mindId }]),
      ids[2] ?? "",
    );

    // A Document nothing cites has no row.
    panel = await openInfo(window, "Deposit");
    await expect(panel.getByTestId("info-folder")).toBeVisible();
    await expect(panel.getByTestId("info-cited-in")).toHaveCount(0);
    await window.keyboard.press("Escape");

    // Deleted, the line says so, and asks nothing.
    await openAll(window);
    await fromAllItemMenu(window, allItem(window, "Lease"), "document.delete");
    const message = window.getByTestId("undo-line").getByTestId("undo-message");
    await expect(message).toHaveText(
      t("object.withCitedIn", {
        said: t("object.deleted", { name: "Lease" }),
        cited: t("object.citedIn", { count: "3" }),
      }),
    );
    await expect(window.locator("dialog[open]")).toHaveCount(0);
    for (const [width, height] of [
      [1440, 900],
      [900, 640],
    ] as const) {
      await setWindowSize(app, window, width, height);
      await expect(message).toBeVisible();
      await still(window, `345-${language}-${width}-delete-line`);
    }
    await setWindowSize(app, window, 1440, 900);

    await window.keyboard.press(`${PRIMARY}+z`);
    await expect(allItem(window, "Lease")).toBeVisible();
    panel = await openInfo(window, "Lease");
    await expect(panel.getByTestId("info-cited-in-count")).toHaveText(
      t("info.citedIn.notes.other", { count: "3" }),
    );
    await pointAndClick(window, count);
    await pointAndClick(window, list.getByRole("button", { name: second }));
    await expect(panel).toBeHidden();
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", ids[1] ?? "");
    await expect.poll(() => chip.getAttribute("data-check")).toBe(before);

    // Deleting several Documents at once counts each citing Note once, and Undo restores them.
    const deposit = documents.find((each) => each.name === "Deposit");
    if (!deposit) throw new Error("Deposit wasn't added.");
    await frontMind(window)
      .getByTestId("mind-editor")
      .evaluate(
        (dom, { documentId, contentHash }) => {
          (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "The deposit is held." },
                {
                  type: "citation",
                  attrs: {
                    passageId: "passage-2",
                    documentId,
                    documentName: "Deposit",
                    contentHash,
                    pageFrom: 1,
                    pageTo: 1,
                    location: null,
                    quote: "The deposit is held for the length of the lease.",
                    check: "found",
                    checkReason: null,
                  },
                },
              ],
            },
          ]);
        },
        { documentId: deposit.id, contentHash: deposit.contentHash },
      );
    await expect
      .poll(async () =>
        (await coreOf(window)).evaluate(
          (core, id) =>
            core
              .listCitedIn()
              .then((all) => all.some((n) => n.cited.some((c) => c.documentId === id))),
          deposit.id,
        ),
      )
      .toBe(true);
    await openAll(window);
    await pointAndClick(window, allItem(window, "Lease").getByTestId("all-open"), {
      modifiers: [PRIMARY],
    });
    await pointAndClick(window, allItem(window, "Deposit").getByTestId("all-open"), {
      modifiers: [PRIMARY],
    });
    await fromAllItemMenu(window, allItem(window, "Lease"), "document.delete");
    await expect(message).toHaveText(
      t("object.withCitedIn", {
        said: t("object.deleted.documents", { count: "2" }),
        cited: t("object.citedIn.several", { count: "3" }),
      }),
    );
    await window.keyboard.press(`${PRIMARY}+z`);
    await expect(allItem(window, "Lease")).toBeVisible();
    await expect(allItem(window, "Deposit")).toBeVisible();
  });
}
