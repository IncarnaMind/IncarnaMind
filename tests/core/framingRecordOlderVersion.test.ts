import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  MindReadOnlyError,
} from "../../src/core";
import { countingCheckOf, keyedFormats } from "../../src/shared/markKeys";
import { createTempDataFolder, startCore } from "../helpers/core";

/* The version before a check recorded what framed its sentence: this core with the newest content schema it understands set back to 65. */
vi.mock("../../src/core/api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  CONTENT_SCHEMA_VERSION: 65,
}));

/** The content schema version a check's record of what framed its sentence came with (#3986). */
const FRAMING_RECORD = 66;

const SENTENCE = "The Alder ferry opens each morning.";

const CHECK: ClaimCheckAttributes = {
  id: "check-1",
  request: "request-1",
  action: "check-against-documents",
  state: "supported",
  reason: null,
  detail: null,
  providerId: null,
  modelId: "Claude Code",
  text: SENTENCE,
  evidence: null,
  says: null,
  unsupported: null,
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [],
  excluded: [],
  checkedAt: "2026-11-30T10:00:00.000Z",
  judgedWith: { framing: "judged-framing" },
};

const wordsOf = (doc: Y.Doc) => {
  const paragraph = doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
  const words = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
  if (!(words instanceof Y.XmlText)) throw new Error("No sentence.");
  return words;
};

/** The check on the sentence, as it is stored. */
const storedCheckOf = (doc: Y.Doc) => {
  const [run] = wordsOf(doc).toDelta() as { attributes?: Record<string, unknown> }[];
  const key = countingCheckOf(run?.attributes)?.key;
  return key ? run?.attributes?.[key] : undefined;
};

describe("a version from before a check recorded what framed its sentence", () => {
  // protects=a version that reads a check's record of what framed its sentence as none opens the Note read-only, so it can't write the check again without the record and leave the mark standing after its heading changes (#3986); fails_when=the older version opens it to edit, or its change lands and drops the record; no_claim=what the newer version shows.
  test("opens the Note read-only, so it can't write the check again without its record", async () => {
    expect(CONTENT_SCHEMA_VERSION).toBe(65);
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Harbour notes" });
    const written = new Y.Doc();
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.setAttribute("id", "block-1");
    const words = new Y.XmlText();
    paragraph.insert(0, [words]);
    written.getXmlFragment(MIND_CONTENT_FIELD).push([paragraph]);
    words.insert(0, SENTENCE, keyedFormats(words, CLAIM_CHECK_MARK, CHECK));
    written.getMap(MIND_SETTINGS_FIELD).set(CONTENT_SCHEMA_VERSION_KEY, FRAMING_RECORD);
    await core.applyMindUpdate(mind.id, Y.encodeStateAsUpdate(written));

    const opened = await core.openMind(mind.id);
    expect(opened.access).toBe("read-only");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, opened.state);
    const sent: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => sent.push(update));
    const { judgedWith: _, ...withoutRecord } = CHECK;
    const text = wordsOf(doc);
    text.format(0, SENTENCE.length, keyedFormats(text, CLAIM_CHECK_MARK, withoutRecord));
    const [update] = sent;
    if (!update) throw new Error("Nothing sent.");
    await expect(core.applyMindUpdate(mind.id, update)).rejects.toThrow(MindReadOnlyError);
    const after = new Y.Doc();
    Y.applyUpdate(after, (await core.openMind(mind.id)).state);
    expect(storedCheckOf(after)).toMatchObject({ judgedWith: { framing: "judged-framing" } });
  });
});
