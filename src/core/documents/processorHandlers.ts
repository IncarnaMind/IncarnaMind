import type { TextUnit } from "../../shared/units";
import type { LogFields, PagePicture, PictureRead, RecognizedLine } from "../adapters";
import type {
  KeywordsJob,
  MetadataJob,
  MetadataResult,
  ProcessingJob,
  ProcessingResult,
  TableJob,
  TextJob,
  WorkerJob,
  WorkerResult,
} from "./processing";
import type { PictureProblem } from "./web/pictures";

export interface ProcessorHandlers {
  /** How many scans are read at once (the host works it out with `scansAtOnce`). Default: one. */
  scansAtOnce?: number | undefined;
  /** Runs what is written of a job with nobody waiting for it (`Database.background`). */
  background?<T>(fn: () => T): T;
  /**
   * A processing job is about to go to a worker, from the queue or its turn in the scan lane:
   * returns it as it starts, if that has changed since it was queued (the scanned pages it keeps).
   * `warm`: the worker has read a file of its kind before, so it has nothing to load first (a
   * new worker starts up, and loads PDF.js for its first PDF).
   */
  onStart(job: ProcessingJob, warm: boolean): ProcessingJob | undefined;
  /** A job goes to a worker, which opens its file next: the last moment to write that it is open. */
  onOpen(job: WorkerJob): void;
  /** What `onStart` or `onOpen` had to write was refused: the job is dropped, its file not opened. */
  onRefused(job: WorkerJob, error: unknown): void;
  /** A job is over, its result told, or put off: its file isn't open any more. */
  onClosed(job: WorkerJob): void;
  /**
   * A job that reads scanned pages goes to wait its turn in the scan lane: from now it reads
   * nothing, though its worker may still be stopping, and may still finish (`onResult`).
   */
  onWaiting(job: ProcessingJob): void;
  /** A job's version as it can be used while its scanned pages are read (#3289). */
  onEarly(job: ProcessingJob, result: ProcessingResult): void;
  onResult(job: ProcessingJob, result: ProcessingResult): void;
  onMetadata(job: MetadataJob, result: MetadataResult): void;
  /** A keyword job finished, or its worker crashed: the core writes what it got, if anything. */
  onKeywords(job: KeywordsJob, result: WorkerResult): void;
  /**
   * How far a job is in reading the scanned pages of version `contentHash`:
   * `read` of `of`, and the page just read.
   */
  onProgress(
    job: ProcessingJob,
    progress: { contentHash: string; read: number; of: number; unit: TextUnit | null },
  ): void;
  /**
   * Reads a scanned page's picture for a job. Rejects with `unavailable` set
   * when no page can be read now (the model can't be had).
   */
  read(job: ProcessingJob, page: number, picture: PagePicture): Promise<RecognizedLine[]>;
  /** As `read`, for a picture file (`TextRecognizer.readFile`), or why it was refused. */
  readFile(
    job: ProcessingJob,
    page: number,
    file: Uint8Array,
  ): Promise<PictureRead | { refused: PictureProblem }>;
  /** What a job logs. */
  onLog(job: ProcessingJob, entry: { event: string; fields: LogFields }): void;
  /** Whether an error from `read` means no page can be read now. */
  isUnavailable(error: unknown): boolean;
  /** The password that opens a job's PDF, when it is locked and one is kept (#763). */
  password?(job: ProcessingJob): Promise<string | undefined>;
  /** Whether a file is a cloud placeholder, which a job nobody asked for leaves alone. */
  isOnlineOnly?(path: string): Promise<boolean>;
  /** A text job finished, or its worker crashed. */
  onText(job: TextJob, result: WorkerResult): void;
  /** A whole-file table read finished, or its worker crashed (#3962). */
  onTable?(job: TableJob, result: WorkerResult): void;
}
