/**
 * Persists the latest applied AI change in `MIND_SETTINGS_FIELD` so the changed Blocks stay marked
 * with exact, in-place Undo across typing elsewhere and across reloads (#3655).
 */
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type * as Y from "yjs";
import {
  type AgentNoteChange,
  type ItemVersion,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
} from "../../core/api";
import {
  type AppliedBlockRevertEntry,
  applyExactRevertBlocks,
  canExactRevertBlocks,
} from "../../shared/appliedBlockRevert";
import {
  type AppliedChangeRecord,
  appliedChangeRecordOf,
  attachAppliedCheckpoint,
  writeAppliedChangeRecord,
} from "../../shared/appliedChangeRecord";
import { originMaps, restoreOrigins } from "../../shared/blockOrigins";
import { proposalRequestOf } from "../../shared/proposals";
import type { AppliedChange, ChangedBlocks } from "./editor/appliedEditLine";
import { asOneStep, undoStackOf } from "./editor/editorUndo";
import { blockAt } from "./editor/writingPlace";

class RevertingAppliedChange {}

/** Counts blocks newly inserted into the Note for the applied-edit line ("Added N paragraphs"). */
export function insertedBlocksOf(doc: ProseMirrorNode, ids: readonly string[]): ChangedBlocks {
  let paragraphs = 0;
  let tables = 0;
  let firstText = "";
  for (const id of ids) {
    const found = blockAt(doc, id);
    if (!found) continue;
    if (found.node.type.name === "table") {
      tables++;
      continue;
    }
    found.node.descendants((node) => {
      if (node.type.name === "table") {
        tables++;
        return false;
      }
      if (node.type.name === "paragraph" || node.type.name === "heading") {
        paragraphs++;
        if (firstText === "" && node.textContent.trim() !== "") {
          firstText = node.textContent;
        }
        return false;
      }
      return !node.isTextblock;
    });
    if (found.node.type.name === "paragraph" || found.node.type.name === "heading") {
      paragraphs++;
      if (firstText === "" && found.node.textContent.trim() !== "") {
        firstText = found.node.textContent;
      }
    }
  }
  const named =
    paragraphs === 1 && tables === 0 && firstText.trim() !== ""
      ? { start: firstText.trim().slice(0, 60), added: true as const }
      : undefined;
  return {
    paragraphs: Math.max(paragraphs, tables === 0 ? ids.length : 0),
    tables,
    added: true,
    ...(named && { named }),
  };
}

const MAX_EXCERPT = 120;

