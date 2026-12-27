import { createHash } from "node:crypto";
import * as Y from "yjs";
import {
  type Citation,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  MIND_COMMENTS_FIELD,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";

import { KEYED_MARKS, markKeyOf } from "../../src/shared/markKeys";
import { wordLookOf } from "../../src/shared/wordLook";

/** The verdicts a check of a sentence leaves, each a mark a person sees on it. */
export const CHECK_STATES = ["supported", "unsupported", "contradicted", "not-checked"] as const;
export type CheckState = (typeof CHECK_STATES)[number];

export type Run =
  | { text: string }
  | { citation: Citation }
  | { check: { id: string; state: CheckState; text: string; evidence: Citation | null } }
  | { comment: { id: string; on: string; said: string } };

export type PlannedBlock =
  | { heading: string }
  | { runs: Run[] }
  | { picture: { src: string; alt: string } };

const FIELDS = ["passageId", "documentId", "contentHash", "pageFrom", "pageTo", "quote"] as const;

function checkOf(check: Extract<Run, { check: unknown }>["check"], documentId: string | null) {
  const versions = documentId ? [{ documentId, contentHash: check.evidence?.contentHash }] : [];
  const part = { says: null, unsupported: null, calculation: null, detail: null };
  return {
    id: check.id,
    request: check.id,
    action: "check-against-documents",
    state: check.state,
    reason: check.state === "not-checked" ? "absence-read-limit" : null,
    providerId: null,
    modelId: "stand-in",
    text: check.text,
    evidence: check.state === "not-checked" ? null : check.evidence,
    ...part,
    unsupported:
      check.state === "unsupported"
        ? { word: "not-found", reason: "No Document says so.", covered: null, uncovered: null }
        : null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions,
    excluded: [],
    checkedAt: "2026-11-20T09:00:00.000Z",
  };
}

function appendParagraph(
  blocks: Y.XmlFragment,
  runs: readonly Run[],
  comments: Y.Map<unknown>,
): void {
  const paragraph = new Y.XmlElement("paragraph");
  blocks.push([paragraph]);
  paragraph.setAttribute("id", crypto.randomUUID());
  let text: Y.XmlText | null = null;
  const textRun = () => {
    if (!text) {
      text = new Y.XmlText();
      paragraph.push([text]);
    }
    return text;
  };
  for (const run of runs) {
    if ("citation" in run) {
      const node = new Y.XmlElement("citation");
      paragraph.push([node]);
      for (const [key, value] of Object.entries(run.citation))
        node.setAttribute(key, value as string);
      text = null;
    } else if ("check" in run) {
      const at = textRun();
      at.insert(at.length, run.check.text, {
        [markKeyOf(CLAIM_CHECK_MARK, run.check.id)]: checkOf(
          run.check,
          run.check.evidence?.documentId ?? null,
        ),
      });
    } else if ("comment" in run) {
      const at = textRun();
      at.insert(at.length, run.comment.on, {
        [markKeyOf(COMMENT_MARK, run.comment.id)]: { id: run.comment.id },
      });
      comments.set(run.comment.id, {
        id: run.comment.id,
        author: null,
        createdAt: "2026-11-21T10:00:00.000Z",
        text: run.comment.said,
        resolvedAt: null,
        replies: [],
      });
    } else {
      const at = textRun();
      at.insert(at.length, run.text);
    }
  }
}

/** A Note of these Blocks, as one Yjs update in the form the editor stores. */
export function noteUpdate(blocks: readonly PlannedBlock[]): Uint8Array {
  const doc = new Y.Doc();
  const comments = doc.getMap(MIND_COMMENTS_FIELD);
  const fragment = doc.getXmlFragment("blocks");
  for (const block of blocks) {
    if ("picture" in block) {
      const picture = new Y.XmlElement("picture");
      fragment.push([picture]);
      picture.setAttribute("id", crypto.randomUUID());
      picture.setAttribute("src", block.picture.src);
      picture.setAttribute("alt", block.picture.alt);
    } else if ("heading" in block) {
      const heading = new Y.XmlElement("heading");
      fragment.push([heading]);
      heading.setAttribute("id", crypto.randomUUID());
      heading.setAttribute("level", 2 as unknown as string);
      heading.insert(0, [new Y.XmlText(block.heading)]);
    } else {
      appendParagraph(fragment, block.runs, comments);
    }
  }
  return Y.encodeStateAsUpdate(doc);
}

export interface NoteMark {
  name: string;
  id: string;
  state: string | null;
  on: string;
  /** For `claimCheck` marks: stored verdict evidence, reasons and Document versions. */
  reason?: string | null;
  detail?: string | null;
  says?: string | null;
  unsupported?: unknown;
  evidence?: Record<(typeof FIELDS)[number], unknown> | null;
  versions?: { documentId: string; contentHash: string | null }[];
}

export interface NoteRead {
  text: string;
  /** Pictures by their alt text and SHA-256 digest of their stored content. */
  pictures: string[];
  citations: Record<(typeof FIELDS)[number], unknown>[];
  marks: NoteMark[];
  comments: { id: string; text: string; resolved: boolean; replies: string[] }[];
  /** Blocks of other kinds than paragraphs and headings, by name: pictures, tables, changes. */
  others: Record<string, number>;
  /** The version of the look its Word file gave it; null for a Note not made from one. */
  wordLook: number | null;
}

const markName = (key: string): string => key.split("--")[0] ?? key;

const citationFields = (attributes: Record<string, unknown>) =>
  Object.fromEntries(FIELDS.map((field) => [field, attributes[field] ?? null])) as Record<
    (typeof FIELDS)[number],
    unknown
  >;

const pictureDigest = (element: Y.XmlElement): string => {
  const src = String(element.getAttribute("src") ?? "");
  const digest = createHash("sha256").update(src).digest("hex");
  return `${String(element.getAttribute("alt") ?? "")}:${digest}`;
};

function readBlockProposal(element: Y.XmlElement, read: NoteRead): void {
  const proposal = element.getAttribute(PROPOSAL_ATTRIBUTE) as {
    id?: string;
    request?: string;
  } | null;
  if (proposal && typeof proposal === "object") {
    read.marks.push({
      name: "proposalBlock",
      id: proposal.id ?? "",
      state: proposal.request ?? null,
      on: element.nodeName,
    });
  }
}

function readMark(name: string, value: unknown, on: string): NoteMark {
  const held = value as {
    id?: string;
    state?: string;
    request?: string;
    reason?: string | null;
    detail?: string | null;
    says?: string | null;
    unsupported?: unknown;
    evidence?: Record<string, unknown> | null;
    versions?: { documentId?: unknown; contentHash?: unknown }[];
  };
  const base: NoteMark = {
    name,
    id: held.id ?? "",
    state: held.state ?? held.request ?? null,
    on,
  };
  if (name !== CLAIM_CHECK_MARK) return base;
  const versions = Array.isArray(held.versions)
    ? held.versions
        .map((version) => ({
          documentId: String(version.documentId ?? ""),
          contentHash: version.contentHash == null ? null : String(version.contentHash),
        }))
        .sort((a, b) =>
          `${a.documentId}:${a.contentHash ?? ""}`.localeCompare(
            `${b.documentId}:${b.contentHash ?? ""}`,
          ),
        )
    : [];
  return {
    ...base,
    reason: held.reason ?? null,
    detail: held.detail ?? null,
    says: held.says ?? null,
    unsupported: held.unsupported ?? null,
    evidence: held.evidence ? citationFields(held.evidence) : null,
    versions,
  };
}

function readElement(element: Y.XmlElement, read: NoteRead, line: string[]): void {
  readBlockProposal(element, read);
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const op of child.toDelta() as {
        insert: unknown;
        attributes?: Record<string, unknown>;
      }[]) {
        if (typeof op.insert !== "string") continue;
        line.push(op.insert);
        for (const [key, value] of Object.entries(op.attributes ?? {})) {
          const name = markName(key);
          if (!(KEYED_MARKS as readonly string[]).includes(name)) continue;
          read.marks.push(readMark(name, value, op.insert));
        }
      }
    } else if (child instanceof Y.XmlElement) {
      if (child.nodeName === "citation") {
        read.citations.push(citationFields(child.getAttributes() as Record<string, unknown>));
        line.push("[c]");
      } else if (child.nodeName === "picture") {
        read.pictures.push(pictureDigest(child));
      } else {
        if (!["paragraph", "heading"].includes(child.nodeName))
          read.others[child.nodeName] = (read.others[child.nodeName] ?? 0) + 1;
        const inner: string[] = [];
        readElement(child, read, inner);
        line.push(inner.join(""), "\n");
      }
    }
  }
}

