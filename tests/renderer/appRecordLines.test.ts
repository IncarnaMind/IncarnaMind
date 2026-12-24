import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { statementBlocks } from "../../src/core/aiUseStatement/template";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../src/core/api";
import { insertBlocks } from "../../src/core/noteAdding";
import {
  checkButtonOf,
  restingCheckButtonView,
} from "../../src/renderer/src/editor/checkButtonState";
import { noteHealth, sentencesToCheck } from "../../src/renderer/src/editor/healthCounts";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { chooseHomeNextStep } from "../../src/renderer/src/homeNextStep";
import { exportStateLine, noteStateOf } from "../../src/renderer/src/noteState";
import {
  APP_RECORD_LINES_KEY,
  appRecordLinesOf,
  isAppRecordNote,
  writeAppRecordLines,
} from "../../src/shared/appRecordLines";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const schema = getSchema(noteExtensions());
const t = (key: MessageKey, params?: MessageParams) => translate("en", key, params);

function buildStatementDoc(withMark = true) {
  const blocks = statementBlocks(
    {
      uses: [{ use: "outside-agent-change-accepted", model: "Claude Haiku 5.5", times: 2 }],
      headings: true,
      sections: [{ title: "Summary", kept: 1, rewritten: 0, words: 42 }],
      removed: 0,
      citations: {
        found: 2,
        notFound: 0,
        cantCheck: 0,
        unsupported: 0,
        contradicted: 0,
        checking: 0,
      },
      sentences: {
        supported: 2,
        unsupported: 0,
        contradicted: 0,
        notFound: 0,
        ownView: 0,
        worksOut: 0,
        needsRecheck: 0,
        notChecked: 0,
      },
      carried: {
        supported: 0,
        unsupported: 0,
        contradicted: 0,
        notFound: 0,
        ownView: 0,
        worksOut: 0,
        needsRecheck: 0,
        notChecked: 0,
      },
      checked: [
        {
          sentence: "The south berth upgrade cost £2.4 million.",
          result: "supported",
          model: "Claude Haiku 5.5",
          checkedAt: "2026-12-21T10:00:00.000Z",
          carried: false,
        },
      ],
      unread: [],
    },
    "en",
    "2026-12-21T12:00:00.000Z",
  );
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact(() => {
    insertBlocks(fragment, blocks);
    if (withMark) writeAppRecordLines(doc, fragment);
  });
  return { doc, fragment };
}

function readHealthAndState(doc: Y.Doc) {
  const root = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(MIND_CONTENT_FIELD), schema);
  const health = noteHealth(root, {
    claims: [],
    appRecordLines: appRecordLinesOf(doc),
    citationCheck: () => "found",
  });
  const state = noteStateOf(health, 0, 0);
  return { root, health, state };
}

describe("AI use statement app-written lines (#4872)", () => {
  // protects=#4872 an AI use statement Note marked at creation is not counted as unchecked on Home, on its Check button or in Export, while pressing Check still finds its sentences, older unmarked statements stay counted, and any User edit or addition counts normally; fails_when=statement lines count as unchecked or user edits/additions are skipped or Check is disabled
  test("leaves out unchanged statement lines on Home, Check button and Export while keeping Check pressable", () => {
    const { doc, fragment } = buildStatementDoc(true);
    expect(isAppRecordNote(doc)).toBe(true);
    expect(appRecordLinesOf(doc).size).toBeGreaterThan(0);

    const { root, health, state } = readHealthAndState(doc);
    expect(health.toCheck).toEqual([]);
    expect(health.checkable).toBe(0);
    expect(state).toBeNull();

    // Home does not offer "N sentences not checked yet".
    const homeStep = chooseHomeNextStep({
      exported: true,
      saved: null,
      note: {
        mind: {
          id: "stmt-1",
          title: "AI use statement: Harbour review",
          autoTitle: "",
          kind: "note",
          folderId: null,
          createdAt: "2026-12-21T12:00:00.000Z",
          updatedAt: "2026-12-21T12:00:00.000Z",
        },
        health,
        state,
      },
    });
    expect(homeStep).toBeNull();

    // Export shows no unchecked warning.
    expect(exportStateLine(state, health.toCheck.length, t, "en")).toBeNull();

    // Check button is quiet and pressable (not disabled, no unchecked count).
    expect(
      checkButtonOf(
        {
          state,
          running: null,
          asked: null,
          waiting: false,
          justChecked: false,
          wholeCheck: false,
        },
        t,
        "en",
      ),
    ).toBeNull();
    const button = restingCheckButtonView(
      {
        waitingChanges: 0,
        checkedNoClaims: false,
        justChecked: false,
        appRecord: isAppRecordNote(doc),
        meeting: false,
      },
      t,
    );
    expect(button.disabled).toBe(false);
    expect(button.kind).toBe("unavailable");
    expect(button.words).toBe("Check");
    expect(button.title).toBe("");

    // Pressing Check still finds the Note's sentences.
    const editorState = EditorState.create({ doc: root });
    expect(sentencesToCheck(editorState).length).toBeGreaterThan(0);

    // Adding a User sentence counts ONLY that added sentence.
    doc.transact(() => {
      const added = new Y.XmlElement("paragraph");
      added.setAttribute(BLOCK_ID_ATTRIBUTE, "user-added-1");
      added.insert(0, [new Y.XmlText("The harbour board approved £3.1 million on 10 March 2026.")]);
      fragment.insert(fragment.length, [added]);
    });
    const afterAdd = readHealthAndState(doc);
    expect(afterAdd.health.toCheck).toHaveLength(1);
    expect(afterAdd.state?.kind).toBe("not-checked");
    expect(
      exportStateLine(afterAdd.state, afterAdd.health.toCheck.length, t, "en")?.label,
    ).toContain("1 sentence not checked yet");

    // Editing an app-written paragraph makes that edited line count too.
    doc.transact(() => {
      const first = fragment.get(0);
      if (first instanceof Y.XmlElement) {
        const textNode = first.get(0);
        if (textNode instanceof Y.XmlText) {
          textNode.insert(textNode.length, " Reviewed by the compliance team on 22 December 2026.");
        }
      }
    });
    const afterEdit = readHealthAndState(doc);
    expect(afterEdit.health.toCheck.length).toBeGreaterThan(1);
  });

  test("keeps statements made before this change counted as they were", () => {
    const { doc } = buildStatementDoc(false);
    expect(isAppRecordNote(doc)).toBe(false);
    expect(doc.getMap(MIND_SETTINGS_FIELD).get(APP_RECORD_LINES_KEY)).toBeUndefined();
    const { health, state } = readHealthAndState(doc);
    expect(health.toCheck.length).toBeGreaterThan(0);
    expect(state?.kind).toBe("not-checked");
  });
});
