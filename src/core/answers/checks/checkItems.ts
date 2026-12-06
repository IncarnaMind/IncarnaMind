/**
 * The one Check (#4170): for a Note, a version of a file or a reply in a Note's conversation, what
 * is checked, by whom, and where its result is kept, and where each item's check stands.
 *
 * - A file's check is kept with the file and its version (./fileChecks), never in a Note; a version
 *   an agent handed over before checks were kept so still reads from its Note.
 * - Who: IncarnaMind's own model when one is set up; else the User's own AI in the background; else
 *   the window asks the connected AI. A Note's and a reply's run with IncarnaMind's model is the
 *   window's to start, with its questions before a paid run.
 */
import { randomUUID } from "node:crypto";
import { replyTargetId } from "../../agents/askedChecks";
import type {
  ChatModelChoice,
  CheckDoc,
  CheckItem,
  CheckItemInput,
  CheckItemStart,
  CheckItemState,
  Document,
  FileCheckMade,
  FileCheckResult,
  OwnAiCheckStart,
  RunningNoteCheck,
} from "../../api";
import { InvalidInputError, isRecord } from "../../errors";
import type { FileChecks } from "./fileChecks";
import type { FileCheckRequest } from "./verify";

/** What the marks of a check's document count. */
export interface CheckMarks {
  checking: number;
  judged: number;
  look: number;
  /** The newest result's time. */
  at: string | null;
}

export interface CheckItemsOptions {
  fileChecks: Pick<FileChecks, "find" | "ofTarget" | "state">;
  document(documentId: string): Document;
  makeCheck(input: { documentId: string; allSheets?: boolean }): Promise<FileCheckMade>;
  /** The file's check, one press, on IncarnaMind's own model. */
  checkTarget(request: FileCheckRequest, stop: AbortSignal): Promise<FileCheckResult>;
  /** Whether no model is set up in IncarnaMind, so the User's own AI checks. */
  noModelSetUp(): Promise<boolean>;
  cancel(requestId: string): void;
  runningBuiltIn(): RunningNoteCheck[];
  ownAi: {
    check(targetId: string, pairingId?: string): Promise<OwnAiCheckStart>;
    checkReply(turnId: string, pairingId?: string): Promise<OwnAiCheckStart>;
    stop(targetId: string): void;
    stopReply(turnId: string): void;
    running(): readonly { mindId: string }[];
  };
  /** The marks of a check's document, a Note's or a file's; null when there is none. */
  marksOf(targetId: string): CheckMarks | null;
  /** The Note a version an agent handed over was checked in, before checks were kept with files. */
  noteOfVersion(documentId: string, contentHash: string): string | null;
  /** A Note's whole document, as one update. */
  noteState(mindId: string): Uint8Array;
  /** Whether a Note holds a file's check, made before checks were kept with files. */
  checksFile(mindId: string): boolean;
}

const parseItem = (value: unknown): CheckItem => {
  const id = (key: string) => {
    const given = isRecord(value) ? value[key] : undefined;
    if (typeof given !== "string" || given === "") {
      throw new InvalidInputError({ key: "error.check.item" });
    }
    return given;
  };
  const kind = isRecord(value) ? value.kind : undefined;
  if (kind === "note") return { kind, mindId: id("mindId") };
  if (kind === "reply") return { kind, turnId: id("turnId") };
  if (kind === "file") {
    const hash = isRecord(value) ? value.contentHash : undefined;
    if (hash !== undefined && (typeof hash !== "string" || hash === "")) {
      throw new InvalidInputError({ key: "error.check.item" });
    }
    return { kind, documentId: id("documentId"), ...(hash !== undefined && { contentHash: hash }) };
  }
  throw new InvalidInputError({ key: "error.check.item" });
};

const optionalText = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value === "") {
    throw new InvalidInputError({ key: "error.check.item" });
  }
  return value;
};

const parseModel = (value: unknown): ChatModelChoice | null => {
  if (value === undefined || value === null) return null;
  if (
    isRecord(value) &&
    typeof value.providerId === "string" &&
    typeof value.modelId === "string"
  ) {
    return { providerId: value.providerId, modelId: value.modelId };
  }
  throw new InvalidInputError({ key: "error.check.item" });
};

