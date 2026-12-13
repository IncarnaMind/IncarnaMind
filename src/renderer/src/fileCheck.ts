/**
 * A file's check, the window's side (#4170): the check document kept with the file's version, read
 * as it changes, and evaluated by the Note's exact rules, so the file's Check button, its card and
 * the marks beside its text say what a Note's would.
 */
import { useEffect, useMemo, useState } from "react";
import {
  type CheckDoc,
  type CheckedItemVersion,
  type CheckItem,
  MIND_SETTINGS_FIELD,
} from "../../core/api";
import { mindCheckOf } from "../../shared/mindCheck";
import {
  checkableReferences,
  type ListBlock,
  type ListedReference,
} from "../../shared/referenceList";
import { readVerification, type Verification } from "../../shared/verification";
import { core } from "./core";
import type { ShownClaim } from "./editor/claimChecks";
import {
  type CheckContext,
  evaluateCheck,
  parseCheckRoot,
  type ReplyCheckEvaluation,
} from "./replyDoc";
import { useAppStore } from "./store";
import { useKeptInsideOf } from "./turnWall";

/** How a sentence's result is drawn beside the file's text. */
export type FileMarkState = "supported" | "look" | "contradicted" | "checking" | "not-checked";

export interface FileCheckMark {
  checkId: string;
  /** The line of the file the sentence was read from; null where the check doesn't say. */
  blockId: string | null;
  /** The sentence as the check read it: what is found again in the file's text. */
  text: string;
  state: FileMarkState;
  /** The page, slide or sheet page the sentence came from; null where the file has none. */
  page: number | null;
}

export interface FileCheckView {
  checkDoc: CheckDoc;
  evaluation: ReplyCheckEvaluation;
  verification: Verification | null;
  marks: readonly FileCheckMark[];
  /** The entries of the file's reference list a service can look up. */
  references: readonly ListedReference[];
  /** How many of them its check leaves out of the sentences it checks (#4244). */
  referencesLeftOut: number;
  /** A workbook's cells as their table names them, by the cell's line. */
  cellNames: Readonly<Record<string, string>>;
}

const markStateOf = (claim: ShownClaim): FileMarkState => {
  switch (claim.shown.state) {
    case "supported":
      return "supported";
    case "contradicted":
      return "contradicted";
    case "checking":
      return "checking";
    case "own-view":
    case "not-checked":
      return "not-checked";
    default:
      return "look";
  }
};

/** What the check's marks say, each with the place in the file its sentence came from. */
export function fileCheckMarks(
  claims: readonly ShownClaim[],
  verification: Verification | null,
): FileCheckMark[] {
  return claims
    .filter((claim) => claim.kind !== "chart")
    .map((claim) => {
      const blockId = claim.place?.blockId ?? null;
      const page = blockId ? (verification?.pages[blockId] ?? null) : null;
      const state = markStateOf(claim);
      return { checkId: claim.check.id, blockId, text: claim.sentence.text, state, page };
    });
}

/** The check document's text lines, as a reference list is read from them. */
function listBlocksOf(root: ReturnType<typeof parseCheckRoot>["root"]): ListBlock[] {
  const blocks: ListBlock[] = [];
  root.descendants((node) => {
    if (!node.isTextblock) return true;
    const id: unknown = node.attrs.id;
    if (typeof id === "string") {
      blocks.push({ id, heading: node.type.name === "heading", text: node.textContent });
    }
    return false;
  });
  return blocks;
}

/**
 * What each cell of the check document's tables is called (#3493): its row's first cell and its
 * column's heading, "Staff costs · Change (GBP m)", by the cell's line.
 */
function cellNamesOf(root: ReturnType<typeof parseCheckRoot>["root"]): Record<string, string> {
  const names: Record<string, string> = {};
  root.descendants((table) => {
    if (table.type.name !== "table") return true;
    const headings = table.firstChild;
    table.forEach((row) => {
      const label = row.firstChild?.textContent.trim() ?? "";
      row.forEach((cell, _offset, column) => {
        const heading = headings?.maybeChild(column)?.textContent.trim() ?? "";
        const named = [column > 0 ? label : "", heading].filter((each) => each !== "").join(" · ");
        if (named === "") return;
        cell.descendants((line) => {
          const id: unknown = line.attrs.id;
          if (line.isTextblock && typeof id === "string") names[id] = named;
          return !line.isTextblock;
        });
      });
    });
    return false;
  });
  return names;
}

interface CachedStructure {
  key: string;
  references: readonly ListedReference[];
  cellNames: Readonly<Record<string, string>>;
}

const MAX_CACHED_STRUCTURES = 16;
const structureCache = new Map<string, CachedStructure>();

function textHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

