/**
 * Persists the latest applied AI change in `MIND_SETTINGS_FIELD` so the changed Blocks stay marked
 * with Undo across typing elsewhere and across reloads (#3655).
 */
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type * as Y from "yjs";
import { type AgentNoteChange, MIND_SETTINGS_FIELD } from "../../core/api";
import {
  type AppliedChangeRecord,
  appliedChangeRecordOf,
  attachAppliedCheckpoint,
  writeAppliedChangeRecord,
} from "../../shared/appliedChangeRecord";
import { proposalRequestOf } from "../../shared/proposals";
import { core } from "./core";
import type { AppliedChange, ChangedBlocks } from "./editor/appliedEditLine";
import { blockAt } from "./editor/writingPlace";
import { useAppStore } from "./store";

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

/** Writes a persisted `AppliedChangeRecord` into the Mind's settings map after an AI edit applies. */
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
    origin?: unknown;
  },
): void {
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
  if (params.changes && params.changes.length === 1) {
    const [only] = params.changes;
    if (only) {
      const removed = clip(only.removed.textBetween(0, only.removed.size, " ", " "));
      const added = clip(only.written.textBetween(0, only.written.size, " ", " "));
      if (removed) removedText = removed;
      if (added) addedText = added;
    }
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
}

/** Persists an outside-agent immediate edit captured on an open tab's Yjs doc (#3655). */
export function persistCapturedAgentChange(doc: Y.Doc, change: AgentNoteChange): void {
  persistAppliedChange(doc, change.mindId, {
    requests: [],
    blockIds: change.firstBlockId ? [change.firstBlockId] : [],
    blocks: {
      paragraphs: change.changed + change.added,
      tables: change.tables,
      ...(change.added > 0 && change.changed === 0 && { added: true as const }),
      ...(change.named && { named: change.named }),
    },
    agent: change.agent,
  });
}

/** Clears the persisted applied-change record from `doc` (on Undo or Dismiss). */
export function clearPersistedAppliedChange(doc: Y.Doc | null | undefined, origin?: unknown): void {
  if (!doc) return;
  const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
  if (!appliedChangeRecordOf(doc)) return;
  doc.transact(() => {
    writeAppliedChangeRecord(settings, null);
  }, origin);
}

/**
 * Undoes a persisted applied change: uses the live editor Undo step when it is still on top,
 * otherwise restores the pre-edit Checkpoint saved just before the change applied.
 */
export async function undoPersistedAppliedChange(
  editor: Editor,
  mindId: string,
  doc: Y.Doc,
  tryLiveUndo: (editor: Editor) => boolean,
): Promise<boolean> {
  const record = appliedChangeRecordOf(doc);
  if (!record) return false;
  if (tryLiveUndo(editor)) {
    clearPersistedAppliedChange(doc);
    return true;
  }
  try {
    let checkpointId = record.checkpointId;
    if (!checkpointId) {
      const list = await core.listCheckpoints(mindId);
      const before = list.checkpoints.find(
        (cp) => cp.reason !== "idle" && cp.createdAt <= record.appliedAt,
      );
      checkpointId = before?.id ?? list.checkpoints[0]?.id ?? null;
    }
    if (!checkpointId) {
      clearPersistedAppliedChange(doc);
      return false;
    }
    await core.restoreCheckpoint(mindId, checkpointId);
    clearPersistedAppliedChange(doc);
    return true;
  } catch (error) {
    useAppStore.getState().reportError(error);
    return false;
  }
}
