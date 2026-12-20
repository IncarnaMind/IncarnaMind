import type { UnitText } from "../../../shared/units";
import type { Document, DocumentStatus, ScannedText } from "../../api";
import { unsureSpansIn } from "../../documents/scan/layout";
import type { UnitsInPages, UnitsReadPace } from "../../documents/unitsInPages";
import { NotFoundError } from "../../errors";
import { createSliceYielder } from "../../sliceYielder";
import type { DocumentPage } from "./claims";

/** A Document whose text is read: its Passages can be searched and its pages read. */
const READ: readonly DocumentStatus[] = ["waiting-for-model", "embedding", "ready"];

/** What `makeCheck` needs to build a version's check document (#4170, #4392). */
export interface MakeFileCheckInput {
  documentId: string;
  contentHash?: string;
  sheet?: string;
  range?: string;
  allSheets?: boolean;
}

export interface VerifyUnitsOptions {
  /** Throws NotFoundError for a Document that is gone. */
  document(documentId: string): Document;
  onStatus(listener: (document: Document) => void): () => void;
  /** A live Document's Units a part at a time, a workbook's formulas and saved values too (#3278, #4392). */
  readUnitsInPages(documentId: string, pace: UnitsReadPace): Promise<UnitsInPages>;
  /** Aborted when the core closes, ending an in-flight paged read. */
  lifetime?: AbortSignal;
}

/** Resolves once the Document's text is read, all of it: true, or false when it can't be (no text, or it failed). */
export function waitForTextRead(
  options: Pick<VerifyUnitsOptions, "document" | "onStatus">,
  documentId: string,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const settled = (document: Document | null): boolean => {
      const status = document?.status ?? null;
      // A check of the file holds every page: one whose pictures are being read waits for them;
      // pictures that wait (paused, or no reader) are left out, as pages it couldn't read (#3289).
      const reading = document?.stillReading && !document.stillReading.waiting;
      if (status === "queued" || status === "extracting" || reading) return false;
      stop();
      resolve(status !== null && READ.includes(status));
      return true;
    };
    const stop = options.onStatus((document) => {
      if (document.id === documentId) settled(document);
    });
    try {
      settled(options.document(documentId));
    } catch (error) {
      if (!(error instanceof NotFoundError)) {
        stop();
        throw error;
      }
      settled(null);
    }
  });
}

/**
 * Reads `documentId`'s Units in bounded parts while it still holds `expectedHash` (#4392).
 * Throws `NotFoundError` if the Document is deleted mid-read; returns null if stopped or if the
 * Document's version changed before or during the read.
 */
export async function readUnitsInParts(
  options: Pick<VerifyUnitsOptions, "document" | "readUnitsInPages" | "lifetime">,
  documentId: string,
  expectedHash: string,
): Promise<{ contentHash: string; units: UnitText[] } | null> {
  if (options.document(documentId).contentHash !== expectedHash) return null;
  const pace: UnitsReadPace = {
    yieldNow: createSliceYielder(0),
    ...(options.lifetime && { stopped: () => options.lifetime?.aborted === true }),
  };
  const read = await options.readUnitsInPages(documentId, pace);
  if (read.kind === "stopped") return null;
  if (read.kind === "changed") {
    options.document(documentId);
    return null;
  }
  return read.contentHash === expectedHash ? read : null;
}

export const pagesOf = (units: readonly UnitText[]): DocumentPage[] =>
  units.map((unit) => ({
    page: unit.page ?? 1,
    text: unit.text,
    kind: unit.kind ?? "page",
    label: unit.label ?? null,
    anchors: unit.anchors ?? null,
  }));

export const scannedOf = (units: readonly UnitText[]): ScannedText["pages"] =>
  units
    .filter((unit) => unit.label?.scan?.reader !== undefined)
    .map((unit) => ({
      page: unit.page ?? 1,
      text: unit.text,
      label: unit.label ?? null,
      anchors: unit.anchors ?? [],
      unsure: unsureSpansIn(unit),
    }));
