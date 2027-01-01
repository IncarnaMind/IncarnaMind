import { expect, test } from "vitest";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";
import { importWordBytes } from "../helpers/wordMinds";

test("restoring a PDF Citation keeps a page held in its Location", async () => {
  const core = startCore(await createTempDataFolder());
  const sources = await createTempDataFolder();
  const [pdf] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Pages.pdf",
      buildPdf([
        { lines: ["First fact was verified on Monday."] },
        { lines: ["Second fact was verified on Tuesday."] },
      ]),
    ),
  ]);
  expect(pdf).toBeDefined();
  if (!pdf) return;
  const mind = await core.createMind({ title: "Report" });
  await core.setMindCitationStyle(mind.id, "oscola");
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Second." },
        {
          type: "citation",
          attrs: {
            documentId: pdf.id,
            documentName: pdf.name,
            contentHash: pdf.contentHash,
            location: { kind: "page", from: 2, to: 2 },
            quote: "Second fact was verified on Tuesday.",
            check: "found",
            checkReason: null,
          },
        },
      ],
    },
  ]);
  await client.settled();
  const bytes = (await core.exportMind(mind.id, { format: "docx" })).data;
  const imported = await importWordBytes(core, await createTempDataFolder(), Buffer.from(bytes), {
    origin: "own",
    addOriginal: false,
  });
  const found: unknown[] = [];
  readMind(imported.client).descendants((node) => {
    if (node.type.name === "citation") found.push(node.attrs.location);
  });
  expect(found).toEqual([{ kind: "page", from: 2, to: 2 }]);
});
