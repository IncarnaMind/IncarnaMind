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
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  type KeptCitationText,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  type MindCheckRun,
  type NoteCitation,
  type UnreadFile,
} from "../../core/api";
import { analysisCaptionTitle } from "../../shared/analysisCaption";
import { citationNode, type MarkJSON, type NodeJSON } from "../../shared/blockJson";
import { placeCitationsInBlocks } from "../../shared/citationStop";
import { citationState, type LiveDocument } from "../../shared/citations";
import type { KeptMark, NoteFooting } from "../../shared/claimChecks";
import { withoutTitles } from "../../shared/deckTitles";
import { readMindCheck } from "../../shared/mindCheck";
import { versionsNow } from "../../shared/readAlike";
import { replyBlocks } from "../../shared/replyBlocks";
import { unreadInFile } from "../../shared/unreadPlaces";
import type { Verification } from "../../shared/verification";
import { isTabularFile } from "../../shared/workbookNotFound";
import { wholeCheckStands } from "./editor/checkCardStage";
import { claimsOf, type ShownClaim } from "./editor/claimChecks";
import { type NoteHealth, noteHealth } from "./editor/healthCounts";
import { noteExtensions } from "./editor/noteSchema";
import { differsOf, type NoteState, noteStateOf } from "./noteState";
import { unreadForCard, unreadInChecks } from "./unreadInChecks";

const NO_FOOTING: NoteFooting = new Map();

let cachedSchema: Schema | null = null;
const replySchema = (): Schema => (cachedSchema ??= getSchema(noteExtensions()));

export interface ParsedReply {
  root: ProseMirrorNode;
  blocks: NodeJSON[];
  checkRun: MindCheckRun | null;
}

function matchLiveCitation(
  attrs: Readonly<Record<string, unknown>> | undefined,
  citations: readonly NoteCitation[],
): NoteCitation | null {
  if (!attrs || citations.length === 0) return null;
  const passageId = typeof attrs.passageId === "string" ? attrs.passageId : "";
  const documentId = typeof attrs.documentId === "string" ? attrs.documentId : "";
  const quote = typeof attrs.quote === "string" ? attrs.quote : "";
  if (passageId) {
    const exact = citations.find(
      (each) => each.citation.passageId === passageId && each.citation.quote === quote,
    );
    if (exact) return exact;
  }
  if (documentId) {
    const byDoc = citations.find(
      (each) => each.citation.documentId === documentId && each.citation.quote === quote,
    );
    if (byDoc) return byDoc;
  }
  if (!documentId && !passageId) {
    const byQuote = citations.find(
      (each) => !each.citation.documentId && each.citation.quote === quote,
    );
    if (byQuote) return byQuote;
  }
  return null;
}

/**
 * Reconciles persisted Citation nodes inside a checked reply's `checkDoc` against the live
 * reach-filtered `citations` from `citationsNow`: updates live attributes for in-reach Citations
 * and omits Citations whose Folder was removed from the connection (#3889).
 */
function reconcileCheckedCitations(
  nodes: readonly NodeJSON[],
  citations: readonly NoteCitation[],
): NodeJSON[] {
  const out: NodeJSON[] = [];
  for (const node of nodes) {
    if (node.type === CITATION_NODE) {
      const live = matchLiveCitation(node.attrs, citations);
      if (!live) continue;
      const fresh = citationNode(live.citation);
      const id = typeof node.attrs?.id === "string" ? node.attrs.id : undefined;
      out.push({
        ...node,
        attrs: { ...fresh.attrs, ...(id !== undefined && { id }) },
      });
      continue;
    }
    if (node.content) {
      out.push({ ...node, content: reconcileCheckedCitations(node.content, citations) });
    } else {
      out.push(node);
    }
  }
  return out;
}

/**
 * Decodes a reply into ProseMirror form: from its persisted Yjs `checkDoc` once checked (carrying
 * ClaimCheck marks and MindCheckRun settings, with Citation chips reconciled to live reach), else
 * from `replyBlocks(reply, citations)`.
 */
export function parseReplyContent(
  reply: string,
  citations: readonly NoteCitation[],
  checkDoc: Uint8Array | null,
  options?: { streaming?: boolean },
): ParsedReply {
  const schema = replySchema();
  if (checkDoc && checkDoc.byteLength > 0) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, checkDoc);
      const storedRoot = yXmlFragmentToProseMirrorRootNode(
        doc.getXmlFragment(MIND_CONTENT_FIELD),
        schema,
      );
      const json = storedRoot.toJSON() as { content?: NodeJSON[] };
      const blocks = reconcileCheckedCitations(json.content ?? [], citations);
      const root = schema.nodeFromJSON({
        type: "doc",
        content: blocks.length > 0 ? blocks : [{ type: "paragraph" }],
      });
      const checkRun = readMindCheck(doc.getMap(MIND_SETTINGS_FIELD));
      return { root, blocks, checkRun };
    } finally {
      doc.destroy();
    }
  }
  const blocks = replyBlocks(reply, citations, options);
  const root = schema.nodeFromJSON({
    type: "doc",
    content: blocks.length > 0 ? blocks : [{ type: "paragraph" }],
  });
  return { root, blocks, checkRun: null };
}

