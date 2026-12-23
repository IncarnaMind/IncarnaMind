import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CLAIM_CHECK_MARK,
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  MindReadOnlyError,
} from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";

/*
 * The version before a claim check mark kept the words it was asked with their raised digits
 * (`raised`, #5040): it opens the Note read-only, so that editing never strips them.
 */
const RAISED = vi.hoisted(() => 73);

vi.mock("../../src/core/api", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return { ...actual, CONTENT_SCHEMA_VERSION: RAISED - 1 };
});

const SENTENCE = "The tank held 102 litres of water.";
const SAID = "The tank held 10² litres of water.";
const mark = {
  id: "check-own-1",
  request: "r1",
  action: "check-against-documents",
  state: "supported",
  reason: null,
  detail: null,
  providerId: null,
  modelId: null,
  text: SENTENCE,
  raised: SAID,
  evidence: null,
  says: null,
  unsupported: null,
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [],
  excluded: [],
  checkedAt: "2026-11-04T14:25:00.000Z",
  outside: true,
};

function mindWithRaised(): Y.Doc {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.setAttribute("id", "block-1");
  const text = new Y.XmlText();
  text.insert(0, SENTENCE, { [CLAIM_CHECK_MARK]: mark });
  paragraph.insert(0, [text]);
  doc.getXmlFragment(MIND_CONTENT_FIELD).push([paragraph]);
  doc.getMap(MIND_SETTINGS_FIELD).set(CONTENT_SCHEMA_VERSION_KEY, RAISED);
  return doc;
}

function sentenceOf(state: Uint8Array): Y.XmlText {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const paragraph = doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
  const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
  if (!(text instanceof Y.XmlText)) throw new Error("No sentence.");
  return text;
}

const raisedOf = (state: Uint8Array) => {
  const stored: { raised?: string | null } | undefined =
    sentenceOf(state).toDelta()[0]?.attributes?.[CLAIM_CHECK_MARK];
  return stored?.raised;
};

describe("a version from before results kept their raised digits (#5040)", () => {
  // protects=an older version never writes a result back without the raised digits it was asked about; fails_when=it opens the Note to edit, or keeps an update that strips them; no_claim=what an older version's card says of such a result
  test("opens the Note read-only and never strips them", async () => {
    expect(CONTENT_SCHEMA_VERSION).toBe(RAISED - 1);
    const core = startCore(await createTempDataFolder());
    try {
      const mind = await core.createMind({ title: "Tank Note" });
      await core.applyMindUpdate(mind.id, Y.encodeStateAsUpdate(mindWithRaised()));

      const opened = await core.openMind(mind.id);
      expect(opened.access).toBe("read-only");
      expect(raisedOf(opened.state)).toBe(SAID);

      const doc = new Y.Doc();
      Y.applyUpdate(doc, opened.state);
      const sent: Uint8Array[] = [];
      doc.on("update", (update: Uint8Array) => sent.push(update));
      const paragraph = doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
      const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
      if (!(text instanceof Y.XmlText)) throw new Error("No sentence.");
      const { raised: _stripped, ...without } = mark;
      text.format(0, SENTENCE.length, { [CLAIM_CHECK_MARK]: without });
      await expect(core.applyMindUpdate(mind.id, sent[0] as Uint8Array)).rejects.toThrow(
        MindReadOnlyError,
      );
      expect(raisedOf((await core.openMind(mind.id)).state)).toBe(SAID);
    } finally {
      core.close();
    }
  });
});
