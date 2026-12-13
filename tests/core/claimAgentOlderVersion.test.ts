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
 * The version before a claim check mark kept the User's own AI program name (`agent`, #4303):
 * a build that reads one content schema older than this one opens the Note read-only so editing
 * never strips `agent` from checked paragraphs.
 */
const real = vi.hoisted(() => ({ version: 0 }));

vi.mock("../../src/core/api", async (importOriginal) => {
  const actual = await importOriginal<{ CONTENT_SCHEMA_VERSION: number }>();
  real.version = actual.CONTENT_SCHEMA_VERSION;
  return { ...actual, CONTENT_SCHEMA_VERSION: actual.CONTENT_SCHEMA_VERSION - 1 };
});

const SENTENCE = "The ferry carried 212,000 passengers in 2025.";
const mark = {
  id: "check-own-1",
  request: "r1",
  action: "check-against-documents",
  state: "supported",
  reason: null,
  detail: null,
  providerId: null,
  modelId: "claude-sonnet-5-5[1m]",
  agent: "Claude Code",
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
  checkedAt: "2026-11-04T14:25:00.000Z",
  outside: true,
};

function mindWithClaimAgent(): Y.Doc {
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

function sentenceOf(state: Uint8Array): Y.XmlText {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const paragraph = doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
  const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
  if (!(text instanceof Y.XmlText)) throw new Error("No sentence.");
  return text;
}

const agentOf = (state: Uint8Array) => {
  const stored: { agent?: string | null } | undefined =
    sentenceOf(state).toDelta()[0]?.attributes?.[CLAIM_CHECK_MARK];
  return stored?.agent;
};

describe("a version from before claim checks kept their own-AI agent (#4303)", () => {
  // protects=a build one content schema older opens a Note whose check marks keep `agent` read-only, so editing cannot strip the AI program name from the mark; fails_when=a Note one schema newer opens to edit or an update stripping `agent` is kept
  test("opens the Note read-only and never strips agent from check marks", async () => {
    expect(CONTENT_SCHEMA_VERSION).toBe(real.version - 1);
    const core = startCore(await createTempDataFolder());
    try {
      const mind = await core.createMind({ title: "Ferry Note" });
      await core.applyMindUpdate(mind.id, Y.encodeStateAsUpdate(mindWithClaimAgent()));

      const opened = await core.openMind(mind.id);
      expect(opened.access).toBe("read-only");
      expect(agentOf(opened.state)).toBe("Claude Code");

      const doc = new Y.Doc();
      Y.applyUpdate(doc, opened.state);
      const sent: Uint8Array[] = [];
      doc.on("update", (update: Uint8Array) => sent.push(update));
      const paragraph = doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
      const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
      if (!(text instanceof Y.XmlText)) throw new Error("No sentence.");
      const { agent: _stripped, ...withoutAgent } = mark;
      text.format(0, SENTENCE.length, { [CLAIM_CHECK_MARK]: withoutAgent });
      await expect(core.applyMindUpdate(mind.id, sent[0] as Uint8Array)).rejects.toThrow(
        MindReadOnlyError,
      );
      expect(agentOf((await core.openMind(mind.id)).state)).toBe("Claude Code");
    } finally {
      core.close();
    }
  });
});
