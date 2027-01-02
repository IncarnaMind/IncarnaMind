/** What the one Check is made with (#4170): its adapters, for `createCheckItems`. */
import type {
  Document,
  FileCheckResult,
  FixedSince,
  OwnAiCheckStart,
  RunningNoteCheck,
} from "../../api";
import type { CheckedFileNow } from "./checkedFileNow";
import type { FileChecks } from "./fileChecks";
import type { ConversationChecks, OwnAiNoteCheckStart, RunProgress } from "./itemTypes";
import type { FileCheckRequest, MakeFileCheckInput, MakeFileCheckResult } from "./verify";

/** What the marks of a check's document count. */
export interface CheckMarks {
  checking: number;
  judged: number;
  look: number;
  /** In an uncovered workbook or CSV, cells counted apart as not found in Documents. */
  notFound?: number;
  /** The newest result's time. */
  at: string | null;
  /** No check read it all, and sentences still wait (#4995). */
  partly: boolean;
  /** Out of date since, and not in `look`. */
  outdated: number;
}

export interface CheckItemsOptions {
  fileChecks: Pick<
    FileChecks,
    "find" | "ofDocuments" | "ofTarget" | "state" | "create" | "content" | "used"
  >;
  document(documentId: string): Document;
  /**
   * Reads the file again, where the agent that handed it over keeps it too: a change is its next
   * version (#5002). Resolves with why that couldn't be done; rejects once the core closes.
   */
  readAgain: CheckedFileNow["readAgain"];
  makeCheck(input: MakeFileCheckInput): Promise<MakeFileCheckResult>;
  /** Resolves once a new version of a checked file holds the results that still speak for it. */
  keepResults(documentId: string, contentHash: string): Promise<void> | undefined;
  /** Resolves once a check made before says what it leaves unread, as one made now does (#5099). */
  refreshUnread(targetId: string, contentHash: string): Promise<void>;
  /** A Canvas's title and newest version; null once it is removed. */
  canvas(canvasId: string): { title: string; version: number } | null;
  /**
   * The file's check, one press, on IncarnaMind's own model. With `keep`, a line whose result
   * still stands isn't asked about again.
   */
  checkTarget(
    request: FileCheckRequest,
    stop: AbortSignal,
    keep: boolean,
  ): Promise<FileCheckResult>;
  /** Says which results a press on a target asks for again though they stand. */
  askAgainForAdded(targetId: string, added: boolean): void;
  /** Whether no model is set up in IncarnaMind, so the User's own AI checks. */
  noModelSetUp(): Promise<boolean>;
  /** Takes the User's own view back from the sentences of these figures of a Note. */
  takeViewsBack(mindId: string, figureIds: readonly string[]): void;
  cancel(requestId: string): void;
  runningBuiltIn(): RunningNoteCheck[];
  ownAi: {
    check: OwnAiNoteCheckStart;
    checkReply(turnId: string, pairingId?: string): Promise<OwnAiCheckStart>;
    stop(targetId: string): void;
    stopReply(turnId: string): void;
    runningChecks(): readonly { mindId: string; progress?: RunProgress }[];
    /** The check of the whole target that goes on or is starting; none for one being stopped. */
    checkInProgress(targetId: string): { result: Promise<unknown> } | undefined;
  };
  /** Where no program of the User's runs a background Check: the Note's conversation (#4343). */
  inConversation(): ConversationChecks | undefined;
  /** The User's programs that can check what this target holds now. */
  checkers: ConversationChecks["checkers"];
  /** The marks of a check's document, a Note's or a file's; null when there is none. */
  marksOf(targetId: string): CheckMarks | null;
  /** What became of the last checked version's lines that needed a look (`createFixedSince`). */
  fixedSince(documentId: string, contentHash: string): FixedSince | null;
  /** The Note a version an agent handed over was checked in, before checks were kept with files. */
  noteOfVersion(documentId: string, contentHash: string): string | null;
  /** Any legacy check Notes of these Documents, usable after the Documents are deleted. */
  noteTargetsOfDocuments?(documentIds: readonly string[]): readonly string[];
  /** A Note's whole document, as one update. */
  noteState(mindId: string): Uint8Array;
  /** Whether a Note holds a file's check, made before checks were kept with files. */
  checksFile(mindId: string): boolean;
}
