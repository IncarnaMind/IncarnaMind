/**
 * Renderer behavior for Note-input reply Citations, on-press Check, and "Put it in the Note" (#3889):
 * - Unchecked cited replies evaluate to "Check N" (EN & ZH); not-found Citations (including unknown
 *   synthetic tokens with empty `documentId`) stay `check: "not-found"` and show "Quote not found" /
 *   "未找到引文"; checked replies with `checkDoc` evaluate to "Checked" or "N need a look".
 * - "Put it in the Note" inserts unchecked replies as AI text with Citations, the applied-edit line,
 *   and one-step Undo (marking `uncheckedBlocks` on already-checked Notes so the Note returns to
 *   "Check N", and restoring on Undo); inserts checked replies carrying their Citations and fresh
 *   `ClaimCheck` marks directly into the Note with Undo.
 */

import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  type NoteCitation,
} from "../../src/core/api";
import { BRIDGE_KEY, FILES_BRIDGE_KEY } from "../../src/shared/bridge";
import { badgeMessage, citationState, type LiveDocument } from "../../src/shared/citations";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { mindCheckOf, writeMindCheck } from "../../src/shared/mindCheck";
import { replyBlocks } from "../../src/shared/replyBlocks";

function domDocument() {
  const page = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "implementation", { value: { createHTMLDocument: domDocument } });
  return page;
}

const page = domDocument();
const recordedAiUse: unknown[] = [];
const openedClaudeSignIn: number[] = [];
let checkReplyResult: unknown = { kind: "link" };
const bridge = {
  on: () => () => undefined,
  recheckCitation: async () => ({ check: "found", reason: null }),
  checkReplyWithOwnAi: async () => checkReplyResult,
  openClaudeCodeSignIn: async () => {
    openedClaudeSignIn.push(1);
    return { kind: "signing-in" };
  },
  recordAiUse: async (entries: unknown[]) => {
    recordedAiUse.push(...entries);
  },
};
const listCalls = new Set([
  "listUserQuestions",
  "listApprovalRequests",
  "listConsentRequests",
  "listRegisteredDataFlows",
  "listFileWriteRequests",
]);
const proxy = new Proxy(bridge, {
  get: (target, name) =>
    name in target
      ? target[name as keyof typeof target]
      : listCalls.has(String(name))
        ? () => Promise.resolve([])
        : () => Promise.resolve(undefined),
});
Object.assign(page.defaultView, { [BRIDGE_KEY]: proxy, [FILES_BRIDGE_KEY]: proxy });
const proto = page.defaultView.HTMLElement.prototype as unknown as {
  scrollIntoView?: () => void;
  showPopover?: () => void;
  hidePopover?: () => void;
  matches?: (selector: string) => boolean;
};
const origMatches = proto.matches;
proto.scrollIntoView = () => undefined;
proto.showPopover = () => undefined;
proto.hidePopover = () => undefined;
proto.matches = function (selector: string) {
  if (selector === ":popover-open") return false;
  return origMatches ? origMatches.call(this, selector) : false;
};
Object.assign(page.defaultView, { reportError: () => undefined });
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  HTMLElement: page.defaultView.HTMLElement,
  Element: page.defaultView.Element,
  Event: page.defaultView.Event,
  Node: page.defaultView.Node,
  MutationObserver: page.defaultView.MutationObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

const { actOnAppliedEdit } = await import("../../src/renderer/src/appliedEdits");
const { AppliedEditLine, appliedLineIn } = await import(
  "../../src/renderer/src/editor/appliedEditLine"
);
const { checkButtonOf } = await import("../../src/renderer/src/editor/checkButtonState");
const { wholeCheckStands } = await import("../../src/renderer/src/editor/checkCardStage");
const { claimsOf } = await import("../../src/renderer/src/editor/claimChecks");
const { noteHealth } = await import("../../src/renderer/src/editor/healthCounts");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { noteStateOf } = await import("../../src/renderer/src/noteState");
const { putReplyInNote } = await import("../../src/renderer/src/putReplyInNote");
const { dismissReplyCheckProblem, startReplyCheck, useReplyChecks } = await import(
  "../../src/renderer/src/replyCheck"
);
const { evaluateReplyCheck, parseReplyContent, replyBlocksToInsert } = await import(
  "../../src/renderer/src/replyDoc"
);

