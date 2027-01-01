import { appendFile, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  mindNode,
  removeDataFolder,
} from "./app";
import { makeNote } from "./stress/walkEngine";

test("keys at a paragraph and table boundary", async () => {
  test.setTimeout(180_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  const output = join(test.info().outputDir, "table-boundaries.jsonl");
  await mkdir(test.info().outputDir, { recursive: true });
  const failures: string[] = [];
  try {
    await dismissChatSetup(window);
    for (const context of ["body", "list", "cell"] as const)
      for (const side of ["before", "after"] as const)
        for (const text of ["", "Kept text."]) {
          try {
            const target = mindNode("table", { id: "target" }, [
              mindNode("tableRow", {}, [
                mindNode("tableCell", {}, [
                  mindNode("paragraph", { id: "table-line" }, ["Table words."]),
                ]),
              ]),
            ]);
            const line = mindNode("paragraph", { id: "line" }, text ? [text] : []);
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
            const id = await makeNote(window, `Table ${context} ${side} ${text}`, blocks);
            await openFromAllByKey(window, `mind:${id}`);
            const editor = frontMind(window).getByTestId("mind-editor");
            await expect(editor).toContainText("Table words.");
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
            const read = () =>
              editor.evaluate((dom) => {
                const note = (dom as unknown as { editor: Editor }).editor;
                const selected = note.state.selection as typeof note.state.selection & {
                  node?: { type: { name: string } };
                };
                return {
                  content: note.getJSON(),
                  selection: selected.constructor.name,
                  selected: selected.node?.type.name ?? null,
                };
              });
            const before = await read();
            const key = side === "before" ? "Backspace" : "Delete";
            await window.keyboard.press(key);
            const first = await read();
            await window.keyboard.press(key);
            const second = await read();
            await appendFile(
              output,
              `${JSON.stringify({ context, side, text, before, first, second })}\n`,
            );
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            failures.push(`${context} ${side} ${text}: ${message}`);
            await appendFile(
              output,
              `${JSON.stringify({ context, side, text, incomplete: message })}\n`,
            );
          }
        }
    await test
      .info()
      .attach("table-boundaries", { path: output, contentType: "application/x-ndjson" });
    expect(failures).toEqual([]);
  } finally {
    await app.close();
    await removeDataFolder(data);
    await removeDataFolder(home);
  }
});
