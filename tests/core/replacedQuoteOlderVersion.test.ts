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
 * Build 70 predates supported `claimCheck` marks carrying confirmed `replaced` quotes (#4376).
 * A build at content schema version 70 opens such a Note read-only so editing cannot strip
 * `replaced` on write.
 */
const real = vi.hoisted(() => ({ version: 0 }));

vi.mock("../../src/core/api", async (importOriginal) => {
  const actual = await importOriginal<{ CONTENT_SCHEMA_VERSION: number }>();
  real.version = actual.CONTENT_SCHEMA_VERSION;
  return { ...actual, CONTENT_SCHEMA_VERSION: 70 };
});

const SENTENCE = "The Berth 4 upgrade budget is £2.8 million.";
const SAYS = "The June 2026 amendment replaces the 2025 estimate of £2.4 million.";
const SUPPORTING = {
  passageId: "p-new",
  documentId: "doc-new",
  documentName: "June-2026-Amendment.pdf",
  contentHash: "hash-new",
  quote: "Berth 4 upgrade budget is revised to £2.8 million, superseding the 2025 estimate.",
  location: "p. 1",
  pageFrom: 1,
  pageTo: 1,
  check: "found" as const,
  checkReason: null,
};
const REPLACED = [
  {
    passageId: "p-old",
    documentId: "doc-old",
    documentName: "2025-Estimate.pdf",
    contentHash: "hash-old",
    quote: "The 2025 estimate put Berth 4 upgrade costs at £2.4 million.",
    location: "p. 1",
    pageFrom: 1,
    pageTo: 1,
    check: "found" as const,
    checkReason: null,
  },
];
const mark = {
  id: "check-replaced-1",
  request: "r1",
  action: "check-against-documents",
  state: "supported",
  reason: null,
  detail: null,
  providerId: null,
  modelId: "claude-sonnet-5-5[1m]",
  agent: "Claude Code",
  text: SENTENCE,
  evidence: SUPPORTING,
  replaced: REPLACED,
  says: SAYS,
  unsupported: null,
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [{ documentId: "doc-new", contentHash: "hash-new" }],
  excluded: [],
  checkedAt: "2026-12-14T00:00:00.000Z",
  outside: true,
};

function mindWithReplacedQuote(): Y.Doc {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.setAttribute("id", "block-1");
  const text = new Y.XmlText();
  text.insert(0, SENTENCE, { [CLAIM_CHECK_MARK]: mark });
  paragraph.insert(0, [text]);
  doc.getXmlFragment(MIND_CONTENT_FIELD).push([paragraph]);
  doc.getMap(MIND_SETTINGS_FIELD).set(CONTENT_SCHEMA_VERSION_KEY, real.version);
  return doc;
}

function storedMarkOf(state: Uint8Array): Record<string, unknown> | undefined {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const paragraph = doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
  const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
  if (!(text instanceof Y.XmlText)) throw new Error("No sentence.");
  return text.toDelta()[0]?.attributes?.[CLAIM_CHECK_MARK] as Record<string, unknown> | undefined;
}

describe("a version 70 build reading supported marks with replaced quotes (#4376)", () => {
  // protects=a build at content schema version 70 opens a Note written with version 71 supported `replaced` quotes read-only so editing cannot strip `replaced` on write; fails_when=a Note written at schema 71 opens for edit at version 70 or an update stripping `replaced` succeeds
  test("opens the Note read-only at version 70 and never drops replaced quotes", async () => {
    expect(real.version).toBeGreaterThanOrEqual(71);
    expect(CONTENT_SCHEMA_VERSION).toBe(70);
    const core = startCore(await createTempDataFolder());
    try {
      const mind = await core.createMind({ title: "Berth 4 Budget" });
      await core.applyMindUpdate(mind.id, Y.encodeStateAsUpdate(mindWithReplacedQuote()));

      const opened = await core.openMind(mind.id);
      expect(opened.access).toBe("read-only");
      expect(storedMarkOf(opened.state)).toMatchObject({
        state: "supported",
        says: SAYS,
        replaced: REPLACED,
      });

      const doc = new Y.Doc();
      Y.applyUpdate(doc, opened.state);
      const sent: Uint8Array[] = [];
      doc.on("update", (update: Uint8Array) => sent.push(update));
      const paragraph = doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
      const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
      if (!(text instanceof Y.XmlText)) throw new Error("No sentence.");
      const { replaced: _stripped, ...withoutReplaced } = mark;
      text.format(0, SENTENCE.length, {
        [CLAIM_CHECK_MARK]: withoutReplaced,
      });
      await expect(core.applyMindUpdate(mind.id, sent[0] as Uint8Array)).rejects.toThrow(
        MindReadOnlyError,
      );
      expect(storedMarkOf((await core.openMind(mind.id)).state)).toMatchObject({
        state: "supported",
        says: SAYS,
        replaced: REPLACED,
      });
    } finally {
      core.close();
    }
  });
});