function structureOf(
  targetId: string,
  root: ReturnType<typeof parseCheckRoot>["root"],
  isWorkbook: boolean,
): CachedStructure {
  const key = `${root.childCount}:${root.content.size}:${isWorkbook ? 1 : 0}:${textHash(root.textContent)}`;
  const hit = structureCache.get(targetId);
  if (hit?.key === key) {
    structureCache.delete(targetId);
    structureCache.set(targetId, hit);
    return hit;
  }
  const built: CachedStructure = {
    key,
    references: checkableReferences(listBlocksOf(root)),
    cellNames: isWorkbook ? cellNamesOf(root) : {},
  };
  structureCache.set(targetId, built);
  if (structureCache.size > MAX_CACHED_STRUCTURES) {
    const oldest = structureCache.keys().next().value;
    if (oldest !== undefined) structureCache.delete(oldest);
  }
  return built;
}

/** Evaluates a file's check document with what the Note's rules read it with. */
export function evaluateFileCheck(checkDoc: CheckDoc, context: CheckContext): FileCheckView {
  const parsed = parseCheckRoot(checkDoc.state);
  try {
    const verification = readVerification(parsed.doc.getMap(MIND_SETTINGS_FIELD));
    const evaluation = evaluateCheck(parsed, context);
    const { references, cellNames } = structureOf(
      checkDoc.targetId,
      parsed.root,
      Boolean(verification?.workbook),
    );
    return {
      checkDoc,
      evaluation,
      verification,
      marks: fileCheckMarks(evaluation.claims, verification),
      references,
      referencesLeftOut: mindCheckOf(parsed.doc)?.referenceEntries ?? 0,
      cellNames,
    };
  } finally {
    parsed.doc.destroy();
  }
}

/** How long a burst of changes to a check document waits before it is read again. */
const READ_AGAIN_MS = 150;

type CheckedItem = Extract<CheckItem, { kind: "file" | "canvas" }>;

/** Whether a change was to the item's check: any version of a file's when no hash is given. */
const changedFor = (item: CheckedItem, of: CheckedItemVersion): boolean =>
  item.kind === "canvas"
    ? of.kind === "canvas" && of.canvasId === item.canvasId && of.version === item.version
    : of.kind === "file" &&
      of.documentId === item.documentId &&
      (item.contentHash === undefined || of.contentHash === item.contentHash);

/**
 * A version of a file's or a Canvas's check as it is now, read again whenever it changes; null
 * while it is read, and when the version was never checked. `folderId`: where it reads from.
 */
function useCheckView(item: CheckedItem, folderId: string | null): FileCheckView | null {
  const key = JSON.stringify(item);
  const [loaded, setLoaded] = useState<{ key: string; doc: CheckDoc | null }>({
    key: "",
    doc: null,
  });
  useEffect(() => {
    const shown = JSON.parse(key) as CheckedItem;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      core
        .readCheckDoc(shown)
        .then((found) => {
          if (live) setLoaded({ key, doc: found });
        })
        .catch((error: unknown) => {
          if (live) useAppStore.getState().reportError(error);
        });
    };
    read();
    const off = core.on("checkDoc.changed", (changed) => {
      if (!changedFor(shown, changed.of)) return;
      clearTimeout(timer);
      timer = setTimeout(read, READ_AGAIN_MS);
    });
    return () => {
      live = false;
      clearTimeout(timer);
      off();
    };
  }, [key]);
  const checkDoc = loaded.key === key ? loaded.doc : null;

  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const keptCitationTexts = useAppStore((state) => state.keptCitationTexts);
  const keptInside = useKeptInsideOf();
  return useMemo(
    () =>
      checkDoc === null
        ? null
        : evaluateFileCheck(checkDoc, { documents, keptCitationTexts, folderId, keptInside }),
    [checkDoc, documents, keptCitationTexts, folderId, keptInside],
  );
}

/** A file's check: `contentHash`, the version shown; null, the current one. */
export function useFileCheck(documentId: string, contentHash: string | null): FileCheckView | null {
  const folderId = useAppStore(
    (state) =>
      state.library?.assignments.find((each) => each.documentId === documentId)?.groupId ?? null,
  );
  const currentHash = useAppStore((state) =>
    contentHash === null
      ? (state.documents.find((each) => each.id === documentId)?.contentHash ?? null)
      : null,
  );
  const version = contentHash ?? currentHash;
  return useCheckView(
    { kind: "file", documentId, ...(version !== null && { contentHash: version }) },
    folderId,
  );
}

/** A Canvas version's check. */
export function useCanvasCheck(
  canvasId: string,
  version: number,
  folderId: string | null,
): FileCheckView | null {
  return useCheckView({ kind: "canvas", canvasId, version }, folderId);
}