const clip = (text: string): string => {
  const flat = text
    .replace(/\uFFFC/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > MAX_EXCERPT ? `${flat.slice(0, MAX_EXCERPT - 1)}…` : flat;
};

/** Writes a persisted `AppliedChangeRecord` into the Mind's settings map and returns its id. */
export function persistAppliedChange(
  doc: Y.Doc,
  _mindId: string,
  params: {
    requests: Iterable<string>;
    blockIds: readonly string[];
    blocks: ChangedBlocks;
    changes?: readonly AppliedChange[];
    agent?: string | null;
    checkpoint?: Promise<{ id: string } | null>;
    revert?: AppliedBlockRevertEntry[];
    origin?: unknown;
  },
): string {
  const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
  let agent: string | null = params.agent ?? null;
  if (agent === null) {
    for (const request of params.requests) {
      const made = proposalRequestOf(doc, request);
      if (made?.source === "outside-agent") {
        agent = made.agent;
        break;
      }
    }
  }
  let removedText: string | undefined;
  let addedText: string | undefined;
  const changes = params.changes;
  const singleProposalReplace =
    changes !== undefined &&
    changes.length > 1 &&
    changes[0]?.proposalId !== undefined &&
    changes.every((each) => each.proposalId === changes[0]?.proposalId && each.replaced);
  if (changes && (changes.length === 1 || singleProposalReplace)) {
    const removed = clip(
      changes.map((each) => each.removed.textBetween(0, each.removed.size, " ", " ")).join(" "),
    );
    const added = clip(
      changes.map((each) => each.written.textBetween(0, each.written.size, " ", " ")).join(" "),
    );
    if (removed) removedText = removed;
    if (added) addedText = added;
  }
  const id = crypto.randomUUID();
  const record: AppliedChangeRecord = {
    id,
    agent,
    appliedAt: new Date().toISOString(),
    blockIds: [...params.blockIds],
    changed: params.blocks.added ? 0 : params.blocks.paragraphs,
    added: params.blocks.added ? params.blocks.paragraphs : 0,
    tables: params.blocks.tables,
    ...(removedText !== undefined && { removedText }),
    ...(addedText !== undefined && { addedText }),
    ...(params.blocks.named && {
      namedStart: params.blocks.named.start,
      namedAdded: params.blocks.named.added,
    }),
    checkpointId: null,
    ...(params.revert && params.revert.length > 0 && { revert: params.revert }),
    requests: [...new Set(params.requests)],
  };
  doc.transact(() => {
    writeAppliedChangeRecord(settings, record);
  }, params.origin);
  if (params.checkpoint) {
    void params.checkpoint
      .then((saved) => {
        if (saved?.id) attachAppliedCheckpoint(doc, id, saved.id, params.origin);
      })
      .catch(() => undefined);
  }
  return id;
}

/** Persists an outside-agent immediate edit captured on an open tab's Yjs doc and returns its id. */
export function persistCapturedAgentChange(
  doc: Y.Doc,
  change: AgentNoteChange,
  revert?: AppliedBlockRevertEntry[],
): string {
  return persistAppliedChange(doc, change.mindId, {
    requests: [],
    blockIds: change.firstBlockId ? [change.firstBlockId] : [],
    blocks: {
      paragraphs: change.changed + change.added,
      tables: change.tables,
      ...(change.added > 0 && change.changed === 0 && { added: true as const }),
      ...(change.named && { named: change.named }),
    },
    agent: change.agent,
    revert,
  });
}

/** Restores a previously saved applied-change record into `doc` (used when live ⇧⌘Z redoes it). */
export function restoreAppliedChangeRecord(
  doc: Y.Doc | null | undefined,
  record: AppliedChangeRecord,
  origin?: unknown,
): void {
  if (!doc || doc.isDestroyed) return;
  const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
  doc.transact(() => {
    writeAppliedChangeRecord(settings, record);
  }, origin);
}

/** Clears the persisted applied-change record from `doc` (only if `expectedId` still matches when given). */
export function clearPersistedAppliedChange(
  doc: Y.Doc | null | undefined,
  origin?: unknown,
  expectedId?: string,
): void {
  if (!doc || doc.isDestroyed) return;
  const current = appliedChangeRecordOf(doc);
  if (!current) return;
  if (expectedId !== undefined && current.id !== expectedId) return;
  const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
  doc.transact(() => {
    writeAppliedChangeRecord(settings, null);
  }, origin);
}

export type AppliedUndoState = "undoable" | "edited-since" | "unavailable";

/** Whether `record` can be undone exactly, was edited since, or has no revert snapshot. */
export function appliedRecordUndoState(
  doc: Y.Doc,
  record: AppliedChangeRecord,
  hasLiveUndo: boolean,
): AppliedUndoState {
  if (hasLiveUndo) return "undoable";
  if (!record.revert || record.revert.length === 0) return "unavailable";
  return canExactRevertBlocks(doc.getXmlFragment(MIND_CONTENT_FIELD), record.revert)
    ? "undoable"
    : "edited-since";
}

/** Whether the version list holds a version of the Note from before `record`'s change. */
export function hasVersionFromBefore(
  versions: readonly Pick<ItemVersion, "id" | "current" | "canPutBack" | "createdAt">[],
  record: Pick<AppliedChangeRecord, "checkpointId" | "appliedAt">,
): boolean {
  return versions.some(
    (version) =>
      !version.current &&
      version.canPutBack &&
      (version.id === record.checkpointId || version.createdAt <= record.appliedAt),
  );
}

/** Whether `record` can be undone exactly (either via its live Undo step or exact block revert). */
export function canUndoAppliedRecord(
  doc: Y.Doc,
  record: AppliedChangeRecord,
  hasLiveUndo: boolean,
): boolean {
  return appliedRecordUndoState(doc, record, hasLiveUndo) === "undoable";
}

export type LiveUndoOutcome = "undone" | "failed" | "unavailable";

/**
 * Undoes ONLY the persisted applied AI change: uses its matching live Undo step when still on top,
 * otherwise puts back the pre-edit Blocks in place as one undoable edit while leaving every other
 * Block untouched. Never restores a whole Checkpoint.
 */
export async function undoPersistedAppliedChange(
  editor: Editor,
  _mindId: string,
  doc: Y.Doc,
  tryLiveUndo: (editor: Editor, recordId: string) => Promise<LiveUndoOutcome>,
): Promise<boolean> {
  const record = appliedChangeRecordOf(doc);
  if (!record) return false;
  const live = await tryLiveUndo(editor, record.id);
  if (live === "undone") {
    clearPersistedAppliedChange(doc, undefined, record.id);
    return true;
  }
  if (live === "failed") return false;
  if (appliedChangeRecordOf(doc)?.id !== record.id) return false;
  if (editor.isDestroyed || !record.revert || record.revert.length === 0) return false;
  const stack = undoStackOf(editor);
  stack?.addTrackedOrigin(RevertingAppliedChange);
  stack?.addToScope(originMaps(doc));
  const revert = record.revert;
  const reverted = asOneStep(editor, () => {
    let ok = false;
    doc.transact(() => {
      ok = applyExactRevertBlocks(doc.getXmlFragment(MIND_CONTENT_FIELD), revert);
      if (!ok) return;
      restoreOrigins(
        doc,
        record.requests ?? [],
        revert.map((entry) => entry.id),
      );
    }, new RevertingAppliedChange());
    return ok;
  });
  if (!reverted) return false;
  clearPersistedAppliedChange(doc, undefined, record.id);
  return true;
}