/** What a Note holds that a person sees, from its stored state, the same in any version. */
export function readNote(state: Uint8Array): NoteRead {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const read: NoteRead = {
    text: "",
    pictures: [],
    citations: [],
    marks: [],
    comments: [],
    others: {},
    wordLook: wordLookOf(doc)?.version ?? null,
  };
  const line: string[] = [];
  for (const block of doc.getXmlFragment("blocks").toArray()) {
    if (block instanceof Y.XmlElement) {
      if (block.nodeName === "picture") {
        read.pictures.push(pictureDigest(block));
        continue;
      }
      if (!["paragraph", "heading"].includes(block.nodeName))
        read.others[block.nodeName] = (read.others[block.nodeName] ?? 0) + 1;
      const inner: string[] = [];
      readElement(block, read, inner);
      line.push(inner.join(""), "\n");
    }
  }
  read.text = line.join("").replace(/\n+/g, "\n").trim();
  for (const [id, value] of doc.getMap(MIND_COMMENTS_FIELD).entries()) {
    const comment = value as {
      text?: string;
      resolvedAt?: string | null;
      replies?: { text?: string }[];
    };
    read.comments.push({
      id,
      text: comment.text ?? "",
      resolved: Boolean(comment.resolvedAt),
      replies: Array.isArray(comment.replies) ? comment.replies.map((r) => r.text ?? "") : [],
    });
  }
  read.comments.sort((a, b) => a.id.localeCompare(b.id));
  return read;
}
