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
import { createCheckPresses } from "./checkPresses";
import { createChecksGoingOn } from "./checksGoingOn";
import type { RunningChecks, RunProgress } from "./itemTypes";
import { publicFileCheckMade } from "./verifyUnits";

export function createCheckItems(options: CheckItemsOptions) {
  const { fileChecks } = options;
  const goingOn = createChecksGoingOn(options);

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
      await presses.inTurn(input.requestId, stop);
      // The core may be closing: nothing more is read.
      if (stop.aborted) {
        return shownTarget !== null
          ? { kind: "app", targetId: shownTarget, result: { kind: "cancelled" } }
          : goingOn.cancelledStart(null, pairingId);
      }
      if (refused) return { kind: "refused", made: refused };
      item = { kind: "file", documentId: shown.documentId };
      presses.movedTo(input.requestId, item);
    }
    const document = options.document(item.documentId);
    const hash = versionOf(item);
    const withHash = (start: CheckItemStart): CheckItemStart =>
      hash === shownHash ? start : { ...start, contentHash: hash };
    const keeping = options.keepResults(document.id, hash);
    if (keeping) await keeping;
    let targetId = targetOfVersion(document.id, hash);
    if (stop.aborted) return withHash(await goingOn.cancelledStart(targetId, pairingId));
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
      if (stop.aborted) {
        return withHash(await goingOn.cancelledStart(made.ok ? made.targetId : null, pairingId));
      }
      if (!made.ok) return { kind: "refused", made: publicFileCheckMade(made) };
      targetId = made.targetId;
    } else await options.refreshUnread(targetId, hash);
    if (stop.aborted) return withHash(await goingOn.cancelledStart(targetId, pairingId));
    fileChecks.used(targetId);
    return withHash(await checkWhole(targetId, input, pairingId, stop));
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

  /** A file's check, in its own document or a Note made for it before: one press, every claim. */
  async function checkWhole(
    targetId: string,
    input: PressedCheck,
    pairingId: string | undefined,
    stop: AbortSignal,
  ): Promise<CheckItemStart> {
    await presses.inTurn(input.requestId, stop);
    const inApp = pairingId === undefined && !(await options.noModelSetUp());
    // The User's own AI checks a file against what its Folder reaches, whatever was asked.
    const asked = { ...input, allDocuments: inApp && input.allDocuments };
    const going = await goingOn.does(targetId, asked, stop, () =>
      presses.inTurn(input.requestId, stop, "over"),
    );
    // A check that goes on keeps what it was asked for.
    if (!going && !stop.aborted) options.askAgainForAdded(targetId, input.added);
    if (inApp) {
      if (stop.aborted) return { kind: "app", targetId, result: { kind: "cancelled" } };
      if (goingOn.appRunOf(targetId) !== undefined) {
        return { kind: "app", targetId, result: { kind: "busy", mindId: targetId } };
      }
      const run = goingOn.onApp(targetId, input, stop, () =>
        options.checkTarget({ ...input, mindId: targetId }, stop, !input.again),
      );
      presses.begun(input.requestId);
      return { kind: "app", targetId, result: await run };
    }
    if (stop.aborted) return { kind: "own-ai", targetId, start: { kind: "stopped" } };
    const starting = goingOn.onOwnAi(targetId, pairingId, asked);
    presses.begun(input.requestId);
    const start = withOwnAi(targetId, await starting);
    const only = start.kind === "ask" ? options.inConversation() : undefined;
    const conversationOnly = await only?.conversationOnly(targetId, pairingId);
    return start.kind === "ask" && conversationOnly ? { ...start, conversationOnly } : start;
  }

  const keyOf = (item: CheckItem): string => {
    if (item.kind === "file") return `file:${item.documentId}:${versionOf(item)}`;
    if (item.kind === "canvas") return `canvas:${item.canvasId}:${item.version}`;
    return item.kind === "note" ? `note:${item.mindId}` : `reply:${item.turnId}`;
  };

  const presses = createCheckPresses({
    keyOf,
    lineOf: (item) =>
      item.kind === "file" && versionOf(item) === options.document(item.documentId).contentHash
        ? `file:${item.documentId}`
        : keyOf(item),
  });

  const stateOf = (item: CheckItem, running: RunningChecks): CheckItemState => {
    const targetId = targetOf(item);
    if (targetId === null && item.kind === "file") keepResults(item);
    const marks = targetId === null ? null : options.marksOf(targetId);
    if (targetId !== null && item.kind === "file" && !running.has(targetId)) keepResults(item);
    const base = { item, targetId, done: 0, total: 0, look: 0, checkedAt: null };
    if (targetId === null || marks === null) return { ...base, kind: "not-checked" };
    if (running.has(targetId) || marks.checking > 0) {
      // Lines no program has been handed yet hold no mark: the run knows them, the marks don't.
      const { done, total } = running.get(targetId) ?? {
        done: marks.judged,
        total: marks.judged + marks.checking,
      };
      return { ...base, kind: "checking", done, total, look: marks.look };
    }
    if (marks.judged === 0) return { ...base, kind: "not-checked" };
    return {
      ...base,
      kind: "checked",
      total: marks.judged,
      done: marks.judged,
      look: marks.look,
      checkedAt: marks.at,
      ...(marks.notFound && { notFound: marks.notFound }),
      ...(marks.partly && { partly: true as const }),
      ...(marks.outdated > 0 && { outdated: marks.outdated }),
    };
  };

  /** The checks going on, by target, each with how far it is where its AI says so. */
  const runningNow = () =>
    new Map<string, RunProgress | undefined>([
      ...goingOn.targetsOnApp().map((targetId) => [targetId, undefined] as const),
      ...[
        ...options.ownAi.runningChecks(),
        ...(options.inConversation()?.runningWhole() ?? []),
      ].map(({ mindId, progress }) => [mindId, progress] as const),
    ]);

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
      const { requestId, allDocuments, again, figureIds } = press;
      if (item.kind === "file")
        return presses.run(item, requestId, (stop) => checkFile(item, press, pairingId, stop));
      if (item.kind === "canvas")
        return presses.run(item, requestId, (stop) =>
          checkCanvas(item, page, press, pairingId, stop),
        );
      if (item.kind === "reply")
        return withOwnAi(
          replyTargetId(item.turnId),
          await options.ownAi.checkReply(item.turnId, pairingId),
        );
      if (options.checksFile(item.mindId))
        return presses.run(item, requestId, (stop) =>
          checkWhole(item.mindId, press, pairingId, stop),
        );
      return presses.run(item, requestId, async (stop) => {
        await presses.inTurn(requestId, stop);
        if (pairingId === undefined && !(await options.noModelSetUp())) {
          return stop.aborted
            ? { kind: "app", targetId: item.mindId, result: { kind: "cancelled" } }
            : { kind: "app", targetId: item.mindId, result: null };
        }
        const asks = { again, added: false, allDocuments };
        await goingOn.does(item.mindId, asks, stop, () => presses.inTurn(requestId, stop, "over"));
        if (stop.aborted)
          return { kind: "own-ai", targetId: item.mindId, start: { kind: "stopped" } };
        const starting = goingOn.onOwnAi(item.mindId, pairingId, asks);
        presses.begun(requestId);
        const start = await starting;
        const asked = stop.aborted
          ? null
          : await options
              .inConversation()
              ?.checkWhole(item.mindId, pairingId, again, start, allDocuments);
        const went = asked ?? start;
        if (figureIds && went.kind === "started") options.takeViewsBack(item.mindId, figureIds);
        return withOwnAi(item.mindId, went);
      });
    },

    /** Stops the item's check, whoever runs it: what is done stays. */
    stopItemCheck(given: unknown, stopOptions?: { keepQueued?: boolean }): void {
      const item = parseItem(given);
      if (item.kind === "reply") {
        options.ownAi.stopReply(item.turnId);
        return;
      }
      presses.stop(item);
      const targetId = targetOf(item);
      if (targetId !== null) goingOn.stopTarget(targetId, stopOptions);
    },

    /** Stops every file check running for `documentIds` without requiring live Document rows. */
    stopFileChecks(documentIds: readonly string[]): void {
      if (documentIds.length === 0) return;
      for (const documentId of documentIds) presses.stopFile(documentId);
      const noteTargets = options.noteTargetsOfDocuments?.(documentIds) ?? [];
      for (const mindId of noteTargets) presses.stop({ kind: "note", mindId });
      const targets = new Set([
        ...fileChecks.ofDocuments(documentIds).map((check) => check.targetId),
        ...noteTargets,
      ]);
      for (const targetId of targets) goingOn.stopTarget(targetId);
    },

    /** Stops the app's run a press started, by its request. */
    cancel: presses.cancel,

    /** Stops every run a press started: the core is closing. */
    close: presses.close,

    /** The User's programs that can check the item now; none for one with no check made yet. */
    async itemCheckers(given: unknown) {
      const targetId = targetOf(parseItem(given));
      return targetId === null ? [] : options.checkers(targetId);
    },

    /** Whether any check goes on, on the app or on an AI of the User's. */
    anyRunning: (): boolean => runningNow().size > 0,

    /** Where each item's check stands, the one count every list shows. */
    checkStates(given: unknown): CheckItemState[] {
      if (!Array.isArray(given)) throw new InvalidInputError({ key: "error.check.item" });
      const running = runningNow();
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
