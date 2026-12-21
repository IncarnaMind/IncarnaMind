/**
 * Word comments, replies and resolved state (#328): reads `comments.xml`,
 * `commentsExtended.xml`, and Word 365's `commentsIds.xml` + `commentsExtensible.xml`
 * UTC timestamps into Mind comment threads.
 */
import type { MindComment } from "../../api";
import { isAiTextNote } from "./docxCommentPlaces";
import { ExtractionError } from "./errors";
import { elements, parseXml, walk, type XmlElement } from "./xml";
import { PartTooLargeError } from "./zip";

/** A comment's author, date and text, and its place in the file (#328). */
interface Comment {
  author: string;
  /** Normalized ISO 8601 UTC date, or null when the file had no usable date. */
  date: string | null;
  text: string;
  /** Its last paragraph's `w14:paraId`, which `commentsExtended.xml` names; null when it has none. */
  paraId: string | null;
  /** The `w14:paraId` of the comment it replies to; null for a comment of its own. */
  parentParaId: string | null;
  /** `w15:done`: the file marks it resolved. */
  done: boolean;
}

const HAS_TIMEZONE = /(?:Z|[+-]\d{2}:?\d{2})$/iu;

// Word's dates are UTC: a file that leaves its zone off is read as one, never as this computer's time.
function parseWordDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(HAS_TIMEZONE.test(trimmed) ? trimmed : `${trimmed}Z`);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/**
 * The file's comments as the Mind's own (#328): one record per thread, its
 * replies in the file's order, and the resolved state `commentsExtended.xml`
 * gives. Each record's id names it in the comment mark on its words.
 */
function commentThreads(comments: Map<string, Comment>): {
  records: MindComment[];
  idOfWord: Map<string, string>;
} {
  const idOfWord = new Map<string, string>();
  const byWord = new Map<string, MindComment>();
  const byParaId = new Map<string, { record: MindComment; comment: Comment }>();
  for (const [wordId, comment] of comments) {
    // Derived from the file's id, so reading the package again gives the same marks: a commented
    // paragraph read for its look isn't taken for one the User edited (#328).
    const id = `word-comment-${wordId}`;
    const date = comment.date ?? new Date().toISOString();
    const record: MindComment = {
      id,
      author: comment.author,
      createdAt: date,
      text: comment.text,
      resolvedAt: comment.done ? date : null,
      replies: [],
    };
    idOfWord.set(wordId, id);
    byWord.set(wordId, record);
    if (comment.paraId) byParaId.set(comment.paraId.toUpperCase(), { record, comment });
  }
  const resolved = new Map<string, MindComment | null>();
  const topOf = (startKey: string): MindComment | null => {
    const cached = resolved.get(startKey);
    if (cached !== undefined) return cached;
    const path: string[] = [];
    const onPath = new Set<string>();
    let cur: string | null = startKey;
    let result: MindComment | null = null;
    let cyclic = false;
    while (cur) {
      const hit = resolved.get(cur);
      if (hit !== undefined) {
        result = hit;
        break;
      }
      if (onPath.has(cur)) {
        cyclic = true;
        break;
      }
      const found = byParaId.get(cur);
      if (!found) break;
      onPath.add(cur);
      path.push(cur);
      result = found.record;
      cur = found.comment.parentParaId?.toUpperCase() ?? null;
    }
    const target = cyclic ? null : result;
    for (const key of path) resolved.set(key, target);
    return target;
  };
  const rootOf = (comment: Comment): MindComment | null => {
    const parentKey = comment.parentParaId?.toUpperCase() ?? null;
    return parentKey ? topOf(parentKey) : null;
  };
  const records: MindComment[] = [];
  for (const [wordId, comment] of comments) {
    const record = byWord.get(wordId);
    if (!record) continue;
    const parent = rootOf(comment);
    const idNumber = Number(wordId);
    const word =
      Number.isInteger(idNumber) && idNumber >= 0
        ? { word: { id: idNumber, paraId: comment.paraId } }
        : {};
    if (parent && parent !== record) {
      // Word gives a reply its own range around its parent's words: the mark names the thread.
      idOfWord.set(wordId, parent.id);
      parent.replies.push({
        id: record.id,
        author: record.author,
        createdAt: record.createdAt,
        text: record.text,
        ...word,
      });
    } else {
      records.push({ ...record, ...word });
    }
  }
  return { records, idOfWord };
}

