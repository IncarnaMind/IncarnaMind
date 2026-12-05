import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type Core, IMAGE_NODE, PICTURE_NODE } from "../../src/core";
import { exportPictureMaxWidth } from "../../src/renderer/src/editor/pictureResize";
import { wordFileOf, wordImportProgressOf } from "../../src/shared/wordFiles";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { gradientPng } from "../helpers/png";

async function importWord(core: Core, bytes: Buffer, name = "Brief.docx") {
  const folder = await createTempDataFolder();
  const path = join(folder, name);
  await writeFile(path, bytes);
  const result = await core.importWordFile({ path, origin: "own" });
  if (!result.ok) throw new Error(`Refused: ${result.refusal}`);
  const client = await connectToMind(core, result.mind.id);
  await new Promise<void>((resolve) => {
    const check = () => {
      if (wordFileOf(client.doc) && wordImportProgressOf(client.doc) === null) {
        client.doc.off("update", check);
        resolve();
      }
    };
    client.doc.on("update", check);
    check();
  });
  return { mindId: result.mind.id, client };
}

function findImage(nodes: readonly Record<string, unknown>[]): Record<string, unknown> | null {
  for (const node of nodes) {
    if (node.type === IMAGE_NODE || node.type === PICTURE_NODE) return node;
    const children = node.content;
    if (Array.isArray(children)) {
      const found = findImage(children as Record<string, unknown>[]);
      if (found) return found;
    }
  }
  return null;
}

describe("resized picture size survives Word export and import", () => {
  test("a resized Note picture keeps its width and height through Word export, import, resize and patch re-export", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const mind = await core.createMind({ title: "Picture size check" });
      const src = `data:image/png;base64,${gradientPng().toString("base64")}`;
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Picture size check" }],
        },
        { type: PICTURE_NODE, attrs: { src, alt: "Sensor reading", width: 240, height: 150 } },
      ]);
      await client.settled();

      // Export the native Note to Word and re-import it.
      const firstExport = await core.exportMind(mind.id, { format: "docx" });
      const imported = await importWord(
        core,
        Buffer.from(firstExport.data),
        "Picture size check.docx",
      );
      const firstJson = readMind(imported.client).toJSON() as {
        content?: Record<string, unknown>[];
      };
      const firstImage = findImage(firstJson.content ?? []);
      expect(firstImage?.attrs).toMatchObject({
        alt: "Sensor reading",
        width: 240,
        height: 150,
      });

      // Resize the imported picture inside the Word-backed Note, then export again (wordPatch) and re-import.
      const updated = structuredClone(firstJson.content ?? []);
      const imageNode = findImage(updated);
      expect(imageNode).not.toBeNull();
      if (imageNode) {
        imageNode.attrs = {
          ...(imageNode.attrs as Record<string, unknown>),
          width: 160,
          height: 100,
        };
      }
      writeMind(imported.client, updated);
      await imported.client.settled();

      const secondExport = await core.exportMind(imported.mindId, { format: "docx" });
      const reimported = await importWord(
        core,
        Buffer.from(secondExport.data),
        "Picture size check 2.docx",
      );
      const secondJson = readMind(reimported.client).toJSON() as {
        content?: Record<string, unknown>[];
      };
      const secondImage = findImage(secondJson.content ?? []);
      expect(secondImage?.attrs).toMatchObject({
        alt: "Sensor reading",
        width: 160,
        height: 100,
      });
    } finally {
      await core.close();
    }
  });

  for (const { paper, region, expectedWidth, expectedHeight, shape } of [
    { paper: "A4", region: "GB", expectedWidth: 602, expectedHeight: 301, shape: "wide" },
    { paper: "A4", region: "GB", expectedWidth: 602, expectedHeight: 1204, shape: "tall" },
    { paper: "Letter", region: "US", expectedWidth: 624, expectedHeight: 312, shape: "wide" },
    { paper: "Letter", region: "US", expectedWidth: 624, expectedHeight: 1248, shape: "tall" },
  ]) {
    test(`a ${shape} picture at the maximum ${paper} export width (${expectedWidth}x${expectedHeight}px) survives Word export and import unchanged`, async () => {
      const core = startCore(await createTempDataFolder(), { systemRegion: () => region });
      try {
        const mind = await core.createMind({ title: `Maximum width ${paper} ${shape}` });
        const maxWidth = exportPictureMaxWidth(await core.getPageSetup(mind.id));
        expect(maxWidth).toBe(expectedWidth);
        const src = `data:image/png;base64,${gradientPng().toString("base64")}`;
        const client = await connectToMind(core, mind.id);
        writeMind(client, [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: `Maximum width ${paper} ${shape}` }],
          },
          {
            type: PICTURE_NODE,
            attrs: {
              src,
              alt: "Full-width chart",
              width: expectedWidth,
              height: expectedHeight,
            },
          },
        ]);
        await client.settled();

        const exported = await core.exportMind(mind.id, { format: "docx" });
        const imported = await importWord(
          core,
          Buffer.from(exported.data),
          `Maximum width ${paper} ${shape}.docx`,
        );
        const importedJson = readMind(imported.client).toJSON() as {
          content?: Record<string, unknown>[];
        };
        const importedImage = findImage(importedJson.content ?? []);
        expect(importedImage?.attrs).toMatchObject({
          width: expectedWidth,
          height: expectedHeight,
        });
      } finally {
        await core.close();
      }
    });
  }
});
