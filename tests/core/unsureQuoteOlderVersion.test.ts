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
import { unsureWordsDetail } from "../../src/shared/unsureWords";
import { createTempDataFolder, startCore } from "../helpers/core";

/*
 * Build 69 predates `not-checked` marks carrying located `cant-check` `evidence`, the
 * `"unsure-word"` / `"no-text"` / `"document-removed"` failure reasons, and JSON-encoded unsure
 * stretches in `detail` (#4346). A build at content schema version 69 opens such a Note read-only
 * so editing cannot drop `evidence`, `unsure`, or `reason`.
 */
const real = vi.hoisted(() => ({ version: 0 }));

vi.mock("../../src/core/api", async (importOriginal) => {
  const actual = await importOriginal<{ CONTENT_SCHEMA_VERSION: number }>();
  real.version = actual.CONTENT_SCHEMA_VERSION;
  return { ...actual, CONTENT_SCHEMA_VERSION: 69 };
});

const SENTENCE = "The Berth 4 shore-power upgrade cost £2.4 million on 18 October.";
const DETAIL = unsureWordsDetail(["£2.4", "18"]);
const EVIDENCE = {
  passageId: "p-1",
  documentId: "doc-1",
  documentName: "Final-Account.pdf",
  contentHash: "hash-1",
  quote: SENTENCE,
  location: "p. 1",
  pageFrom: 1,
  pageTo: 1,
  check: "cant-check" as const,
  checkReason: "unsure-word" as const,
  unsure: ["£2.4", "18"],
};
const mark = {
  id: "check-unsure-1",
  request: "r1",
  action: "check-against-documents",
  state: "not-checked",
  reason: "unsure-word",
  detail: DETAIL,
  providerId: null,
  modelId: "claude-sonnet-5-5[1m]",
  agent: "Claude Code",
  text: SENTENCE,
  evidence: EVIDENCE,
  says: null,
  unsupported: null,
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [],
  excluded: [],
  checkedAt: "2026-12-14T00:00:00.000Z",
  outside: true,
};

function mindWithUnsureNotChecked(): Y.Doc {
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

describe("a version 69 build reading not-checked marks with unsure-word evidence (#4346)", () => {
  // protects=a build at content schema version 69 opens a Note written with version 70 `not-checked` `unsure-word` evidence read-only so editing cannot clear `evidence` or drop `reason`; fails_when=a Note written at schema 70 opens for edit at version 69 or an update stripping `evidence` succeeds
  test("opens the Note read-only at version 69 and never drops unsure-word evidence or reason", async () => {
    expect(real.version).toBeGreaterThanOrEqual(70);
    expect(CONTENT_SCHEMA_VERSION).toBe(69);
    const core = startCore(await createTempDataFolder());
    try {
      const mind = await core.createMind({ title: "Berth 4 Note" });
      await core.applyMindUpdate(mind.id, Y.encodeStateAsUpdate(mindWithUnsureNotChecked()));

      const opened = await core.openMind(mind.id);
      expect(opened.access).toBe("read-only");
      expect(storedMarkOf(opened.state)).toMatchObject({
        state: "not-checked",
        reason: "unsure-word",
        detail: DETAIL,
        evidence: EVIDENCE,
      });

      const doc = new Y.Doc();
      Y.applyUpdate(doc, opened.state);
      const sent: Uint8Array[] = [];
      doc.on("update", (update: Uint8Array) => sent.push(update));
      const paragraph = doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
      const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
      if (!(text instanceof Y.XmlText)) throw new Error("No sentence.");
      text.format(0, SENTENCE.length, {
        [CLAIM_CHECK_MARK]: { ...mark, reason: null, evidence: null },
      });
      await expect(core.applyMindUpdate(mind.id, sent[0] as Uint8Array)).rejects.toThrow(
        MindReadOnlyError,
      );
      expect(storedMarkOf((await core.openMind(mind.id)).state)).toMatchObject({
        reason: "unsure-word",
        detail: DETAIL,
        evidence: EVIDENCE,
      });
    } finally {
      core.close();
    }
  });
});
