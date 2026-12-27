/**
 * Reads the words in the pictures of the Documents that are ready, one picture after another in the
 * background (#5038). It gives way to everything else: a picture is read only while no file is
 * read, nothing is embedded, no check runs and no Meeting is recorded (`busy`). Closing the app
 * keeps the Units already read, and the next start goes on from there.
 */
import type { Logger, PictureRead } from "../../adapters";
import { createWriteRest, isRefusedWrite } from "../../refusedWrites";
import { type TextRecognitionModel, TextRecognitionUnavailableError } from "../scan";
import { type PictureFinder, startPictureFinder } from "./finder";
import type { PictureToRead } from "./found";
import { type PictureWords, wordsOf } from "./pictureWords";
import type { PicturedDocument, PictureStore } from "./store";

const LOOK_AGAIN_MS = 300;

export interface PictureQueueOptions {
  store: PictureStore;
  textRecognition: TextRecognitionModel;
  /** Whether something else is to have the computer now. */
  busy(): boolean;
  /** The Documents whose own text is still being read. */
  stillReading(): string[];
  password(documentId: string): Promise<string | undefined>;
  onlineOnly(path: string): Promise<boolean>;
  /** A file couldn't be opened right now (held or refused): let the Library watch for its release. */
  onHeld?: (path: string) => void;
  /** A Document has words of its pictures now, in Passages of their own. */
  added(documentId: string): void;
  log: Logger;
  reportError(error: unknown): void;
}

/**
 * `failed`: its pictures couldn't be looked for to the end. `changed`: its file is another version.
 * `held`: its file is locked or refused right now. `gone`: it was removed, or is being read again.
 */
type Outcome = "read" | "failed" | "changed" | "held" | "gone" | "no-reader" | "closed";

