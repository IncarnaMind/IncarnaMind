import type { Effect } from "../api";
import { type AgentReadResult, AgentRefusedError } from "./access";
import { TRANSCRIPT_DATA_TAG, taggedData } from "./preloadedRequest";
import type { RunCallRead } from "./readCoverage";

export interface PreloadedMeetingTranscriptDelivery {
  readonly documentId: string;
  readonly json: string;
  readonly read: RunCallRead;
  readonly newlyRecorded: boolean;
}

export interface PreloadTranscriptActivity {
  pairingId: string;
  tool: "read_passages";
  summary: string;
  outcome: "done";
  problem: null;
  count: number;
  documentIds: string[];
  effects: Effect[];
  durationMs: 0;
}

interface PreparedMeetingTranscript {
  readonly documentId: string;
  readonly documentName: string;
  readonly result: AgentReadResult;
  readonly most: number | undefined;
  readonly json: string;
  readonly passageCount: number;
  readonly read: RunCallRead;
  readonly contentHash: string;
  delivered: boolean;
}

const utf8 = new TextEncoder();

/** Whether a Transcript's JSON, between its tags as the request carries it, stays strictly under `most`. */
const fitsAsSent = (json: string, most: number | undefined) =>
  most === undefined || utf8.encode(taggedData(TRANSCRIPT_DATA_TAG, json).join("\n")).length < most;

/**
 * Reads a Transcript whole, with `most`, the exclusive UTF-8 byte limit it stays strictly under as
 * sent where the program has a number (#4341).
 */
export type ReadWhole = (
  documentId: string,
) => Promise<{ result: AgentReadResult; read: RunCallRead; most: number | undefined }>;

export function createPreloadTranscriptState(deps: {
  pairingId: string;
  readDocumentsEffect: Effect;
  clipSummary: (title: string) => string;
  canReadPassages: () => boolean;
  readWhole: ReadWhole;
  liveReach: () => ReadonlySet<string>;
  currentContentHash: (documentId: string) => string | null;
  /** The Transcript's name now: one renamed since it was read goes under its new name. */
  currentName: (documentId: string) => string | null;
  recordDisclosure: (documentId: string) => void;
  recordActivity: (entry: PreloadTranscriptActivity) => void;
  reportError: (error: unknown) => void;
}) {
  let prepared: PreparedMeetingTranscript | null = null;

  return {
    async prepare(documentId: string): Promise<string | null> {
      prepared = null;
      if (!documentId || !deps.canReadPassages()) return null;
      try {
        const { result, read, most } = await deps.readWhole(documentId);
        if (
          result.next !== null ||
          result.notRead !== undefined ||
          read.incomplete ||
          result.passages.length === 0
        ) {
          return null;
        }
        const json = JSON.stringify(result);
        if (!fitsAsSent(json, most)) return null;
        const contentHash = deps.currentContentHash(result.documentId) ?? read.contentHash;
        prepared = {
          documentId: result.documentId,
          documentName: result.document.trim(),
          result,
          most,
          json,
          passageCount: result.passages.length,
          read,
          contentHash,
          delivered: false,
        };
        return json;
      } catch {
        return null;
      }
    },
    deliver(record = true): PreloadedMeetingTranscriptDelivery | null {
      const current = prepared;
      if (!current) return null;
      let name: string;
      try {
        if (!deps.liveReach().has(current.documentId)) return null;
        const liveHash = deps.currentContentHash(current.documentId);
        if (liveHash === null || liveHash !== current.contentHash) return null;
        name = deps.currentName(current.documentId)?.trim() || current.documentName;
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) deps.reportError(error);
        return null;
      }
      const json =
        name === current.documentName
          ? current.json
          : JSON.stringify({ ...current.result, document: name });
      if (json !== current.json && !fitsAsSent(json, current.most)) return null;
      if (!record || current.delivered) {
        return {
          documentId: current.documentId,
          json,
          read: current.read,
          newlyRecorded: false,
        };
      }
      current.delivered = true;
      deps.recordDisclosure(current.documentId);
      try {
        deps.recordActivity({
          pairingId: deps.pairingId,
          tool: "read_passages",
          summary: deps.clipSummary(name),
          outcome: "done",
          problem: null,
          count: current.passageCount,
          documentIds: [current.documentId],
          effects: [deps.readDocumentsEffect],
          durationMs: 0,
        });
      } catch (error) {
        deps.reportError(error);
      }
      return {
        documentId: current.documentId,
        json,
        read: current.read,
        newlyRecorded: true,
      };
    },
  };
}