/** Reads comment parts from a Word package into threaded `MindComment` records and word-id map. */
export async function readWordComments(
  read: (relSuffix: string) => Promise<string | undefined>,
  readBlockText: (container: XmlElement) => string,
): Promise<{ records: MindComment[]; idOfWord: Map<string, string> }> {
  const comments = new Map<string, Comment>();
  const extended = new Map<string, { parent: string | null; done: boolean }>();
  // Word 365's UTC timestamp sidecars are optional: skip a damaged or over-part-limit one while
  // keeping the archive's overall inflated-size limit in force (#4812).
  const readOptional = async (suffix: string): Promise<XmlElement | null> => {
    try {
      const xml = await read(suffix);
      return xml ? parseXml(xml) : null;
    } catch (error) {
      if (
        error instanceof ExtractionError &&
        error.reason === "too-large" &&
        !(error instanceof PartTooLargeError)
      ) {
        throw error;
      }
      return null;
    }
  };
  const [extendedXml, idsRoot, extensibleRoot, commentsXml] = await Promise.all([
    read("/commentsExtended"),
    readOptional("/commentsIds"),
    readOptional("/commentsExtensible"),
    read("/comments"),
  ]);
  for (const each of extendedXml ? elements(parseXml(extendedXml)) : []) {
    if (each.name !== "w15:commentEx") continue;
    const paraId = each.attrs["w15:paraId"];
    if (!paraId) continue;
    extended.set(paraId.toUpperCase(), {
      parent: each.attrs["w15:paraIdParent"] ?? null,
      done: each.attrs["w15:done"] === "1" || each.attrs["w15:done"] === "true",
    });
  }
  // Word 365 keeps authoritative UTC timestamps in commentsExtensible.xml keyed via commentsIds.xml.
  const dateUtcByParaId = new Map<string, string>();
  if (idsRoot && extensibleRoot) {
    const utcByDurable = new Map<string, string>();
    for (const each of elements(extensibleRoot)) {
      const durable = each.attrs["w16cex:durableId"];
      const utc = each.attrs["w16cex:dateUtc"];
      if (each.name === "w16cex:commentExtensible" && durable && utc) {
        utcByDurable.set(durable.toUpperCase(), utc);
      }
    }
    for (const each of elements(idsRoot)) {
      const paraId = each.attrs["w16cid:paraId"];
      const durable = each.attrs["w16cid:durableId"];
      const utc = durable ? utcByDurable.get(durable.toUpperCase()) : undefined;
      if (each.name === "w16cid:commentId" && paraId && utc) {
        dateUtcByParaId.set(paraId.toUpperCase(), utc);
      }
    }
  }
  for (const comment of commentsXml ? elements(parseXml(commentsXml)) : []) {
    const id = comment.attrs["w:id"];
    if (comment.name !== "w:comment" || id === undefined || isAiTextNote(comment)) continue;
    // A comment is named by its last paragraph's `w14:paraId`, which commentsExtended names.
    const paragraphs = [...walk(comment)].filter((each) => each.name === "w:p");
    const paraId = paragraphs.at(-1)?.attrs["w14:paraId"] ?? null;
    const paraKey = paraId?.toUpperCase() ?? null;
    const link = paraKey ? extended.get(paraKey) : undefined;
    const rawDate = comment.attrs["w:date"] ?? "";
    const dateUtc = paraKey ? dateUtcByParaId.get(paraKey) : undefined;
    const date = HAS_TIMEZONE.test(rawDate.trim())
      ? (parseWordDate(rawDate) ?? parseWordDate(dateUtc))
      : (parseWordDate(dateUtc) ?? parseWordDate(rawDate));
    comments.set(id, {
      author: comment.attrs["w:author"]?.trim() ?? "",
      date,
      text: readBlockText(comment),
      paraId,
      parentParaId: link?.parent ?? null,
      done: link?.done ?? false,
    });
  }
  return commentThreads(comments);
}
