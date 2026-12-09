/**
 * Exhaustive contract test for Note schema ownership (`src/shared/noteContentOwnership.ts`, #4272):
 * walks every mark and every node attribute in both the live Note schema and the hidden-tab Note
 * schema and fails if any mark or attribute is unclassified or stale.
 */
import { getSchema } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  classifyNoteAttr,
  classifyNoteMark,
  NOTE_GLOBAL_ATTR_OWNERSHIP,
  NOTE_MARK_OWNERSHIP,
  NOTE_NODE_ATTR_OWNERSHIP,
} from "../../src/shared/noteContentOwnership";
import { snapshotHash, snapshotXmlElement } from "../../src/shared/xmlBlockSnapshot";

describe("Note schema user-editable vs app-owned classification (#4272)", () => {
  // protects=every mark and every node attribute in the Note schema is explicitly classified in noteContentOwnership.ts; fails_when=a new mark or attribute is added to the schema without classifying whether a person can edit it, or a stale entry remains
  test("classifies every mark and every node attribute across live and hidden Note schemas with no gaps or stale entries", () => {
    const schemas = [
      { label: "live", schema: getSchema(noteExtensions({ uniqueIds: true })) },
      { label: "readOnly", schema: getSchema(noteExtensions({ uniqueIds: false })) },
    ];

    const seenMarks = new Set<string>();
    const seenAttrsByNode = new Map<string, Set<string>>();
    const allSeenAttrs = new Set<string>();
    const unclassifiedMarks: string[] = [];
    const unclassifiedAttrs: string[] = [];

    for (const { label, schema } of schemas) {
      for (const markName of Object.keys(schema.marks)) {
        seenMarks.add(markName);
        if (classifyNoteMark(markName) === undefined) {
          unclassifiedMarks.push(`${label}:${markName}`);
        }
      }
      for (const [nodeName, nodeType] of Object.entries(schema.nodes)) {
        const attrs = Object.keys(nodeType.spec.attrs ?? {});
        const set = seenAttrsByNode.get(nodeName) ?? new Set<string>();
        seenAttrsByNode.set(nodeName, set);
        for (const attrName of attrs) {
          set.add(attrName);
          allSeenAttrs.add(attrName);
          if (classifyNoteAttr(nodeName, attrName) === undefined) {
            unclassifiedAttrs.push(`${label}:${nodeName}.${attrName}`);
          }
        }
      }
    }

    expect(
      unclassifiedMarks,
      "Classify every Note schema mark as 'user' or 'app' in src/shared/noteContentOwnership.ts",
    ).toEqual([]);
    expect(
      unclassifiedAttrs,
      "Classify every Note schema node attribute as 'user' or 'app' in src/shared/noteContentOwnership.ts",
    ).toEqual([]);

    const staleMarks = Object.keys(NOTE_MARK_OWNERSHIP).filter((name) => !seenMarks.has(name));
    expect(staleMarks, "Remove stale marks from NOTE_MARK_OWNERSHIP").toEqual([]);

    const staleGlobalAttrs = Object.keys(NOTE_GLOBAL_ATTR_OWNERSHIP).filter(
      (name) => !allSeenAttrs.has(name),
    );
    expect(staleGlobalAttrs, "Remove stale global attrs from NOTE_GLOBAL_ATTR_OWNERSHIP").toEqual(
      [],
    );

    const staleNodeAttrs: string[] = [];
    for (const [nodeName, attrs] of Object.entries(NOTE_NODE_ATTR_OWNERSHIP)) {
      const present = seenAttrsByNode.get(nodeName);
      for (const attrName of Object.keys(attrs)) {
        if (!present?.has(attrName)) staleNodeAttrs.push(`${nodeName}.${attrName}`);
      }
    }
    expect(staleNodeAttrs, "Remove stale node attrs from NOTE_NODE_ATTR_OWNERSHIP").toEqual([]);
  });

  // protects=editableOnly snapshots drop app-owned marks/attrs while keeping user-editable text, marks, and attrs; fails_when=a check mark or citation verdict changes the editable snapshot, or a person's bold/heading edit is ignored
  test("editableOnly snapshot ignores app-owned marks and attrs while staying sensitive to user-editable changes", () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment("content");
    const p = new Y.XmlElement("paragraph");
    p.setAttribute(BLOCK_ID_ATTRIBUTE, "b1");
    const text = new Y.XmlText("Revenue was 48.2m.");
    const cite = new Y.XmlElement(CITATION_NODE);
    cite.setAttribute("documentId", "doc-1");
    cite.setAttribute("quote", "48.2m");
    p.insert(0, [text, cite]);
    frag.insert(0, [p]);

    const baseline = snapshotXmlElement(p, () => true, { editableOnly: true });
    expect(baseline).not.toBeNull();
    if (!baseline) throw new Error("Expected baseline snapshot");
    const baselineHash = snapshotHash(baseline);

    // App-owned metadata writes: claimCheck mark, generated mark, citation id & verdict, pending proposal.
    doc.transact(() => {
      text.format(0, text.length, {
        [CLAIM_CHECK_MARK]: { id: "chk-1", state: "supported" },
        [GENERATED_MARK]: {},
      });
      cite.setAttribute("id", "cite-1");
      cite.setAttribute("verdict", "supported");
      cite.setAttribute("pageChecked", "1");
      p.setAttribute(PROPOSAL_ATTRIBUTE, {
        id: "prop-1",
        request: "r1",
        kind: "edit",
      } as unknown as string);
      text.insert(text.length, " pending", {
        [PROPOSAL_INSERT_MARK]: { id: "prop-2", request: "r2" },
      });
    });

    const afterAppWrites = snapshotXmlElement(p, () => true, { editableOnly: true });
    expect(afterAppWrites).not.toBeNull();
    if (!afterAppWrites) throw new Error("Expected post-app snapshot");
    expect(snapshotHash(afterAppWrites)).toBe(baselineHash);

    // User-editable mark (bold) MUST change the editableOnly snapshot.
    doc.transact(() => {
      text.format(0, 7, { bold: true });
    });
    const afterBold = snapshotXmlElement(p, () => true, { editableOnly: true });
    expect(afterBold).not.toBeNull();
    if (!afterBold) throw new Error("Expected post-bold snapshot");
    expect(snapshotHash(afterBold)).not.toBe(baselineHash);

    doc.destroy();
  });
});
