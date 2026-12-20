import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openFromAll } from "./all";
import {
  blocksUpdate,
  createDataFolder,
  dismissChatSetup,
  emit,
  frontMind,
  launchApp,
  type MindChild,
  markSteps,
  mindNode,
  newMind,
  openExample,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  useLocalChatModel,
} from "./app";

/*
 * The assistant writes into the open Mind with its lines in the page's own top margin: "Writing…"
 * while it goes, then the applied edit's line. The first line of text stays where it is.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const paragraph = (...children: MindChild[]) =>
  mindNode("paragraph", { id: randomUUID() }, children);
const cell = (kind: "tableHeader" | "tableCell", text: string) =>
  mindNode(kind, { colspan: 1, rowspan: 1 }, [paragraph(text)]);

const LONG_LINE =
  "The quarter was good, and every line of the report that follows says so at some length, so that this first paragraph runs over more than one line at the narrowest window.";

const MINDS = {
  "a long first line": () => [paragraph(LONG_LINE), paragraph("Sales rose and the margin held.")],
  "a heading first": () => [
    mindNode("heading", { id: randomUUID(), level: 2 }, ["Summary"]),
    paragraph("The quarter was good. Sales rose and the margin held."),
  ],
  "a table first": () => [
    mindNode("table", { id: randomUUID() }, [
      mindNode("tableRow", {}, [cell("tableHeader", "Quarter"), cell("tableHeader", "Margin")]),
      mindNode("tableRow", {}, [cell("tableCell", "Q3"), cell("tableCell", "Held")]),
    ]),
    paragraph("The quarter was good. Sales rose and the margin held."),
  ],
  "a nested list": () => [
    mindNode("bulletList", { id: randomUUID() }, [
      mindNode("listItem", {}, [paragraph("A nested list paragraph")]),
    ]),
    paragraph("The quarter was good. Sales rose and the margin held."),
  ],
} as const;

async function mindOf(window: Page, kind: keyof typeof MINDS): Promise<string> {
  const blocks = MINDS[kind]();
  const update = Array.from(blocksUpdate([...blocks]));
  const mindId = await window.evaluate(
    async ([change]) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: "Q3 review" });
      await core.applyMindUpdate(mind.id, new Uint8Array(change ?? []));
      await core.closeMind(mind.id);
      return mind.id;
    },
    [update] as const,
  );
  await openFromAll(window, "Q3 review", false);
  await expect(window.locator('[data-testid="mind-editor"]:visible')).toBeVisible();
  return mindId;
}

test("the first-run guide keeps the band's padding, so a Writing line shows above its first line and over no text", async () => {
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    fakeChat: true,
  });
  await openExample(window);
  await setWindowSize(app, window, 900, 800);
  await dismissChatSetup(window);
  const exampleId = await frontMind(window).getAttribute("data-mind-id");
  if (!exampleId) throw new Error("No Mind is in front.");
  const exampleTab = window.locator(`[data-testid="mind-tab"][data-mind-id="${exampleId}"]`);
  await newMind(window);
  await pointAndClick(window, exampleTab.locator("..").getByTestId("tab-close"));
  await markSteps(window, { seen: false });
  await expect(window.getByTestId("start-guide")).toBeVisible();
  const editor = window.locator('[data-testid="mind-editor"]:visible');
  const mindId = await frontMind(window).getAttribute("data-mind-id");
  if (!mindId) throw new Error("No Mind is in front.");

  await emit(app, "mind.writing", { mindId, place: { after: null } });
  const writing = editor.getByTestId("mind-writing");
  await expect(writing).toBeVisible();

  expect(
    await editor.evaluate((element) => ({
      paddingTop: getComputedStyle(element).paddingTop,
      minHeight: getComputedStyle(element).minHeight,
    })),
  ).toEqual({ paddingTop: "26px", minHeight: "0px" });
  const band = await writing.boundingBox();
  const editorBox = await editor.boundingBox();
  const first = await editor.locator(":scope > p").first().boundingBox();
  if (!band || !editorBox || !first)
    throw new Error("The writing line, the editor or the guide's first line has no box.");
  expect(band.y).toBeGreaterThanOrEqual(editorBox.y - 1);
  expect(band.y + band.height).toBeLessThanOrEqual(first.y + 1);
  await expect(window.getByTestId("start-guide")).toBeVisible();
  await app.close();
});

for (const [kind, label, selector, nestedText] of [
  ["a nested list", "list", "li p", "A nested list paragraph"],
  ["a table first", "table", "td p", "Q3"],
] as const) {
  test(`Writing over or after a nested ${label} paragraph uses the top-level Block edge in the page band without moving following text`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    await setWindowSize(app, window, 900, 800);
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    const mindId = await mindOf(window, kind);
    const editor = window.locator('[data-testid="mind-editor"]:visible');
    const nested = editor.locator(selector).filter({ hasText: nestedText });
    await expect(nested).toHaveCount(1);
    const nestedId = await nested.getAttribute("data-id");
    if (!nestedId) throw new Error(`The nested ${label} paragraph has no Block id.`);
    const following = editor.locator(":scope > p");
    await expect(following).toHaveCount(1);
    const followingTops = () =>
      following.evaluateAll((all) =>
        all.map((each) => Math.round(each.getBoundingClientRect().top)),
      );
    const writing = editor.getByTestId("mind-writing");

    for (const place of ["over", "after"] as const) {
      const before = await followingTops();
      await emit(app, "mind.writing", {
        mindId,
        place: place === "over" ? { over: nestedId } : { after: nestedId },
      });
      await expect(writing).toBeVisible();
      expect(await followingTops()).toEqual(before);
      const placement = await writing.evaluate((line, text) => {
        const editor = line.closest('[data-testid="mind-editor"]');
        const nested = [...(editor?.querySelectorAll("p") ?? [])].find(
          (each) => each.textContent === text,
        );
        if (!editor || !nested) return { relation: "missing", inBand: false };
        let top: Element = nested;
        while (top.parentElement && top.parentElement !== editor) top = top.parentElement;
        const band = line.getBoundingClientRect();
        const relation =
          line.parentElement !== editor
            ? "nested"
            : line.nextElementSibling === top
              ? "before"
              : line.previousElementSibling === top
                ? "after"
                : "top-level";
        return {
          relation,
          inBand:
            band.top >= editor.getBoundingClientRect().top - 1 &&
            band.bottom <= top.getBoundingClientRect().top + 1,
        };
      }, nestedText);
      expect(placement).toEqual({ relation: place === "over" ? "before" : "after", inBand: true });
      await emit(app, "mind.writing", { mindId, place: null });
      await expect(writing).toBeHidden();
      expect(await followingTops()).toEqual(before);
    }
    await app.close();
  });
}
