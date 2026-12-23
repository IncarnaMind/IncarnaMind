/**
 * The one Check (#4170): for a Note, a version of a file or a Canvas, or a reply in a Note's
 * conversation, what is checked, by whom, and where its result is kept, and where each item's
 * check stands.
 *
 * - A file's or a Canvas's check is kept with it and its version (./fileChecks), never in a Note; a
 *   version an agent handed over before checks were kept so still reads from its Note.
 * - Who: IncarnaMind's own model when one is set up; else the User's own AI in the background; else
 *   the window asks the connected AI. A Note's and a reply's run with IncarnaMind's model is the
 *   window's to start, with its questions before a paid run.
 */
import { replyTargetId } from "../../agents/askedChecks";
import type {
  CheckDoc,
  CheckItem,
  CheckItemStart,
  CheckItemState,
  FixedSince,
  OwnAiCheckStart,
} from "../../api";
import { InvalidInputError, NotFoundError } from "../../errors";
import { makeCanvasCheck, parseCanvasPage } from "./canvasCheck";
import { type PressedCheck, parseItem, parsePress } from "./checkItemInput";
import type { CheckItemsOptions } from "./checkItemsOptions";
import type { RunningChecks, RunProgress } from "./itemTypes";
import { publicFileCheckMade } from "./verifyUnits";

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
  const canvasCheckOf = (item: Extract<CheckItem, { kind: "canvas" }>) =>
    fileChecks.find(item.canvasId, String(item.version), "canvas");

  const targetOfVersion = (documentId: string, hash: string): string | null =>
    fileChecks.find(documentId, hash)?.targetId ?? options.noteOfVersion(documentId, hash);

  /** Where an item's check is kept: null for a file version or reply never checked. */
  const targetOf = (item: CheckItem): string | null => {
    if (item.kind === "note") return item.mindId;
    if (item.kind === "reply") return replyTargetId(item.turnId);
    if (item.kind === "canvas") return canvasCheckOf(item)?.targetId ?? null;
    return targetOfVersion(item.documentId, versionOf(item));
  };

  /**
   * A version seen without a check, or read again since its own, starts on what it keeps:
   * "checkDoc.changed" says when.
   */
  const keepResults = (item: Extract<CheckItem, { kind: "file" }>): void =>
    void options.keepResults(item.documentId, versionOf(item));

  const withOwnAi = (targetId: string, start: OwnAiCheckStart): CheckItemStart =>
    start.kind === "link" ? { kind: "ask", targetId } : { kind: "own-ai", targetId, start };

  async function checkFile(
    shown: Extract<CheckItem, { kind: "file" }>,
    input: PressedCheck,
    pairingId: string | undefined,
    stop: AbortSignal,
  ): Promise<CheckItemStart> {
    let item = shown;
    const shownHash = versionOf(shown);
    if (shownHash === options.document(shown.documentId).contentHash) {
      const shownTarget = targetOfVersion(shown.documentId, shownHash);
      const refused = await options.readAgain(shown.documentId, stop);
      // The core may be closing: nothing more is read.
      if (stop.aborted && shownTarget !== null) {
        return { kind: "app", targetId: shownTarget, result: { kind: "cancelled" } };
      }
      if (refused) return { kind: "refused", made: refused };
      item = { kind: "file", documentId: shown.documentId };
      const press = presses.get(input.requestId);
      if (press) press.key = keyOf(item);
    }
    const document = options.document(item.documentId);
    const hash = versionOf(item);
    const keeping = options.keepResults(document.id, hash);
    if (keeping) await keeping;
    let targetId = targetOfVersion(document.id, hash);
    if (targetId === null) {
      // Only the version the Library holds now has its text to make a check of.
      if (hash !== document.contentHash) {
        return { kind: "refused", made: { ok: false, reason: "unreadable" } };
      }
      const made = await options.makeCheck({
        documentId: document.id,
        contentHash: hash,
        ...(document.kind === "xlsx" && { allSheets: true }),
      });
      if (!made.ok) return { kind: "refused", made: publicFileCheckMade(made) };
      targetId = made.targetId;
    }
    fileChecks.used(targetId);
    const start = await checkWhole(targetId, input, pairingId, stop);
    return hash === shownHash ? start : { ...start, contentHash: hash };
  }

  /** A Canvas version's check, made from the text its page shows the first time it is checked. */
  async function checkCanvas(
    item: Extract<CheckItem, { kind: "canvas" }>,
    page: unknown,
    input: PressedCheck,
    pairingId: string | undefined,
    stop: AbortSignal,
  ): Promise<CheckItemStart> {
    const canvas = options.canvas(item.canvasId);
    if (!canvas) throw new NotFoundError({ key: "error.canvas.notFound" });
    if (item.version > canvas.version) {
      throw new NotFoundError({ key: "error.canvas.versionNotFound" });
    }
    let targetId = canvasCheckOf(item)?.targetId ?? null;
    if (targetId === null) {
      const read = page === undefined ? null : parseCanvasPage(page);
      if (!read) throw new InvalidInputError({ key: "error.check.item" });
      const made = makeCanvasCheck(
        {
          content: fileChecks.content,
          createCheck: (id, version) => fileChecks.create(id, String(version), "canvas").targetId,
        },
        { id: item.canvasId, title: canvas.title, version: item.version },
        read,
      );
      if (!made.ok) return { kind: "refused", made };
      targetId = made.targetId;
    }
    return checkWhole(targetId, input, pairingId, stop);
  }

  const runningInApp = (): string[] => [
    ...appRuns.keys(),
    ...options.runningBuiltIn().map((run) => run.mindId),
    ...(options.inConversation()?.runningWhole() ?? []).map((run) => run.mindId),
  ];

  /** Whether a run of the target goes on, not one being stopped, or an earlier press is still starting one. */
  const goesOn = (targetId: string, requestId: string): boolean => {
    if (options.ownAi.checkInProgress(targetId) || runningInApp().includes(targetId)) return true;
    const pressed = [...presses.values()];
    const own = presses.get(requestId);
    return pressed
      .slice(0, own ? pressed.indexOf(own) : 0)
      .some((earlier) => earlier.key === own?.key && !earlier.stop.signal.aborted);
  };

  /** A file's check, in its own document or a Note made for it before: one press, every claim. */
  async function checkWhole(
    targetId: string,
    input: PressedCheck,
    pairingId: string | undefined,
    stop: AbortSignal,
  ): Promise<CheckItemStart> {
    // A press beside a run that goes on starts nothing, so it leaves what that run was asked for.
    if (!goesOn(targetId, input.requestId)) options.askAgainForAdded(targetId, input.added);
    if (pairingId === undefined && !(await options.noModelSetUp())) {
      if (stop.aborted) return { kind: "app", targetId, result: { kind: "cancelled" } };
      if (appRuns.has(targetId)) {
        return { kind: "app", targetId, result: { kind: "busy", mindId: targetId } };
      }
      appRuns.set(targetId, input.requestId);
      try {
        const result = await options.checkTarget(
          { ...input, mindId: targetId },
          stop,
          !input.again,
        );
        return { kind: "app", targetId, result };
      } finally {
        if (appRuns.get(targetId) === input.requestId) appRuns.delete(targetId);
      }
    }
    if (stop.aborted) return { kind: "own-ai", targetId, start: { kind: "stopped" } };
    const start = withOwnAi(targetId, await options.ownAi.check(targetId, pairingId, input.again));
    const only = start.kind === "ask" ? options.inConversation() : undefined;
    const conversationOnly = await only?.conversationOnly(targetId, pairingId);
    return start.kind === "ask" && conversationOnly ? { ...start, conversationOnly } : start;
  }

  const keyOf = (item: CheckItem): string => {
    if (item.kind === "file") return `file:${item.documentId}:${versionOf(item)}`;
    if (item.kind === "canvas") return `canvas:${item.canvasId}:${item.version}`;
    return item.kind === "note" ? `note:${item.mindId}` : `reply:${item.turnId}`;
  };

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

  const stateOf = (item: CheckItem, running: RunningChecks): CheckItemState => {
    const targetId = targetOf(item);
    if (targetId === null && item.kind === "file") keepResults(item);
    const marks = targetId === null ? null : options.marksOf(targetId);
    if (targetId !== null && item.kind === "file" && !running.has(targetId)) keepResults(item);
    const base = { item, targetId, done: 0, total: 0, look: 0, checkedAt: null };
    if (targetId === null || marks === null) return { ...base, kind: "not-checked" };
    const look = marks.look;
    if (running.has(targetId) || marks.checking > 0) {
      // Lines no program has been handed yet hold no mark: the run knows them, the marks don't.
      const { done, total } = running.get(targetId) ?? {
        done: marks.judged,
        total: marks.judged + marks.checking,
      };
      return { ...base, kind: "checking", done, total, look };
    }
    if (marks.judged === 0) return { ...base, kind: "not-checked" };
    return {
      ...base,
      kind: "checked",
      total: marks.judged,
      done: marks.judged,
      look,
      checkedAt: marks.at,
      ...(marks.partly && { partly: true as const }),
      ...(marks.outdated > 0 && { outdated: marks.outdated }),
    };
  };

  return {
    /** The check of a file's version, to make something of; null when it was never checked. */
    useCheckOf(given: unknown): string | null {
      const targetId = targetOf(parseItem(given));
      if (targetId !== null) fileChecks.used(targetId);
      return targetId;
    },

    /** The one Check of an item: who checks it, and where its result is kept. */
    async checkItem(given: unknown): Promise<CheckItemStart> {
      const { item, page, pairingId, press } = parsePress(given);
      const { requestId, allDocuments, again } = press;
      if (item.kind === "file") {
        return pressed(item, requestId, (stop) => checkFile(item, press, pairingId, stop));
      }
      if (item.kind === "canvas") {
        return pressed(item, requestId, (stop) => checkCanvas(item, page, press, pairingId, stop));
      }
      if (item.kind === "reply") {
        const targetId = replyTargetId(item.turnId);
        return withOwnAi(targetId, await options.ownAi.checkReply(item.turnId, pairingId));
      }
      if (options.checksFile(item.mindId)) {
        return pressed(item, requestId, (stop) => checkWhole(item.mindId, press, pairingId, stop));
      }
      return pressed(item, requestId, async (stop) => {
        if (pairingId === undefined && !(await options.noModelSetUp())) {
          if (stop.aborted) {
            return { kind: "app", targetId: item.mindId, result: { kind: "cancelled" } };
          }
          return { kind: "app", targetId: item.mindId, result: null };
        }
        if (stop.aborted)
          return { kind: "own-ai", targetId: item.mindId, start: { kind: "stopped" } };
        const start = await options.ownAi.check(item.mindId, pairingId, again, allDocuments);
        const asked = stop.aborted
          ? null
          : await options
              .inConversation()
              ?.checkWhole(item.mindId, pairingId, again, start, allDocuments);
        return withOwnAi(item.mindId, asked ?? start);
      });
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
      options.inConversation()?.stopWhole(targetId);
    },

    /** Stops the app's run a press started, by its request. */
    cancel(requestId: string): void {
      presses.get(requestId)?.stop.abort();
    },

    /** Stops every run a press started: the core is closing. */
    close(): void {
      for (const press of presses.values()) press.stop.abort();
    },

    /** The User's programs that can check the item now; none for one with no check made yet. */
    async itemCheckers(given: unknown) {
      const targetId = targetOf(parseItem(given));
      return targetId === null ? [] : options.checkers(targetId);
    },

    /** Where each item's check stands, the one count every list shows. */
    checkStates(given: unknown): CheckItemState[] {
      if (!Array.isArray(given)) throw new InvalidInputError({ key: "error.check.item" });
      const running = new Map<string, RunProgress | undefined>([
        ...runningInApp().map((targetId) => [targetId, undefined] as const),
        ...[
          ...options.ownAi.runningChecks(),
          ...(options.inConversation()?.runningWhole() ?? []),
        ].map(({ mindId, progress }) => [mindId, progress] as const),
      ]);
      return given.map((each) => stateOf(parseItem(each), running));
    },

    /** A file's or a Canvas's version's check document; null when it was never checked. */
    readCheckDoc(given: unknown): CheckDoc | null {
      const item = parseItem(given);
      if (item.kind === "canvas") {
        const check = canvasCheckOf(item);
        if (!check) return null;
        const of = { kind: "canvas", canvasId: item.canvasId, version: item.version } as const;
        return { targetId: check.targetId, of, state: fileChecks.state(check.targetId) };
      }
      if (item.kind !== "file") throw new InvalidInputError({ key: "error.check.item" });
      const contentHash = versionOf(item);
      const of = { kind: "file", documentId: item.documentId, contentHash } as const;
      const check = fileChecks.find(item.documentId, contentHash);
      if (check) {
        keepResults(item);
        return { targetId: check.targetId, of, state: fileChecks.state(check.targetId) };
      }
      const note = options.noteOfVersion(item.documentId, contentHash);
      if (note === null) keepResults(item);
      return note === null ? null : { targetId: note, of, state: options.noteState(note) };
    },

    /** What this checked version of a file fixed of the one checked before it (#5002). */
    fixedSince(given: unknown): FixedSince | null {
      const item = parseItem(given);
      if (item.kind !== "file") throw new InvalidInputError({ key: "error.check.item" });
      return options.fixedSince(item.documentId, versionOf(item));
    },
  };
}
