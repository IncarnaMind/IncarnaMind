import type {
  AgentClientId,
  NoteRequestPurpose,
  NoteTurnLimit,
  NoteTurnProblem,
  NoteTurnRequestPayload,
} from "../api";

/** Whole request snapshot restored onto a discarded Not sent turn on Undo (#3815, #822). */
export interface NoteTurnRestoreInput {
  request: string;
  quote?: string;
  purpose?: NoteRequestPurpose;
  payload?: NoteTurnRequestPayload;
  mindTitle?: string;
  problem?: NoteTurnProblem | null;
  agent?: string;
  client?: AgentClientId;
  limit?: NoteTurnLimit;
  versions?: { found: string; lowest: string };
}