const tEn = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
const tZh = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);

const FOLDER_ID = "folder-harbour";
const REPORT_NAME = "Harbour Report";
const REPORT: LiveDocument = {
  id: "doc-report",
  name: REPORT_NAME,
  contentHash: "hash-v1",
};

const FOUND_CITATION: NoteCitation = {
  token: "abc12345",
  documentName: REPORT_NAME,
  quote: "The ferry carried 212,000 passengers in 2025.",
  citation: {
    passageId: "p-1",
    documentId: REPORT.id,
    documentName: REPORT_NAME,
    contentHash: REPORT.contentHash,
    pageFrom: 1,
    pageTo: 1,
    location: null,
    quote: "The ferry carried 212,000 passengers in 2025.",
    check: "found",
    checkReason: null,
  },
};

const UNKNOWN_NOT_FOUND: NoteCitation = {
  token: "r999999999",
  documentName: "",
  quote: "Traffic doubled in 2026.",
  citation: {
    passageId: "",
    documentId: "",
    documentName: "",
    contentHash: "",
    pageFrom: null,
    pageTo: null,
    location: null,
    quote: "Traffic doubled in 2026.",
    check: "not-found",
    checkReason: null,
  },
};

/** Builds a persisted `checkDoc` Yjs blob holding a checked reply with the given verdicts. */
function makeCheckedReplyDoc(
  reply: string,
  citations: readonly NoteCitation[],
  verdicts: {
    id: string;
    sentence: string;
    verdict: "supported" | "contradicted";
    explanation: string;
  }[],
): Uint8Array {
  const schema = getSchema(noteExtensions());
  const blocks = replyBlocks(reply, citations);
  const root = schema.nodeFromJSON({ type: "doc", content: blocks });
  const doc = new Y.Doc();
  try {
    prosemirrorToYXmlFragment(root, doc.getXmlFragment(MIND_CONTENT_FIELD));
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    for (const item of verdicts) {
      for (const child of fragment.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        for (const inner of child.toArray()) {
          if (!(inner instanceof Y.XmlText)) continue;
          const text = inner.toString();
          const at = text.indexOf(item.sentence);
          if (at < 0) continue;
          inner.format(at, item.sentence.length, {
            [`${CLAIM_CHECK_MARK}--${item.id.slice(0, 8)}`]: {
              id: item.id,
              state: item.verdict,
              reason: null,
              says: item.explanation,
              text: item.sentence,
              evidence: {
                passageId: FOUND_CITATION.citation.passageId,
                documentId: REPORT.id,
                documentName: REPORT_NAME,
                contentHash: REPORT.contentHash,
                pageFrom: 1,
                pageTo: 1,
                location: null,
                quote: FOUND_CITATION.quote,
                check: "found",
                checkReason: null,
              },
              checkedAt: "2026-11-28T10:00:00.000Z",
              scope: { folderId: FOLDER_ID, chosen: null, widened: false },
              versions: [{ documentId: REPORT.id, contentHash: REPORT.contentHash }],
              outside: true,
            },
          });
        }
      }
    }
    writeMindCheck(doc.getMap(MIND_SETTINGS_FIELD), {
      at: "2026-11-28T10:00:00.000Z",
      sentences: verdicts.length,
      stop: null,
      skipped: [],
      unexamined: [],
    });
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

function noteEditor(content: JSONContent[], setupDoc?: (doc: Y.Doc) => void) {
  const doc = new Y.Doc();
  const schema = new Editor({ element: null, extensions: noteExtensions() });
  onTestFinished(() => schema.destroy());
  prosemirrorToYXmlFragment(
    schema.schema.nodeFromJSON({ type: "doc", content }),
    doc.getXmlFragment(MIND_CONTENT_FIELD),
  );
  setupDoc?.(doc);
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      AppliedEditLine,
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  onTestFinished(() => editor.destroy());
  return { doc, editor };
}

function evaluateEditor(editor: Editor, doc: Y.Doc) {
  const versions = new Map([[REPORT.id, REPORT.contentHash]]);
  const { claims, kept } = claimsOf(editor.state.doc, {
    footing: new Map(),
    versions,
    folderId: FOLDER_ID,
    scope: null,
    keptInside: null,
  });
  const run = mindCheckOf(doc);
  const health = noteHealth(editor.state.doc, {
    claims,
    citationCheck: (attrs) => citationState(attrs, [REPORT], []).check,
    skipped: new Set(run?.skipped ?? []),
    unexamined: new Set(run?.unexamined ?? []),
    unchecked: new Set(run?.unchecked ?? []),
    uncheckedBlocks: new Set(run?.uncheckedBlocks ?? []),
    kept,
  });
  const state = noteStateOf(health, 0, 0);
  const whole = wholeCheckStands(run, health);
  return {
    health,
    state,
    whole,
    button: checkButtonOf(
      { state, running: null, asked: null, waiting: false, justChecked: false, wholeCheck: whole },
      tEn,
      "en",
    ),
  };
}

beforeEach(() => {
  recordedAiUse.length = 0;
  vi.clearAllMocks();
});

describe("reply Citations & Check evaluation (#3889)", () => {
  test("unchecked cited reply shows Check N in EN and ZH, and preserves unknown not-found Citations", () => {
    const reply =
      "The ferry carried 212,000 passengers in 2025. [cite:abc12345] Traffic doubled in 2026. [cite:r999999999]";
    const evaluated = evaluateReplyCheck({
      reply,
      citations: [FOUND_CITATION, UNKNOWN_NOT_FOUND],
      checkDoc: null,
      documents: [REPORT],
      keptCitationTexts: [],
      folderId: FOLDER_ID,
    });
    expect(evaluated.health.found).toHaveLength(1);
    expect(evaluated.health.notFound).toHaveLength(1);
    expect(evaluated.state?.notChecked).toBe(1);
    expect(evaluated.state?.look).toBe(1);
    expect(evaluated.wholeCheck).toBe(false);

    const en = checkButtonOf(
      {
        state: evaluated.state,
        running: null,
        asked: null,
        waiting: false,
        justChecked: false,
        wholeCheck: evaluated.wholeCheck,
      },
      tEn,
      "en",
    );
    const zh = checkButtonOf(
      {
        state: evaluated.state,
        running: null,
        asked: null,
        waiting: false,
        justChecked: false,
        wholeCheck: evaluated.wholeCheck,
      },
      tZh,
      "zh-CN",
    );
    expect(en).toMatchObject({ kind: "check", words: "Check", count: "1" });
    expect(zh).toMatchObject({ kind: "check", words: "核对", count: "1" });

    // Unknown synthetic not-found Citation stays "not-found" (never downgraded to "document-removed").
    const unknownState = citationState(UNKNOWN_NOT_FOUND.citation, [REPORT], []);
    expect(unknownState).toMatchObject({ check: "not-found", reason: null, documentId: null });
    const enMessage = badgeMessage(unknownState, UNKNOWN_NOT_FOUND.citation, tEn);
    const zhMessage = badgeMessage(unknownState, UNKNOWN_NOT_FOUND.citation, tZh);
    expect(enMessage).toEqual({ key: "citation.badge.notFound.unknown" });
    expect(tEn(enMessage.key, enMessage.params)).toBe("Quote not found");
    expect(tZh(zhMessage.key, zhMessage.params)).toBe("未找到引文");
  });

  test("checked reply checkDoc evaluates to Checked when supported and N need a look when contradicted", () => {
    const reply = "The ferry carried 212,000 passengers in 2025. [cite:abc12345]";
    const supportedDoc = makeCheckedReplyDoc(
      reply,
      [FOUND_CITATION],
      [
        {
          id: "11111111-1111-1111-1111-111111111111",
          sentence: "The ferry carried 212,000 passengers in 2025.",
          verdict: "supported",
          explanation: "Confirmed in Harbour Report.",
        },
      ],
    );
    const clean = evaluateReplyCheck({
      reply,
      citations: [FOUND_CITATION],
      checkDoc: supportedDoc,
      documents: [REPORT],
      keptCitationTexts: [],
      folderId: FOLDER_ID,
    });
    expect(clean.wholeCheck).toBe(true);
    expect(clean.health.supported).toBe(1);
    const cleanButton = checkButtonOf(
      {
        state: clean.state,
        running: null,
        asked: null,
        waiting: false,
        justChecked: false,
        wholeCheck: clean.wholeCheck,
      },
      tEn,
      "en",
    );
    expect(cleanButton).toMatchObject({ kind: "checked", words: "Checked" });

    const contradictedDoc = makeCheckedReplyDoc(
      reply,
      [FOUND_CITATION],
      [
        {
          id: "22222222-2222-2222-2222-222222222222",
          sentence: "The ferry carried 212,000 passengers in 2025.",
          verdict: "contradicted",
          explanation: "Report states a different number.",
        },
      ],
    );
    const mixed = evaluateReplyCheck({
      reply,
      citations: [FOUND_CITATION],
      checkDoc: contradictedDoc,
      documents: [REPORT],
      keptCitationTexts: [],
      folderId: FOLDER_ID,
    });
    expect(mixed.wholeCheck).toBe(true);
    expect(mixed.health.contradicted).toHaveLength(1);
    const lookEn = checkButtonOf(
      {
        state: mixed.state,
        running: null,
        asked: null,
        waiting: false,
        justChecked: false,
        wholeCheck: mixed.wholeCheck,
      },
      tEn,
      "en",
    );
    const lookZh = checkButtonOf(
      {
        state: mixed.state,
        running: null,
        asked: null,
        waiting: false,
        justChecked: false,
        wholeCheck: mixed.wholeCheck,
      },
      tZh,
      "zh-CN",
    );
    expect(lookEn).toMatchObject({ kind: "look", words: "1 needs a look" });
    expect(lookZh).toMatchObject({ kind: "look", words: "需要留意 1 处" });
  });

  test("replyBlocksToInsert remaps ClaimCheck mark ids on every call so repeated inserts never collide", () => {
    const reply = "The ferry carried 212,000 passengers in 2025. [cite:abc12345]";
    const originalId = "33333333-3333-3333-3333-333333333333";
    const checkDoc = makeCheckedReplyDoc(
      reply,
      [FOUND_CITATION],
      [
        {
          id: originalId,
          sentence: "The ferry carried 212,000 passengers in 2025.",
          verdict: "supported",
          explanation: "Confirmed.",
        },
      ],
    );
    const parsed = parseReplyContent(reply, [FOUND_CITATION], checkDoc);
    expect(parsed.checkRun).not.toBeNull();
    const first = replyBlocksToInsert(reply, [FOUND_CITATION], checkDoc);
    const second = replyBlocksToInsert(reply, [FOUND_CITATION], checkDoc);
    const idOf = (blocks: typeof first.blocks) =>
      blocks[0]?.content?.[0]?.marks?.find((m) => m.type === CLAIM_CHECK_MARK)?.attrs?.id;
    expect(idOf(first.blocks)).not.toBe(originalId);
    expect(idOf(second.blocks)).not.toBe(originalId);
    expect(idOf(first.blocks)).not.toBe(idOf(second.blocks));
  });
});

describe("Put it in the Note (#3889)", () => {
  test("inserts an unchecked cited reply into an already-checked Note, moves Note back to Check N, and restores on one-step Undo", async () => {
    const { doc, editor } = noteEditor(
      [
        {
          type: "paragraph",
          attrs: { id: "existing-1" },
          content: [
            {
              type: "text",
              text: "The ferry carried 212,000 passengers in 2025.",
              marks: [
                {
                  type: CLAIM_CHECK_MARK,
                  attrs: {
                    id: "existing-claim-1",
                    state: "supported",
                    reason: null,
                    says: "Confirmed.",
                    text: "The ferry carried 212,000 passengers in 2025.",
                    evidence: {
                      passageId: FOUND_CITATION.citation.passageId,
                      documentId: REPORT.id,
                      documentName: REPORT_NAME,
                      contentHash: REPORT.contentHash,
                      pageFrom: 1,
                      pageTo: 1,
                      location: null,
                      quote: FOUND_CITATION.quote,
                      check: "found",
                      checkReason: null,
                    },
                    checkedAt: "2026-11-28T09:00:00.000Z",
                    scope: { folderId: FOLDER_ID, chosen: null, widened: false },
                    versions: [{ documentId: REPORT.id, contentHash: REPORT.contentHash }],
                    outside: true,
                  },
                },
              ],
            },
          ],
        },
      ],
      (yDoc) => {
        writeMindCheck(yDoc.getMap(MIND_SETTINGS_FIELD), {
          at: "2026-11-28T09:00:00.000Z",
          sentences: 1,
          stop: null,
          skipped: [],
          unexamined: [],
        });
      },
    );

    expect(evaluateEditor(editor, doc).button).toMatchObject({ kind: "checked", words: "Checked" });

    const inserted = await putReplyInNote(editor, "mind-1", {
      text: "A second ramp is scheduled for 2027. [cite:abc12345]",
      citations: [FOUND_CITATION],
      checkDoc: null,
    });
    expect(inserted).toBe(true);
    expect(appliedLineIn(editor.state)?.kind).toBe("applied");

    // Inserted paragraph carries AI text mark and Citation node, and Note now shows Check 1.
    let aiTexts = 0;
    let citations = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === CITATION_NODE) citations += 1;
      if (node.isText && node.marks.some((mark) => mark.type.name === GENERATED_MARK)) aiTexts += 1;
    });
    expect(aiTexts).toBeGreaterThan(0);
    expect(citations).toBe(1);
    expect(mindCheckOf(doc)?.uncheckedBlocks?.length).toBe(1);
    expect(evaluateEditor(editor, doc).button).toMatchObject({
      kind: "check",
      words: "Check",
      count: "1",
    });
    expect(recordedAiUse).toHaveLength(1);

    // One-step Undo removes the inserted reply AND restores Checked state cleanly.
    actOnAppliedEdit(editor, "undo");
    expect(editor.state.doc.textContent).toBe("The ferry carried 212,000 passengers in 2025.");
    expect(mindCheckOf(doc)?.uncheckedBlocks ?? []).toEqual([]);
    expect(evaluateEditor(editor, doc).button).toMatchObject({ kind: "checked", words: "Checked" });
  });

  test("inserts a checked reply carrying both its Citations and ClaimCheck marks, with one-step Undo", async () => {
    const reply = "The ferry carried 212,000 passengers in 2025. [cite:abc12345]";
    const checkDoc = makeCheckedReplyDoc(
      reply,
      [FOUND_CITATION],
      [
        {
          id: "44444444-4444-4444-4444-444444444444",
          sentence: "The ferry carried 212,000 passengers in 2025.",
          verdict: "contradicted",
          explanation: "Report disagrees.",
        },
      ],
    );
    const { doc, editor } = noteEditor([
      {
        type: "paragraph",
        attrs: { id: "intro" },
        content: [{ type: "text", text: "Notes" }],
      },
    ]);

    const inserted = await putReplyInNote(editor, "mind-2", {
      text: reply,
      citations: [FOUND_CITATION],
      checkDoc,
    });
    expect(inserted).toBe(true);
    expect(appliedLineIn(editor.state)?.kind).toBe("applied");

    const states: string[] = [];
    let citations = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === CITATION_NODE) citations += 1;
      for (const mark of node.marks) {
        if (mark.type.name === CLAIM_CHECK_MARK) states.push(String(mark.attrs.state));
      }
    });
    expect(citations).toBe(1);
    expect(states).toEqual(["contradicted"]);
    expect(evaluateEditor(editor, doc).health.contradicted).toHaveLength(1);

    actOnAppliedEdit(editor, "undo");
    expect(editor.state.doc.textContent).toBe("Notes");
    expect(evaluateEditor(editor, doc).health.contradicted).toHaveLength(0);
  });

  test("records an unavailable problem when checkReplyWithOwnAi returns link (#3889)", async () => {
    checkReplyResult = { kind: "link" };
    const started = await startReplyCheck("turn-unavailable");
    expect(started).toBe(false);
    expect(useReplyChecks.getState().byTurn["turn-unavailable"]).toEqual({
      state: "failed",
      problem: "unavailable",
    });
    dismissReplyCheckProblem("turn-unavailable");
    expect(useReplyChecks.getState().byTurn["turn-unavailable"]).toBeUndefined();
  });

  test("preserves file-path cant-check Citations as Can't check rather than Document removed (#3889)", () => {
    const fileCitation: NoteCitation["citation"] = {
      passageId: "",
      documentId: "",
      documentName: "",
      contentHash: "",
      pageFrom: null,
      pageTo: null,
      location: null,
      quote: "The ferry carried 212,000 passengers in 2025.",
      check: "cant-check",
      checkReason: null,
    };
    const state = citationState(fileCitation, [REPORT], []);
    expect(state).toEqual({
      check: "cant-check",
      reason: null,
      documentId: null,
      changedAfterCited: false,
    });
    const enMsg = badgeMessage(state, fileCitation, tEn);
    const zhMsg = badgeMessage(state, fileCitation, tZh);
    expect(enMsg).toEqual({ key: "citation.badge.cantCheck" });
    expect(tEn(enMsg.key, enMsg.params)).toBe("Can’t check");
    expect(tZh(zhMsg.key, zhMsg.params)).toBe("无法核对");
  });

  test("reconciles checked reply Citations against live citations so removing a Folder drops its chips (#3889)", () => {
    const reply = "The ferry carried 212,000 passengers in 2025. [cite:abc12345]";
    const checkDoc = makeCheckedReplyDoc(
      reply,
      [FOUND_CITATION],
      [
        {
          id: "55555555-5555-5555-5555-555555555555",
          sentence: "The ferry carried 212,000 passengers in 2025.",
          verdict: "supported",
          explanation: "Confirmed in Harbour Report.",
        },
      ],
    );
    // When the Folder is removed from the connection, citationsNow omits FOUND_CITATION (`citations: []`).
    const parsed = parseReplyContent(reply, [], checkDoc);
    const citationNodes: unknown[] = [];
    parsed.root.descendants((node) => {
      if (node.type.name === CITATION_NODE) citationNodes.push(node.attrs);
    });
    expect(citationNodes).toEqual([]);

    const evaluated = evaluateReplyCheck({
      reply,
      citations: [],
      checkDoc,
      documents: [REPORT],
      keptCitationTexts: [],
      folderId: FOLDER_ID,
    });
    expect(evaluated.health.found).toEqual([]);
  });

  test("ClaimCard keeps actions on read-only Notes outside InReplyContext and suppresses them inside InReplyContext (#3889)", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { useConversations } = await import("../../src/renderer/src/conversations");
    useConversations.setState({ list: [], openId: null });
    useAppStore.setState({ settings: { language: "en", user: { personId: "person" } } } as never);
    const { InReplyContext } = await import("../../src/renderer/src/editor/mindContext");
    const cardPath = "../../src/renderer/src/editor/ClaimCheckCard.tsx";
    const { ClaimCard }: { ClaimCard: ComponentType<Record<string, unknown>> } = await import(
      cardPath
    );

    const sentence = "The ferry carried 212,000 passengers in 2025.";
    const check: ClaimCheckAttributes = {
      id: "readonly-check",
      request: "req-1",
      action: "check-against-documents",
      state: "not-checked",
      text: sentence,
      evidence: null,
      says: null,
      unsupported: null,
      calculation: null,
      reason: "kept-inside",
      detail: "Client A",
      providerId: null,
      modelId: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: false },
      versions: [],
      excluded: [],
      checkedAt: "2026-11-28T10:00:00.000Z",
    };
    const claim = {
      check,
      reads: check,
      from: 0,
      to: sentence.length,
      sentence: { from: 0, to: sentence.length, text: sentence },
      shown: { state: "not-checked" as const, reason: "kept-inside" as const },
    };

    const readOnlyEditor = new Editor({
      element: document.createElement("div"),
      extensions: noteExtensions(),
      editable: false,
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: sentence }] }],
      },
    });
    onTestFinished(() => readOnlyEditor.destroy());

    const noop = () => undefined;
    const props: Record<string, unknown> = {
      rootRef: { current: null },
      claim,
      heading: "Not checked",
      onSourcePickerChange: noop,
      checking: false,
      verified: null,
      cited: [],
      fixes: false,
      notFound: false,
      keep: false,
      corrections: [],
      editor: readOnlyEditor,
      decision: { kind: "none" },
      added: 0,
      onAdd: noop,
      onWiden: noop,
      onReplace: noop,
      partCitations: { claim, onAdd: noop, onWiden: noop, onReplace: noop },
      onCheckAgain: noop,
      onCheckPart: noop,
      onUseWording: noop,
      onOpen: noop,
      onFix: noop,
      onFindSources: noop,
      onSearchWeb: noop,
      onTurnOnWebSearch: noop,
      onRemove: noop,
      onCut: noop,
      onCutSentence: noop,
      onKeep: noop,
      onCorrect: noop,
      use: false,
      onUse: noop,
    };

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    onTestFinished(async () => {
      await act(() => root.unmount());
      host.remove();
    });

    // Outside InReplyContext: a read-only Note copy keeps its card action ("Check again").
    await act(() => root.render(createElement(ClaimCard, props)));
    expect(host.querySelector('[data-testid="claim-check-again"]')).not.toBeNull();

    // Inside InReplyContext: the same card suppresses Note-mutating / check actions.
    await act(() =>
      root.render(
        createElement(InReplyContext.Provider, { value: true }, createElement(ClaimCard, props)),
      ),
    );
    expect(host.querySelector('[data-testid="claim-check-again"]')).toBeNull();
  });

  test("ReplyCheckButton starts checks on OpenCode pairings and handles OpenCode signed-out without calling Claude Code sign-in (#3967)", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { useConversations } = await import("../../src/renderer/src/conversations");
    useConversations.setState({ list: [], openId: null });
    useAppStore.setState({
      status: { kind: "ready" },
      settings: { language: "en", user: { personId: "person" } },
      documents: [REPORT],
      keptCitationTexts: [],
      minds: [{ id: "mind-oc", folderId: FOLDER_ID }],
    } as never);
    const { ReplyCheckButton } = await import(
      "../../src/renderer/src/components/noteAsk/ReplyCheckButton"
    );

    const openCodePairing = {
      id: "oc-pairing-1",
      name: "OpenCode",
      client: "opencode",
      folderIds: [FOLDER_ID],
      propose: true,
      shareTagNames: true,
      createdAt: "2026-11-30T10:00:00.000Z",
      lastUsedAt: null,
    };

    // 1. Pressing Check on an OpenCode reply starts working cleanly.
    checkReplyResult = { kind: "started", pairing: openCodePairing };
    const started = await startReplyCheck("turn-oc-ok", openCodePairing.id);
    expect(started).toBe(true);
    expect(useReplyChecks.getState().byTurn["turn-oc-ok"]).toEqual({
      state: "working",
      pairing: openCodePairing,
    });
    dismissReplyCheckProblem("turn-oc-ok");

    // 2. Signed-out on OpenCode renders OpenCode's signed-out.other text + Try again (never Claude Code sign-in).
    openedClaudeSignIn.length = 0;
    checkReplyResult = { kind: "problem", pairing: openCodePairing, problem: "signed-out" };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    onTestFinished(async () => {
      await act(() => root.unmount());
      host.remove();
      dismissReplyCheckProblem("turn-oc-signed-out");
    });

    await act(() =>
      root.render(
        createElement(ReplyCheckButton, {
          turnId: "turn-oc-signed-out",
          mindId: "mind-oc",
          pairingId: openCodePairing.id,
          reply: "The ferry carried 212,000 passengers in 2025. [cite:abc12345]",
          citations: [FOUND_CITATION],
          checkDoc: null,
          place: "reply",
        }),
      ),
    );
    const button = host.querySelector<HTMLButtonElement>("button");
    expect(button).not.toBeNull();
    await act(async () => {
      button?.click();
      await Promise.resolve();
    });

    expect(host.querySelector('[data-testid="reply-check-sign-in"]')).toBeNull();
    expect(host.querySelector('[data-testid="reply-check-try-again"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="reply-check-problem"]')?.textContent).toContain(
      "OpenCode isn’t signed in on this computer. Sign in to OpenCode, then Check again.",
    );
    expect(openedClaudeSignIn).toEqual([]);

    // 3. Plan-limit on OpenCode renders non-Claude limit copy (never mentions "Claude").
    checkReplyResult = { kind: "problem", pairing: openCodePairing, problem: "plan-limit" };
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="reply-check-try-again"]')?.click();
      await Promise.resolve();
    });
    const limitText = host.querySelector('[data-testid="reply-check-problem"]')?.textContent ?? "";
    expect(limitText).toContain(
      "OpenCode stopped: your plan or API key has reached its limit. Try again later.",
    );
    expect(limitText).not.toContain("Claude");

    // 4. A model that needs an OAuth sign-in names its provider and the key to add (#3967).
    checkReplyResult = {
      kind: "problem",
      pairing: openCodePairing,
      problem: "sign-in-oauth",
      provider: "GitHub Copilot",
    };
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="reply-check-try-again"]')?.click();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="reply-check-problem"]')?.textContent).toContain(
      "OpenCode signs in to GitHub Copilot in a way a background check can’t use. Add an API key for GitHub Copilot in OpenCode, then Check again.",
    );
  });
});
