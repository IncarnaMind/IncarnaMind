import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  MindReadOnlyError,
} from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";

/* The version before hand-resized tables (#4045): newest content schema set back to 67. */
vi.mock("../../src/core/api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  CONTENT_SCHEMA_VERSION: 67,
}));

/** The content schema version that introduced `table.align`, `tableRow.height` and `tableRow.heightRule`. */
const TABLE_DIMENSIONS_VERSION = 68;

const tableAndRowOf = (doc: Y.Doc) => {
  const table = doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
  if (!(table instanceof Y.XmlElement) || table.nodeName !== "table") {
    throw new Error("No table.");
  }
  const row = table.get(0);
  if (!(row instanceof Y.XmlElement) || row.nodeName !== "tableRow") {
    throw new Error("No tableRow.");
  }
  return { table, row };
};

describe("a version from before hand-resized tables (#4045)", () => {
  test("opens a Mind with table alignment and row heights read-only, so its editor can't strip them", async () => {
    expect(CONTENT_SCHEMA_VERSION).toBe(67);
    const core = startCore(await createTempDataFolder());
    try {
      const mind = await core.createMind({ title: "Sized table" });
      const written = new Y.Doc();
      const table = new Y.XmlElement("table");
      table.setAttribute("id", "table-1");
      table.setAttribute("align", "center");
      const row = new Y.XmlElement("tableRow");
      row.setAttribute("height", 40 as unknown as string);
      row.setAttribute("heightRule", "exact");
      const cell = new Y.XmlElement("tableCell");
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", "p-1");
      p.insert(0, [new Y.XmlText("Cell")]);
      cell.insert(0, [p]);
      row.insert(0, [cell]);
      table.insert(0, [row]);
      written.getXmlFragment(MIND_CONTENT_FIELD).push([table]);
      written.getMap(MIND_SETTINGS_FIELD).set(CONTENT_SCHEMA_VERSION_KEY, TABLE_DIMENSIONS_VERSION);
      await core.applyMindUpdate(mind.id, Y.encodeStateAsUpdate(written));

      const opened = await core.openMind(mind.id);
      expect(opened.access).toBe("read-only");

      const doc = new Y.Doc();
      Y.applyUpdate(doc, opened.state);
      const sent: Uint8Array[] = [];
      doc.on("update", (update: Uint8Array) => sent.push(update));
      const { table: loadedTable, row: loadedRow } = tableAndRowOf(doc);
      doc.transact(() => {
        loadedTable.removeAttribute("align");
        loadedRow.removeAttribute("height");
        loadedRow.removeAttribute("heightRule");
      });
      const [update] = sent;
      if (!update) throw new Error("Nothing sent.");
      await expect(core.applyMindUpdate(mind.id, update)).rejects.toThrow(MindReadOnlyError);

      const after = new Y.Doc();
      Y.applyUpdate(after, (await core.openMind(mind.id)).state);
      const kept = tableAndRowOf(after);
      expect(kept.table.getAttribute("align")).toBe("center");
      expect(kept.row.getAttribute("height")).toBe(40);
      expect(kept.row.getAttribute("heightRule")).toBe("exact");
    } finally {
      await core.close();
    }
  });
});
