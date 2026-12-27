/**
 * Finds the pictures of one Document after another for the core, which asks for each when it can
 * read it (#5038): a thread of its own, so Documents being added never wait for it.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parentPort } from "node:worker_threads";
import { isHeldToReplace } from "../../heldFile";
import type { NextPicture, PicturedKind } from "./found";
import { officePictures } from "./officePictures";
import { pdfPictures } from "./pdfPictures";

/** `open`: the file whose pictures `next` then asks for, one by one. */
export type PicturesRequest =
  | {
      open: {
        file: string;
        kind: PicturedKind;
        contentHash: string;
        password?: string;
        scans: number[];
        done: number[];
      };
    }
  | { next: true }
  | { close: true };

/** Answers `next`. `changed`: the file isn't the version asked about any more. `held`: unreadable right now. */
export type PicturesResponse =
  | NextPicture
  | { end: "done" | "changed" | "held" }
  | { error: string };

const port = parentPort;
if (!port) throw new Error("The picture worker must run as a worker thread.");

async function* picturesOf({
  open: { file, kind, contentHash, ...pages },
}: Extract<PicturesRequest, { open: unknown }>): AsyncGenerator<PicturesResponse> {
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch (error) {
    yield { end: isHeldToReplace(error) ? "held" : "changed" };
    return;
  }
  if (createHash("sha256").update(bytes).digest("hex") !== contentHash) {
    yield { end: "changed" };
    return;
  }
  yield* kind === "pdf" ? pdfPictures(bytes, pages) : officePictures(kind, bytes);
}

let pictures: AsyncGenerator<PicturesResponse> | null = null;

async function answer(message: PicturesRequest): Promise<void> {
  if ("close" in message) {
    port?.close();
    return;
  }
  if ("open" in message) {
    const earlier = pictures;
    pictures = picturesOf(message);
    await earlier?.return(undefined);
    return;
  }
  let response: PicturesResponse;
  try {
    const next = await pictures?.next();
    response = !next || next.done ? { end: "done" } : next.value;
  } catch (error) {
    response = { error: error instanceof Error ? error.message : String(error) };
  }
  const moved =
    "found" in response
      ? "file" in response.found
        ? response.found.file
        : response.found.picture.pixels
      : null;
  port?.postMessage(response, moved ? [moved.buffer as ArrayBuffer] : []);
}

port.on("message", (message: PicturesRequest) => void answer(message));
