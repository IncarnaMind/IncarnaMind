/** What an export writes for a link in a Note, through the core's public interface. */

import type { JSONContent } from "@tiptap/core";
import { expect, test } from "vitest";
import { createTempDataFolder, startCore } from "../helpers/core";
import { unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";

const linked = (text: string, href: string): JSONContent => ({
  type: "text",
  text,
  marks: [{ type: "link", attrs: { href } }],
});

test("an export keeps web and e-mail links, and only the words of a link to a local file or a script", async () => {
  const core = startCore(await createTempDataFolder());
  const mind = await core.createMind({ title: "Tides" });
  writeMind(await connectToMind(core, mind.id), [
    {
      type: "paragraph",
      content: [
        linked("Tide tables", "https://tides.example/tables"),
        linked(" Ada", "mailto:ada@example.com"),
        linked(" 潮汐记录", "file:///home/ada/notes.txt"),
        linked(" Click here", "javascript:alert(1)"),
      ],
    },
  ]);
  const decode = (data: Uint8Array) => Buffer.from(data).toString("utf8");
  const markdown = decode((await core.exportMind(mind.id, { format: "markdown" })).data);
  const html = decode((await core.exportMind(mind.id, { format: "html" })).data);
  const word = [...unzip((await core.exportMind(mind.id, { format: "docx" })).data).values()]
    .map((part) => part.toString("utf8"))
    .join("\n");

  expect(markdown).toContain(
    "[Tide tables](https://tides.example/tables) [Ada](mailto:ada@example.com) 潮汐记录 Click here",
  );
  for (const written of [markdown, html, word]) {
    expect(written).toContain("https://tides.example/tables");
    expect(written).toContain("潮汐记录");
    expect(written).not.toContain("file:");
    expect(written).not.toContain("javascript:");
  }
});