export function createPictureQueue(options: PictureQueueOptions) {
  const { store, textRecognition, log } = options;
  /** Documents paused for this session because their file was held, online-only, or changed. */
  const skipped = new Set<string>();
  /** Documents whose picture worker failed or crashed in this session: wait for next start or reread. */
  const failedInRun = new Set<string>();
  let running = false;
  let closed = false;
  /** The Document at hand. After a refused write, the one to be left as it was before. */
  let current: PicturedDocument | null = null;
  /** Those whose pictures' words are stored, and not told of yet. */
  const addedTo = new Set<string>();
  let finder: PictureFinder | null = null;
  const rest = createWriteRest(() => wake(), options.reportError);

  const dropFinder = () => {
    finder?.close();
    finder = null;
  };

  /** Waits until nothing else wants the computer. False once closed. */
  async function quiet(): Promise<boolean> {
    while (!closed && options.busy()) {
      await new Promise<void>((resolve) => setTimeout(resolve, LOOK_AGAIN_MS).unref());
    }
    return !closed;
  }

  async function read(found: PictureToRead): Promise<PictureRead> {
    if ("file" in found) return textRecognition.readFile(found.file, found.unit, true);
    const { picture } = found;
    const lines = await textRecognition.read(picture, found.unit, true);
    return { lines, width: picture.width, height: picture.height };
  }

  async function readPictures(document: PicturedDocument): Promise<Outcome> {
    const { reader } = textRecognition;
    const { id, kind, path, content_hash: contentHash } = document;
    const password = kind === "pdf" ? await options.password(id) : undefined;
    if (closed) return "closed";
    finder ??= startPictureFinder();
    finder.open({
      file: path,
      kind,
      contentHash,
      ...(password !== undefined && { password }),
      ...store.unitsLeft(document, reader),
    });
    const unit: { number: number; pictures: PictureWords[] } = { number: 0, pictures: [] };
    let words = false;
    const storeUnit = (): boolean => {
      if (unit.pictures.length === 0) return true;
      if (!store.store(document, unit.number, unit.pictures)) return false;
      words ||= unit.pictures.some(({ text }) => text !== "");
      return true;
    };
    try {
      while (await quiet()) {
        const next = await finder.next();
        if (closed) return "closed";
        if ("looking" in next) continue;
        if ("end" in next && (next.end === "changed" || next.end === "held")) return next.end;
        if ("error" in next || "end" in next) {
          if ("error" in next) log.warn("documents.picturesNotFound", { documentId: id });
          if (!storeUnit()) return "gone";
          return "error" in next ? "failed" : "read";
        }
        const { found } = next;
        if (found.unit !== unit.number) {
          if (!storeUnit()) return "gone";
          unit.number = found.unit;
          unit.pictures = [];
        }
        // Finding it can take a while, in which something else may have come to want the computer.
        if (!(await quiet())) return "closed";
        const beside = store.ownTextOf(document, found.unit);
        if (beside === null) {
          if (store.isCurrent(document)) continue;
          return "gone";
        }
        try {
          const lines = await read(found);
          if (closed) return "closed";
          unit.pictures.push(wordsOf(found, lines, reader, beside));
        } catch (error) {
          if (closed) return "closed";
          if (error instanceof TextRecognitionUnavailableError) return "no-reader";
          log.warn("documents.pictureNotRead", { documentId: id, unit: found.unit });
        }
      }
      return "closed";
    } finally {
      if (words) addedTo.add(id);
      tellAdded();
    }
  }

  /** Told again after a rest where a write refused it: the words stored since are searched by then. */
  function tellAdded(): void {
    if (closed) return;
    for (const id of addedTo) {
      options.added(id);
      addedTo.delete(id);
    }
  }

  async function run(): Promise<void> {
    tellAdded();
    if (current) store.stop(current);
    current = null;
    while (await quiet()) {
      const document = store.next(textRecognition.reader, [
        ...skipped,
        ...failedInRun,
        ...options.stillReading(),
      ]);
      if (!document) return;
      if (await options.onlineOnly(document.path)) {
        skipped.add(document.id);
        continue;
      }
      if (closed) return;
      current = document;
      store.start(document);
      let outcome: Outcome;
      try {
        outcome = await readPictures(document);
      } catch (error) {
        // Its mark stays: what stops the worker again, at the next start, isn't tried a third time.
        if (closed) return;
        if (isRefusedWrite(error)) throw error;
        options.reportError(error);
        dropFinder();
        store.lose(document);
        failedInRun.add(document.id);
        current = null;
        continue;
      }
      if (outcome === "closed") return;
      if (outcome === "read") store.finish(document, textRecognition.reader);
      else if (outcome === "failed") store.fail(document, textRecognition.reader);
      else store.stop(document);
      current = null;
      rest.written();
      if (outcome === "failed") failedInRun.add(document.id);
      else if (outcome === "changed" || outcome === "held") {
        skipped.add(document.id);
        if (outcome === "held") options.onHeld?.(document.path);
      }
      if (outcome === "no-reader") return;
    }
  }

  /** Goes on with the Documents whose pictures weren't read, if it isn't at it. */
  function wake(): void {
    if (running || closed || rest.resting()) return;
    running = true;
    run()
      .catch((error: unknown) => {
        options.reportError(error);
        if (closed || !isRefusedWrite(error)) return;
        const active = current;
        if (active) {
          try {
            store.stop(active);
            current = null;
          } catch {
            store.lose(active);
          }
        }
        rest.begin();
      })
      .finally(() => {
        running = false;
        dropFinder();
      });
  }

  return {
    wake,
    /** Clears transient skips (held, online-only, changed) and wakes, e.g. on wake or reconcile. */
    awake(): void {
      skipped.clear();
      wake();
    },
    /** A Document's file was read again or became available, so its pictures can be read too. */
    again(documentId: string): void {
      skipped.delete(documentId);
      failedInRun.delete(documentId);
    },
    close(): void {
      closed = true;
      rest.end();
      try {
        if (current) store.stop(current);
      } catch (error) {
        options.reportError(error);
      }
      dropFinder();
    },
  };
}

export type PictureQueue = ReturnType<typeof createPictureQueue>;
