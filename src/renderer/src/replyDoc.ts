/**
 * Decoding, evaluating, and preparing a Note conversation reply's check document (#3889).
 * Reuses the Note's exact ProseMirror schema, `claimsOf`, `noteHealth`, `noteStateOf`, and
 * `wholeCheckStands` so a reply's Check button, marks, and cards match a Note 1-to-1.
 */
import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  CLAIM_CHECK_MARK,
  type KeptCitationText,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  type MindCheckRun,
  type NoteCitation,
} from "../../core/api";
import type { MarkJSON, NodeJSON } from "../../shared/blockJson";
import { citationState, type LiveDocument } from "../../shared/citations";
import type { NoteFooting } from "../../shared/claimChecks";
import { readMindCheck } from "../../shared/mindCheck";
import { replyBlocks } from "../../shared/replyBlocks";
import { wholeCheckStands } from "./editor/checkCardStage";
import { claimsOf, type ShownClaim } from "./editor/claimChecks";
import { type NoteHealth, noteHealth } from "./editor/healthCounts";
import { noteExtensions } from "./editor/noteSchema";
import { type NoteState, noteStateOf } from "./noteState";

const NO_FOOTING: NoteFooting = new Map();

let cachedSchema: Schema | null = null;
const replySchema = (): Schema => (cachedSchema ??= getSchema(noteExtensions()));

export interface ParsedReply {
  root: ProseMirrorNode;
  blocks: NodeJSON[];
  checkRun: MindCheckRun | null;
}

/**
 * Decodes a reply into ProseMirror form: from its persisted Yjs `checkDoc` once checked (carrying
 * ClaimCheck marks and MindCheckRun settings), else from `replyBlocks(reply, citations)`.
 */
export function parseReplyContent(
  reply: string,
  citations: readonly NoteCitation[],
  checkDoc: Uint8Array | null,
): ParsedReply {
  const schema = replySchema();
  if (checkDoc && checkDoc.byteLength > 0) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, checkDoc);
      const root = yXmlFragmentToProseMirrorRootNode(
        doc.getXmlFragment(MIND_CONTENT_FIELD),
        schema,
      );
      const json = root.toJSON() as { content?: NodeJSON[] };
      const checkRun = readMindCheck(doc.getMap(MIND_SETTINGS_FIELD));
      return { root, blocks: json.content ?? [], checkRun };
    } finally {
      doc.destroy();
    }
  }
  const blocks = replyBlocks(reply, citations);
  const root = schema.nodeFromJSON({
    type: "doc",
    content: blocks.length > 0 ? blocks : [{ type: "paragraph" }],
  });
  return { root, blocks, checkRun: null };
}

export interface ReplyCheckEvaluation {
  health: NoteHealth;
  state: NoteState | null;
  wholeCheck: boolean;
  claims: readonly ShownClaim[];
  checkRun: MindCheckRun | null;
}

/** Evaluates a reply's health and NoteState by the Note's exact rules. */
export function evaluateReplyCheck({
  reply,
  citations,
  checkDoc,
  documents,
  keptCitationTexts,
  folderId,
  keptInside = null,
}: {
  reply: string;
  citations: readonly NoteCitation[];
  checkDoc: Uint8Array | null;
  documents: readonly LiveDocument[] | null;
  keptCitationTexts: readonly KeptCitationText[];
  folderId: string | null;
  keptInside?: ((documentId: string) => string | null) | null;
}): ReplyCheckEvaluation {
  const parsed = parseReplyContent(reply, citations, checkDoc);
  const versions =
    documents === null
      ? null
      : new Map(documents.map((document) => [document.id, document.contentHash]));
  const { claims, kept } = claimsOf(parsed.root, {
    footing: NO_FOOTING,
    versions,
    folderId,
    scope: null,
    keptInside,
  });
  const health = noteHealth(parsed.root, {
    claims,
    citationCheck: (attributes) => citationState(attributes, documents, keptCitationTexts).check,
    skipped: new Set(parsed.checkRun?.skipped ?? []),
    unexamined: new Set(parsed.checkRun?.unexamined ?? []),
    unchecked: new Set(parsed.checkRun?.unchecked ?? []),
    uncheckedBlocks: new Set(parsed.checkRun?.uncheckedBlocks ?? []),
    kept,
  });
  return {
    health,
    state: noteStateOf(health, 0, 0),
    wholeCheck: wholeCheckStands(parsed.checkRun, health),
    claims,
    checkRun: parsed.checkRun,
  };
}

/** Gives every carried ClaimCheck mark a fresh id so repeated inserts never collide in a Note. */
function withFreshClaimIds(
  nodes: readonly NodeJSON[],
  remap = new Map<string, string>(),
): NodeJSON[] {
  const remapMark = (mark: MarkJSON): MarkJSON => {
    if (mark.type !== CLAIM_CHECK_MARK || !mark.attrs || typeof mark.attrs.id !== "string") {
      return mark;
    }
    const existing = remap.get(mark.attrs.id);
    const id = existing ?? crypto.randomUUID();
    if (!existing) remap.set(mark.attrs.id, id);
    return { ...mark, attrs: { ...mark.attrs, id } };
  };
  return nodes.map((node) => ({
    ...node,
    ...(node.marks && { marks: node.marks.map(remapMark) }),
    ...(node.content && { content: withFreshClaimIds(node.content, remap) }),
  }));
}

/** Blocks and check-run metadata ready to insert into a Note via "Put it in the Note". */
export function replyBlocksToInsert(
  reply: string,
  citations: readonly NoteCitation[],
  checkDoc: Uint8Array | null,
): { blocks: NodeJSON[]; checkRun: MindCheckRun | null } {
  const parsed = parseReplyContent(reply, citations, checkDoc);
  return {
    blocks: withFreshClaimIds(parsed.blocks),
    checkRun: parsed.checkRun,
  };
}