export function createCheckItems(options: CheckItemsOptions) {
  const { fileChecks } = options;
  /** The app's runs of files' checks, by target: Stop finds them by the item. */
  const appRuns = new Map<string, string>();
  /**
   * Every app run from its press, by request: a Stop pressed before the run reaches the model
   * (while its check document is made, or its model asked about) still stops it.
   */
  const presses = new Map<string, { key: string; stop: AbortController }>();

  const versionOf = (item: Extract<CheckItem, { kind: "file" }>) =>
    item.contentHash ?? options.document(item.documentId).contentHash;

  /** Where an item's check is kept: null for a file version or reply never checked. */
  const targetOf = (item: CheckItem): string | null => {
    if (item.kind === "note") return item.mindId;
    if (item.kind === "reply") return replyTargetId(item.turnId);
    const hash = versionOf(item);
    return (
      fileChecks.find(item.documentId, hash)?.targetId ??
      options.noteOfVersion(item.documentId, hash)
    );
  };

  const withOwnAi = (targetId: string, start: OwnAiCheckStart): CheckItemStart =>
    start.kind === "link" ? { kind: "ask", targetId } : { kind: "own-ai", targetId, start };

  async function checkFile(
    item: Extract<CheckItem, { kind: "file" }>,
    input: { requestId: string; allDocuments: boolean; model: ChatModelChoice | null },
    pairingId: string | undefined,
    stop: AbortSignal,
  ): Promise<CheckItemStart> {
    const document = options.document(item.documentId);
    const hash = versionOf(item);
    let targetId =
      fileChecks.find(document.id, hash)?.targetId ?? options.noteOfVersion(document.id, hash);
    if (targetId === null) {
      // Only the version the Library holds now has its text to make a check of.
      if (hash !== document.contentHash) {
        return { kind: "refused", made: { ok: false, reason: "unreadable" } };
      }
      const made = await options.makeCheck({
        documentId: document.id,
        ...(document.kind === "xlsx" && { allSheets: true }),
      });
      if (!made.ok) return { kind: "refused", made };
      targetId = made.targetId;
    }
    return checkWhole(targetId, input, pairingId, stop);
  }

  /** A file's check, in its own document or a Note made for it before: one press, every claim. */
  async function checkWhole(
    targetId: string,
    input: { requestId: string; allDocuments: boolean; model: ChatModelChoice | null },
    pairingId: string | undefined,
    stop: AbortSignal,
  ): Promise<CheckItemStart> {
    if (pairingId === undefined && !(await options.noModelSetUp())) {
      if (stop.aborted) return { kind: "app", targetId, result: { kind: "cancelled" } };
      if (appRuns.has(targetId)) {
        return { kind: "app", targetId, result: { kind: "busy", mindId: targetId } };
      }
      appRuns.set(targetId, input.requestId);
      try {
        const result = await options.checkTarget({ ...input, mindId: targetId }, stop);
        return { kind: "app", targetId, result };
      } finally {
        if (appRuns.get(targetId) === input.requestId) appRuns.delete(targetId);
      }
    }
    return withOwnAi(targetId, await options.ownAi.check(targetId, pairingId));
  }

  const keyOf = (item: CheckItem): string =>
    item.kind === "file"
      ? `file:${item.documentId}:${versionOf(item)}`
      : item.kind === "note"
        ? `note:${item.mindId}`
        : `reply:${item.turnId}`;

  async function pressed(
    item: CheckItem,
    requestId: string,
    run: (stop: AbortSignal) => Promise<CheckItemStart>,
  ): Promise<CheckItemStart> {
    const stop = new AbortController();
    presses.set(requestId, { key: keyOf(item), stop });
    try {
      return await run(stop.signal);
    } finally {
      presses.delete(requestId);
    }
  }

  const stateOf = (item: CheckItem, running: ReadonlySet<string>): CheckItemState => {
    const targetId = targetOf(item);
    const marks = targetId === null ? null : options.marksOf(targetId);
    const base = { item, targetId, done: 0, total: 0, look: 0, checkedAt: null };
    if (targetId === null || marks === null) return { ...base, kind: "not-checked" };
    const look = marks.look;
    if (running.has(targetId) || marks.checking > 0) {
      return {
        ...base,
        kind: "checking",
        done: marks.judged,
        total: marks.judged + marks.checking,
        look,
      };
    }
    if (marks.judged === 0) return { ...base, kind: "not-checked" };
    return {
      ...base,
      kind: "checked",
      total: marks.judged,
      done: marks.judged,
      look,
      checkedAt: marks.at,
    };
  };

  return {
    /** The one Check of an item: who checks it, and where its result is kept. */
    async checkItem(given: unknown): Promise<CheckItemStart> {
      const input = isRecord(given) ? (given as Partial<CheckItemInput>) : {};
      const item = parseItem(input.item);
      const pairingId = optionalText(input.pairingId);
      const requestId = optionalText(input.requestId) ?? randomUUID();
      const allDocuments = input.allDocuments === true;
      const model = parseModel(input.model);
      if (item.kind === "file") {
        return pressed(item, requestId, (stop) =>
          checkFile(item, { requestId, allDocuments, model }, pairingId, stop),
        );
      }
      if (item.kind === "reply") {
        const targetId = replyTargetId(item.turnId);
        return withOwnAi(targetId, await options.ownAi.checkReply(item.turnId, pairingId));
      }
      if (options.checksFile(item.mindId)) {
        return pressed(item, requestId, (stop) =>
          checkWhole(item.mindId, { requestId, allDocuments, model }, pairingId, stop),
        );
      }
      if (pairingId === undefined && !(await options.noModelSetUp())) {
        return { kind: "app", targetId: item.mindId, result: null };
      }
      return withOwnAi(item.mindId, await options.ownAi.check(item.mindId, pairingId));
    },

    /** Stops the item's check, whoever runs it: what is done stays. */
    stopItemCheck(given: unknown): void {
      const item = parseItem(given);
      if (item.kind === "reply") {
        options.ownAi.stopReply(item.turnId);
        return;
      }
      const key = keyOf(item);
      for (const press of presses.values()) if (press.key === key) press.stop.abort();
      const targetId = targetOf(item);
      if (targetId === null) return;
      const app = appRuns.get(targetId);
      if (app !== undefined) options.cancel(app);
      for (const run of options.runningBuiltIn()) {
        if (run.mindId === targetId) options.cancel(run.requestId);
      }
      options.ownAi.stop(targetId);
    },

    /** Stops the app's run a press started, by its request. */
    cancel(requestId: string): void {
      presses.get(requestId)?.stop.abort();
    },

    /** Stops every run a press started: the core is closing. */
    close(): void {
      for (const press of presses.values()) press.stop.abort();
    },

    /** Where each item's check stands, the one count every list shows. */
    checkStates(given: unknown): CheckItemState[] {
      if (!Array.isArray(given)) throw new InvalidInputError({ key: "error.check.item" });
      const running = new Set([
        ...appRuns.keys(),
        ...options.runningBuiltIn().map((run) => run.mindId),
        ...options.ownAi.running().map((run) => run.mindId),
      ]);
      return given.map((each) => stateOf(parseItem(each), running));
    },

    /** A file version's check document; null when the version was never checked. */
    readCheckDoc(given: unknown): CheckDoc | null {
      const item = parseItem(given);
      if (item.kind !== "file") throw new InvalidInputError({ key: "error.check.item" });
      const contentHash = versionOf(item);
      const check = fileChecks.find(item.documentId, contentHash);
      if (check) {
        return {
          targetId: check.targetId,
          documentId: item.documentId,
          contentHash,
          state: fileChecks.state(check.targetId),
        };
      }
      const note = options.noteOfVersion(item.documentId, contentHash);
      return note === null
        ? null
        : {
            targetId: note,
            documentId: item.documentId,
            contentHash,
            state: options.noteState(note),
          };
    },
  };
}