export interface ReplyCheckEvaluation {
  health: NoteHealth;
  state: NoteState | null;
  /** The files its checks couldn't read that its card names; none for a reply. */
  unread: readonly UnreadFile[];
  wholeCheck: boolean;
  claims: readonly ShownClaim[];
  checkRun: MindCheckRun | null;
}

/** What the Note's rules read a check's document with. */
export interface CheckContext {
  documents: readonly LiveDocument[] | null;
  keptCitationTexts: readonly KeptCitationText[];
  folderId: string | null;
  keptInside?: ((documentId: string) => string | null) | null;
}

/** A file's counts: it has no Citations to add, so what backs a sentence makes it supported (#4956). */
const nothingToCite = (health: NoteHealth): NoteHealth => ({
  ...health,
  supported: health.supported + health.notYetCited.length,
  supportedAt: [...health.supportedAt, ...health.notYetCited].sort((a, b) => a - b),
  notYetCited: [],
  citable: [],
});

/** Evaluates a check document's health and NoteState by the Note's exact rules (#4170). */
export function evaluateCheck(
  parsed: Pick<ParsedReply, "root" | "checkRun"> & { doc?: Y.Doc },
  {
    documents,
    keptCitationTexts,
    folderId,
    keptInside = null,
    headings = false,
    verification = null,
    omitted,
  }: CheckContext & {
    headings?: boolean;
    verification?: Verification | null;
    omitted?: readonly KeptMark[];
  },
): ReplyCheckEvaluation {
  const versions = documents === null ? null : versionsNow(documents);
  const { claims, kept } = claimsOf(parsed.root, {
    footing: NO_FOOTING,
    versions,
    folderId,
    scope: null,
    keptInside,
    workbook: verification?.workbook ?? null,
  });
  const counted = noteHealth(parsed.root, {
    captionTitle: (attrs) => analysisCaptionTitle(parsed.doc ?? null, attrs),
    claims,
    wasChecked: parsed.checkRun !== null,
    checkReads: parsed.checkRun?.reads,
    citationCheck: (attributes) => citationState(attributes, documents, keptCitationTexts).check,
    skipped: new Set(parsed.checkRun?.skipped ?? []),
    unexamined: new Set(parsed.checkRun?.unexamined ?? []),
    unchecked: new Set(parsed.checkRun?.unchecked ?? []),
    uncheckedBlocks: new Set(parsed.checkRun?.uncheckedBlocks ?? []),
    kept,
    ...(omitted && { omitted }),
    ...(verification && { verification }),
    ...(isTabularFile(verification, documents) && { tabular: true }),
    ...(headings && { headings: true }),
  });
  const read = withoutTitles(headings ? nothingToCite(counted) : counted, verification);
  const health = {
    ...read,
    unreadPlaces: [...unreadInFile(verification?.unread), ...(read.unreadPlaces ?? [])],
  };
  const { unread, narrowUnread } = parsed.doc
    ? unreadInChecks(parsed.doc, claims)
    : { unread: [], narrowUnread: [] };
  const state = noteStateOf(health, unread.length, narrowUnread.length, differsOf(verification));
  return {
    health,
    state,
    unread: unreadForCard(unread, narrowUnread, state),
    wholeCheck: wholeCheckStands(parsed.checkRun, health),
    claims,
    checkRun: parsed.checkRun,
  };
}

/** Evaluates a reply's health and NoteState by the Note's exact rules. */
export function evaluateReplyCheck({
  reply,
  citations,
  checkDoc,
  ...context
}: CheckContext & {
  reply: string;
  citations: readonly NoteCitation[];
  checkDoc: Uint8Array | null;
}): ReplyCheckEvaluation {
  return evaluateCheck(parseReplyContent(reply, citations, checkDoc), context);
}

/** A file's check document decoded to its ProseMirror root without serialising `blocks` JSON (#4232). */
export function parseCheckRoot(state: Uint8Array): Omit<ParsedReply, "blocks"> & { doc: Y.Doc } {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const root = yXmlFragmentToProseMirrorRootNode(
    doc.getXmlFragment(MIND_CONTENT_FIELD),
    replySchema(),
  );
  return {
    doc,
    root,
    checkRun: readMindCheck(doc.getMap(MIND_SETTINGS_FIELD)),
  };
}

/** A file's check document as the Note's schema reads it (#4170). */
export function parseCheckDoc(state: Uint8Array): ParsedReply & { doc: Y.Doc } {
  const parsed = parseCheckRoot(state);
  const json = parsed.root.toJSON() as { content?: NodeJSON[] };
  return {
    ...parsed,
    blocks: json.content ?? [],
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
    blocks: withFreshClaimIds(placeCitationsInBlocks(parsed.blocks).blocks),
    checkRun: parsed.checkRun,
  };
}
