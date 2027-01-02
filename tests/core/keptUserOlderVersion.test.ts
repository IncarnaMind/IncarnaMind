import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  KEPT_USER_MARK,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  MindReadOnlyError,
  PROPOSAL_INSERT_MARK,
} from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";

/*
 * Build 76 predates `KEPT_USER_MARK` on waiting rewrites. A build at content schema version 76
 * opens a version-77 Note read-only so editing cannot strip `keptUser` on write, while older
 * version-76 Notes remain writable unchanged.
 */
const real = vi.hoisted(() => ({ version: 0 }));

vi.mock("../../src/core/api", async (importOriginal) => {
  const actual = await importOriginal<{ CONTENT_SCHEMA_VERSION: number }>();
  real.version = actual.CONTENT_SCHEMA_VERSION;
  return { ...actual, CONTENT_SCHEMA_VERSION: 76 };
});

function mindWithKeptUser(): Y.Doc {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.setAttribute("id", "block-1");
  const text = new Y.XmlText();
  text.insert(0, "Unchanged User words.", {
    [PROPOSAL_INSERT_MARK]: { id: "prop-1", request: "req-1" },
    [KEPT_USER_MARK]: {},
  });
  paragraph.insert(0, [text]);
  doc.getXmlFragment(MIND_CONTENT_FIELD).push([paragraph]);
  doc.getMap(MIND_SETTINGS_FIELD).set(CONTENT_SCHEMA_VERSION_KEY, real.version);
  return doc;
}

function olderMindAt76(): Y.Doc {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.setAttribute("id", "block-old");
  const text = new Y.XmlText();
  text.insert(0, "Ordinary version 76 paragraph.");
  paragraph.insert(0, [text]);
  doc.getXmlFragment(MIND_CONTENT_FIELD).push([paragraph]);
  doc.getMap(MIND_SETTINGS_FIELD).set(CONTENT_SCHEMA_VERSION_KEY, 76);
  return doc;
}

describe("a version 76 build reading a version 77 Note with KEPT_USER_MARK", () => {
  test("opens the version-77 Note read-only and keeps version-76 Notes writable unchanged", async () => {
    expect(real.version).toBeGreaterThanOrEqual(77);
    expect(CONTENT_SCHEMA_VERSION).toBe(76);
    const core = startCore(await createTempDataFolder());
    try {
      const newer = await core.createMind({ title: "Waiting Rewrite" });
      await core.applyMindUpdate(newer.id, Y.encodeStateAsUpdate(mindWithKeptUser()));
      const openedNewer = await core.openMind(newer.id);
      expect(openedNewer.access).toBe("read-only");

      const checkDoc = new Y.Doc();
      Y.applyUpdate(checkDoc, openedNewer.state);
      const p = checkDoc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
      const t = p instanceof Y.XmlElement ? p.get(0) : null;
      expect(t instanceof Y.XmlText ? t.toDelta()[0]?.attributes?.[KEPT_USER_MARK] : null).toEqual(
        {},
      );
      await expect(core.applyMindUpdate(newer.id, Y.encodeStateAsUpdate(checkDoc))).rejects.toThrow(
        MindReadOnlyError,
      );
      checkDoc.destroy();

      const older = await core.createMind({ title: "Older Note" });
      await core.applyMindUpdate(older.id, Y.encodeStateAsUpdate(olderMindAt76()));
      const openedOlder = await core.openMind(older.id);
      expect(openedOlder.access).toBe("edit");
    } finally {
      core.close();
    }
  });
});
