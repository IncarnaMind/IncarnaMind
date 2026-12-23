import type { NoteReadBatch } from "../../shared/noteRead";
import type {
  AgentHandedFileInfo,
  AgentSavedFile,
  AgentToolName,
  NoteAction,
  NoteAnswered,
  NoteWriteProblem,
  OwnAiCheckProblem,
} from "../api";

export type NoteCheckStepProblem = OwnAiCheckProblem | "user" | "app-closed";

/** Live and persisted status of a whole-Note `check_this_note` step (#4138). */
export interface NoteCheckStep {
  state: "checking" | "checked" | "stopped" | "failed" | "unavailable";
  /** The program that ran the Check, set only when different from the conversation's program. */
  checkedBy?: string;
  /** This request found the Check already running and waits on it. */
  joined?: true;
  /** Some sentences have a result from this Check while others are left without one. */
  partly?: true;
  /** Why the Check stopped or failed. */
  problem?: NoteCheckStepProblem;
  /** Program name for problem messages taking `{agent}` when stopped or failed. */
  agent?: string;
  versions?: { found: string; lowest: string };
}

export type NoteActionLibrary =
  | { kind: "documents"; query?: string }
  | { kind: "document"; name: string; query?: string }
  | { kind: "folder"; name: string }
  | { kind: "library" };

/**
 * A part of a plan, which `read_passages` reads again whole by its plan and part number, with the
 * call's own Documents and `cited` so a narrowed read stays narrowed.
 */
export interface NotePartRead {
  plan: string;
  part: number;
  folderId?: string;
  documentIds?: string[];
  documentId?: string;
  cited?: boolean;
}

/** One step of a request at a Note's foot, kept in order for its conversation (#3677). */
export type NoteStep =
  | { kind: "said"; text: string }
  /** Read the conversation's mirrored Library index file (`INDEX.txt`), shown with its own plain line (#4392). */
  | { kind: "libraryIndex"; going?: true; stopped?: true; done?: boolean; durationMs?: number }
  | {
      kind: "reasoning";
      id: string;
      text: string;
      startedAt?: number;
      completedAt?: number;
      going?: true;
    }
  /**
   * A step the AI took with a tool of its own (#3653): `by`, how its question was answered, absent
   * when it asked none; `going` while it runs.
   */
  | {
      kind: "own";
      action: NoteAction;
      by?: NoteAnswered;
      going?: boolean;
      stopped?: true;
      failed?: true;
      output?: string;
      durationMs?: number;
    }
  | {
      kind: "call";
      tool: AgentToolName;
      id?: string;
      going?: true;
      stopped?: true;
      summary: string;
      /** Bounded names and total count for persisted multi-Document or Folder read steps (#3977, #4818). */
      readBatch?: NoteReadBatch;
      /** The Document it read, for a single-Document read. */
      documentId?: string;
      /** Unique Document ids read (#3977). */
      documentIds?: readonly string[];
      /** Persisted percentage read on an older `read_passages` step (#4818). */
      part?: number;
      /** Persisted continuation cursor on an older `read_passages` step (#3948, #4818). */
      next?: string;
      /** The Note it wrote or changed, other than the one in front. */
      mindId?: string;
      /** How many changes it left waiting there. */
      waiting?: number;
      /** Proposal request id(s) written by this call, so Open can scroll to its change. */
      requests?: string[];
      /** Surviving Block ids touched by this call, first change first. */
      blockIds?: string[];
      /** False when the call was refused or failed. */
      done?: boolean;
      durationMs?: number;
      /** Live-only: Python is starting before `run_analysis` executes (#4213). */
      startingPython?: true;
      /** True when `run_analysis` reached its start wait bound while Python kept starting (#4213). */
      stillStarting?: true;
      /** True when `run_analysis` reached its wait bound while Python was busy with other analyses (#4213). */
      pythonBusy?: true;
      writeProblem?: NoteWriteProblem;
      /** The file it saved in the Output location, which the User can open or show (#3751). */
      file?: AgentSavedFile;
      /** The file it handed over to the Library, which the User can open (#3653). */
      handed?: AgentHandedFileInfo;
      /** Published or updated Canvas id and version (`publish_canvas`, `update_canvas`). */
      canvasId?: string;
      canvasVersion?: number;
      /** Saved or handed agent file id and version (`save_as_word`, `hand_over_file`). */
      fileId?: string;
      fileVersion?: number;
      /** Live and persisted state of a whole-Note `check_this_note` step (#4138). */
      check?: NoteCheckStep;
    };
