import { appendFile, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  frontMind,
  launchApp,
  mindNode,
  removeDataFolder,
} from "./app";
import { makeNote } from "./stress/walkEngine";

test("selects a whole table before removing it", async () => {
  test.setTimeout(180_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  const output = join(test.info().outputDir, "table-selection.jsonl");
  await mkdir(test.info().outputDir, { recursive: true });
  const failures: string[] = [];
  try {
    await dismissChatSetup(window);
    for (const merged of [false, true])
      for (const context of ["body", "list", "cell"] as const)
        for (const side of ["before", "after"] as const) {
          for (const modifier of ["", process.platform === "darwin" ? "Alt+" : "Control+"]) {
            try {
              const cell = (id: string, words: string, colspan = 1) =>
                mindNode("tableCell", { colspan, rowspan: 1 }, [
                  mindNode("paragraph", { id }, [words]),
                ]);
              const target = mindNode("table", { id: "target" }, [
                mindNode(
                  "tableRow",
                  {},
                  merged ? [cell("a", "A north", 2)] : [cell("a", "A north"), cell("b", "B east")],
                ),
                mindNode("tableRow", {}, [cell("c", "C south"), cell("d", "D west")]),
              ]);
              const line = mindNode("paragraph", { id: "line" }, ["Neighbour paragraph."]);
              const pair = side === "before" ? [target, line] : [line, target];
              const blocks =
                context === "body"
                  ? pair
                  : context === "list"
                    ? [
                        mindNode("bulletList", {}, [
                          mindNode(
                            "listItem",
                            {},
                            side === "before"
                              ? [mindNode("paragraph", { id: "anchor" }, ["Anchor"]), ...pair]
                              : pair,
                          ),
                        ]),
                      ]
                    : [
                        mindNode("table", { id: "outer" }, [
                          mindNode("tableRow", {}, [mindNode("tableCell", {}, pair)]),
                        ]),
                      ];
              const id = await makeNote(window, `Grid ${merged} ${context} ${side}`, blocks);
              await openFromAllByKey(window, `mind:${id}`);
              const editor = frontMind(window).getByTestId("mind-editor");
              const table = editor.locator("table").filter({ hasText: "A north" }).last();
              await expect(table).toBeVisible();
              await editor.evaluate((dom, direction) => {
                const note = (dom as unknown as { editor: Editor }).editor;
                let at = -1;
                note.state.doc.descendants((node, pos) => {
                  if (node.isTextblock && node.attrs.id === "line")
                    at = pos + 1 + (direction === "after" ? node.content.size : 0);
                });
                if (at < 0) throw new Error("The paragraph is missing.");
                note.commands.focus(at);
              }, side);
              await focusSettled(window, editor);
              const before = await editor.evaluate((dom) =>
                (dom as unknown as { editor: Editor }).editor.getJSON(),
              );
              const key = `${modifier}${side === "before" ? "Backspace" : "Delete"}`;
              const read = async () => ({
                selection: await editor.evaluate((dom) =>
                  (dom as unknown as { editor: Editor }).editor.state.selection.toJSON(),
                ),
                total: await table.locator(":scope > tbody > tr > td, :scope > tr > td").count(),
                selected: await table
                  .locator(":scope > tbody > tr > td.selectedCell, :scope > tr > td.selectedCell")
                  .count(),
                highlights: await table
                  .locator(":scope > tbody > tr > td.selectedCell, :scope > tr > td.selectedCell")
                  .evaluateAll((cells) =>
                    cells.map((cell) => getComputedStyle(cell, "::after").backgroundColor),
                  ),
                content: await editor.evaluate((dom) =>
                  (dom as unknown as { editor: Editor }).editor.getJSON(),
                ),
              });
              await window.keyboard.press(key);
              await expect
                .poll(() =>
                  table
                    .locator(":scope > tbody > tr > td.selectedCell, :scope > tr > td.selectedCell")
                    .count(),
                )
                .toBe(merged ? 3 : 4);
              const first = await read();
              expect(first.selection.type).toBe("cell");
              expect(first.total).toBe(merged ? 3 : 4);
              expect(first.selected).toBe(first.total);
              expect(first.highlights).toHaveLength(first.total);
              for (const color of first.highlights)
                expect(color).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
              expect(first.content).toEqual(before);
              await window.keyboard.press(key);
              const second = await read();
              expect(JSON.stringify(second.content)).not.toContain('"id":"target"');
              await window.keyboard.press("ControlOrMeta+z");
              await expect
                .poll(() =>
                  editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.getJSON()),
                )
                .toEqual(before);
              const undone = await editor.evaluate((dom) =>
                (dom as unknown as { editor: Editor }).editor.getJSON(),
              );
              await appendFile(
                output,
                `${JSON.stringify({ merged, context, side, modifier, before, first, second, undone })}\n`,
              );
            } catch (error) {
              const message = error instanceof Error ? error.message.slice(0, 1000) : String(error);
              failures.push(`${merged} ${context} ${side} ${modifier}: ${message}`);
              await appendFile(
                output,
                `${JSON.stringify({ merged, context, side, incomplete: message })}\n`,
              );
            }
          }
        }
    await test
      .info()
      .attach("table-selection", { path: output, contentType: "application/x-ndjson" });
    expect(failures).toEqual([]);
  } finally {
    await app.close();
    await removeDataFolder(data);
    await removeDataFolder(home);
  }
});
