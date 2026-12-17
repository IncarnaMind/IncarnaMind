import type {
  AgentActivity,
  AgentHandedFileInfo,
  AgentSavedFile,
  AgentToolName,
  NoteReadBatch,
} from "../api";
import type { CheckReportUsage } from "../ownAiUsage";
import type { NotePartRead } from "./noteStep";
import type { RunCallDeclaredScope, RunCallRead } from "./readCoverage";

/**
 * Where a `read_passages` call goes on from, and where it starts again if delivery is cut (#3948):
 * a part read starts again from its part (#4132).
 */
export interface ReadCursor {
  next?: string;
  restart?: string;
  replay?: NotePartRead;
}

/**
 * A part read's cursor: its first Document's next cursor, and its part to read again whole with
 * every argument the call narrowed it by.
 */
export function partReadCursor(
  result: { plan: string; part: number; documents: readonly { next?: string }[] },
  asked: Omit<NotePartRead, "plan" | "part">,
): ReadCursor {
  const next = result.documents.find((each) => each.next !== undefined)?.next;
  const { folderId, documentIds, documentId, cited } = asked;
  return {
    ...(next !== undefined && { next }),
    replay: {
      plan: result.plan,
      part: result.part,
      ...(folderId !== undefined && { folderId }),
      ...(documentIds !== undefined && { documentIds: [...documentIds] }),
      ...(documentId !== undefined && { documentId }),
      ...(cited !== undefined && { cited }),
    },
  };
}

/** A call of a run, as its activity row records it, and any file it saved or handed over. */
export type RunCall = Pick<
  AgentActivity,
  "summary" | "outcome" | "problem" | "writeProblem" | "count" | "effects" | "documentIds"
> & {
  tool: AgentToolName;
  durationMs?: number;
  saved?: AgentSavedFile;
  checkReport?: CheckReportUsage;
  handed?: AgentHandedFileInfo;
  readBatch?: NoteReadBatch;
  /** Continuation and restart cursors for a `read_passages` call, used if delivery is cut (#3948). */
  readCursor?: ReadCursor;
  nothingLeft?: true;
  /** Exact Document coverage delivered by read Tools during this call (#3977). */
  reads?: readonly RunCallRead[];
  /** Confirmed Folder or Document list declared by the AI through this call (#3977). */
  declared?: RunCallDeclaredScope;
  /** True when a multi-purpose Tool (`run_analysis`, `list_minds`) actually touched Documents (#3977). */
  touchedDocuments?: boolean;
  /** Proposal request id, counts, and touched Block ids of a `propose_changes` call, for Note cards and Open. */
  changeRequest?: string;
  /** Earlier owned requests whose Proposals are still pending and now wait with this call. */
  heldRequests?: { request: string; count: number }[];
  changeCounts?: {
    changed: number;
    added: number;
    removed: number;
    tables: number;
    tablesRemoved: number;
  };
  changeFilled?: true;
  blockIds?: string[];
  /** Published or updated Canvas id and version (`publish_canvas`, `update_canvas`). */
  canvasId?: string;
  canvasVersion?: number;
  /** Saved or handed agent file id and version (`save_as_word`, `hand_over_file`). */
  fileId?: string;
  fileVersion?: number;
};
