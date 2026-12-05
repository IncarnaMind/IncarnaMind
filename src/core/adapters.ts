/**
 * Capabilities the host passes into the core when it constructs it.
 *
 * The desktop app builds these from Electron in `src/main/platform.ts`; tests
 * build fakes; a future hosted server would pass its own. The core never
 * imports Electron (ADR-0004, ADR-0006).
 */

import type { ChildProcess } from "node:child_process";
import type {
  AnalysisEnd,
  AnalysisJob,
  AnalysisResult,
  AnalysisVersions,
} from "../shared/analysis";
import { SCREEN_THUMBNAIL_WIDTH } from "../shared/capture";
import type { DrawnPage, PageCaptureRequest } from "../shared/citedPage";
import type {
  OpenNoteAcceptInput,
  OpenNoteAcceptResult,
  OpenNoteEditor,
  OpenNotePrepareResult,
} from "../shared/openNoteEditor";
import type { PrintDocument } from "../shared/printDocument";
import type { AgentLauncher } from "./agents";
import type { NoteConversationClientId } from "./agents/clients";
import type { AnswerEngine } from "./answers/engine";
import type {
  AgentLaunch,
  AgentToolName,
  AudioSource,
  CallWatchProblem,
  CopilotProfileId,
  DecisionHost,
  EngineSwitchReason,
  ExternalService,
  NoteAction,
  NoteAnswer,
  NoteSuggested,
  OpenAtLogin,
  SandboxLevel,
  SandboxProblem,
  SavedFile,
  SecretProtection,
  ShareableWindow,
  TranscriptionEngine,
  WebPageLookFailure,
} from "./api";
import type { StatIdentity } from "./documents/files";
import type { Reranker } from "./documents/searchTool";
import type { AnswerSearchTuning } from "./documents/searchTuning";
import type { WatchFolder } from "./documents/watcher";
import type { FetchLimits, PageFetch } from "./documents/web/fetch";
import type { PictureLimits } from "./documents/web/pictures";
import type { ModelCopies } from "./embedding/modelSources";
import type { ModelFactsLayer } from "./providers/capabilities";
import type { AnswerPathsOverride } from "./providers/catalog/answerPaths";
import type { CheckPathsOverride } from "./providers/catalog/checkPaths";
import type { ChatGptPlanEndpoints } from "./providers/chatgpt/plan";
import type { AnthropicOAuthConfig } from "./providers/claudeAccount/config";
import type { CopilotProfile } from "./providers/copilot/config";
import type { EmbeddingModelFactory } from "./providers/embeddings";
import type { LocalServers } from "./providers/localServers";
import type { ChatModelFactory } from "./providers/models";
import type { OllamaModels } from "./providers/ollamaModels";
import type { RerankingModelFactory } from "./providers/rerank";
import type { CodeHost } from "./runCode";
import type { RunEngine } from "./runs/engine";
import type { TaskKind } from "./runs/tasks";
import type { PaceTimers } from "./sources/pace";
import type { SourceProviderUrls } from "./sources/providers";
import type { PublicFetchOptions } from "./tools/web/fetcher";
import type { UsageEventName, UsageValue } from "./usageEvents";

export type { OpenNoteAcceptInput, OpenNoteAcceptResult, OpenNoteEditor, OpenNotePrepareResult };

export interface Paths {
  /**
   * The app data folder. It holds the SQLite database, the secrets file,
   * Skills, the embedding model (`models/`) and logs. Documents stay where
   * the User keeps them (ADR-0010): backing up this folder backs up the
   * Minds, the index and settings, not the Documents' files.
   */
  dataDir: string;
  /**
   * Folders of IncarnaMind's own outside the data folder: the one where the User's own AI works
   * on a Note's conversations (#3959). A Linked folder that holds one skips it, as it skips the
   * data folder, and none can be linked inside one. Not given: none. Read again at each scan and
   * link, so one found only after the start counts from then.
   */
  ownFolders?: readonly string[];
  /**
   * The built-in Skills the app ships, one SKILL.md folder each, named like
   * the Skill: `resources/skills/` in the repository, copied into the packaged
   * app's resources. The core installs them into the data folder at startup.
   * Not given: no built-in Skills (tests that aren't about them).
   */
  builtInSkills?: string;
  /**
   * The example Documents the app ships for its example Mind (onboarding):
   * `resources/examples/` in the repository, copied into the packaged app's
   * resources. Not given: no examples (tests that aren't about them).
   */
  examples?: string;
  /**
   * The citation-style engine and the CSL styles and locales the app ships (ADR-0016):
   * `resources/citation-styles/` in the repository, copied into the packaged app's resources.
   * Not given: only Numbered, IncarnaMind's own style, can be formatted.
   */
  citationStyles?: string;
  /**
   * The User's home folder, where outside agents keep their settings and
   * Skills (`~/.codex`, `~/.claude`, …). Required, with no fallback, so a
   * test or the evaluation can't reach the real one by leaving it out.
   */
  home: string;
  /**
   * The User's Documents folder: the first save offers "IncarnaMind" in it as
   * the Output location. Required for the same reason as `home`.
   */
  documents: string;
  /**
   * Where each program a Tool runs (a Skill script) gets its own temporary
   * working folder from the local `Executor`, removed when the run ends.
   * Defaults to the OS's temporary folder.
   */
  tempDir?: string;
}

/** A value in a log entry. */
export type LogValue = string | number | boolean | null;

/** What a log entry says about its event. Undefined fields are left out. */
export type LogFields = Readonly<Record<string, LogValue | undefined>>;

/**
 * IncarnaMind's log, for working out what went wrong on the User's computer.
 * The desktop app writes it to `logs/` in the data folder (src/main/log.ts).
 *
 * The core logs what happened, never what the User wrote or keeps secret:
 * ids, statuses, kinds and counts. Never Document text or names, Mind
 * content, Questions, Answers, API keys or tokens, nor providers' messages
 * but as `redactMessage` (./redact) leaves them.
 */
export interface Logger {
  /** `event` is a short dotted name, e.g. "document.status". */
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

/**
 * Secrets (API keys, OAuth tokens) stay on this device, outside the database
 * (ADR-0003). The desktop app encrypts them with Electron `safeStorage` and
 * writes the ciphertext to a secrets file in the data folder.
 *
 * The core decides whether a secret may be stored (see `src/core/secrets.ts`);
 * use it through that module, not directly.
 */
export interface Keychain {
  /** How secrets are protected on this device right now. */
  protection(): SecretProtection;
  /**
   * Lets `get` and `set` work when `protection()` is "plain-text". The core
   * calls this only after the User has accepted the risk.
   */
  allowPlainText(): void;
  get(name: string): Promise<string | null>;
  /** Throws if secrets can't be encrypted, or if they would be plain text and `allowPlainText` wasn't called. */
  set(name: string, secret: string): Promise<void>;
  delete(name: string): Promise<void>;
}

/**
 * The system's notifications. The host knows which windows are in front;
 * the core knows what each shows, so it decides, through `onScreen`, whether
 * the User is already looking at what a notification is about.
 */
export interface SystemNotifications {
  /**
   * Shows `note`, unless `onScreen` says the windows in front (by their ids)
   * show what it is about. A click brings a window to the front, then calls
   * `onClick`.
   */
  show(
    note: { title: string; body: string },
    onScreen: (windowIds: readonly string[]) => boolean,
    onClick: () => void,
  ): void;
}

/** Opens a URL in the User's default browser, e.g. for a Connector's OAuth sign-in. */
export interface Browser {
  open(url: string): Promise<void>;
}

/**
 * Hands the User's own files to the OS: a Document's file opened in its
 * default app, or shown selected in the file manager. The desktop app uses
 * Electron's `shell`. The core passes only paths of live Documents.
 */
export interface FileShell {
  /** Opens a file in the default app for its type. Rejects if the OS can't. */
  openPath(path: string): Promise<void>;
  /** Shows a file selected in the system's file manager (Finder, Explorer). */
  showItemInFolder(path: string): void;
}

/**
 * The files of the Canvases outside agents write (#3406): a file an agent names, read where it is
 * and nothing else of its folder (a picture it names for a Note too, #3413), and the bytes of each
 * version kept in the data folder by their SHA-256. The desktop app reads with Node
 * (src/main/canvasFiles.ts).
 */
export interface CanvasFiles {
  /**
   * The file at the absolute `path` an agent named: its bytes when it is a regular file of at most
   * `maxBytes`, never through a symbolic link and never a folder, a device or a pipe. Anything
   * else is "unreadable", whatever the reason, so nothing more of the path is told.
   */
  readNamed(path: string, maxBytes: number): Promise<NamedFile>;
  /** Keeps `bytes` under `hash`, their SHA-256 in hex; bytes kept already stay as they are. */
  write(hash: string, bytes: Uint8Array): Promise<void>;
  /** The bytes kept under `hash`; null when there are none. */
  read(hash: string): Promise<Uint8Array | null>;
  /** Removes what is kept under `hash`, once no version keeps it; nothing when there is none. */
  remove(hash: string): Promise<void>;
}

/**
 * The Agent Skill's file in the folders agents read Skills from (#378, #3430): the one file at the
 * absolute path IncarnaMind names, never anything else of the User's home. The desktop app reads
 * and writes with Node (src/main/agentSkillFiles.ts).
 */
export interface AgentSkillFiles {
  /**
   * The file's text; null when there is no file. Synchronous, as Settings asks it for each agent
   * every time it opens. Any other failure throws.
   */
  read(path: string): string | null;
  /** Writes `text`, making the folders above it as needed. */
  write(path: string, text: string): Promise<void>;
  /** Removes the file, then the folder that held it if nothing else is in it. */
  remove(path: string): Promise<void>;
}

export type NamedFile =
  /**
   * `path`: where the file is, links in the folders above it followed, as a Linked folder names it.
   * `file`: the file itself, the same by every path to it, a hard link's among them.
   */
  | { kind: "read"; bytes: Uint8Array; path: string; file?: string }
  | { kind: "unreadable" }
  | { kind: "too-large" };

/**
 * Where Microsoft's ONNX Runtime keeps its usage data on this computer (#2145). The desktop app
 * looks (src/main/modelRuntimeFolder.ts); nothing ever lists or reads what is in it.
 */
export interface ModelRuntimeFolder {
  /** The folder's path if it is there; null if it isn't, or where the runtime keeps none. */
  find(): Promise<string | null>;
}

/** Opened through the OS by the desktop app (src/main/ollamaApp.ts): the core never starts a program itself. */
export interface OllamaApp {
  /** False where it isn't, and where this computer can't tell. */
  installed(): Promise<boolean>;
  /** Doesn't wait for Ollama to answer. Rejects if the OS can't open it. */
  open(): Promise<void>;
}

/**
 * Prints a document as a PDF, laid out in pages with each footnote at the foot of the page its
 * marker is on. The desktop app prints with Chromium in a hidden window that reaches nothing
 * outside the app (src/main/printPdf.ts).
 */
export interface Printer {
  print(document: PrintDocument): Promise<Uint8Array>;
  /**
   * Lays the document out as `print` does, then prints it on a printer the User chooses.
   * Absent (a host that can only make PDFs): printing on a printer is refused.
   */
  printToPrinter?(document: PrintDocument): Promise<void>;
}

/**
 * Makes a PDF of a web page as a browser shows it, for "Keep the page as it
 * looks". The desktop app loads it once in a hidden page that reaches only
 * the public internet (src/main/pageLook.ts).
 */
export interface PageLook {
  render(
    address: string,
  ): Promise<{ pdf: Uint8Array } | { failure: WebPageLookFailure; message: string }>;
}

/** How Linked folders are watched and checked (see ./documents/library). The defaults suit the app. */
export interface LinkedFolderOptions {
  /** How long a changed path must stay unchanged before it is read, in ms. Defaults to 300. */
  settleMs?: number;
  /** How often unreachable folders and unreadable files are tried again, in ms. Defaults to 30 seconds. */
  retryMs?: number;
  /**
   * Whether files with a size but no block stored on disk count as cloud
   * placeholders (dataless files). Defaults to true on macOS only.
   */
  detectDatalessFiles?: boolean;
  /**
   * Starts watching a folder: a Linked folder at any depth, a folder holding
   * files added on their own without its subfolders. Defaults to `fs.watch`;
   * tests may pass a fake.
   */
  watch?: WatchFolder;
  /**
   * Reads a file's device, file number and creation time, which a file moved
   * and edited while IncarnaMind didn't see it is recognised by. Defaults to
   * Node's `stat`; tests may pass one that puts files on other disks.
   */
  stat?: StatIdentity;
}

/** Minimal file metadata needed when writing a deck of the User's own (#149). */
export interface DeckFileStat {
  mode: number;
  size: number;
  blocks: number;
}

/**
 * File-system operations for writing a deck of the User's own (#149). Implementations must
 * never hydrate a cloud placeholder in `isCloudPlaceholder`, and `replaceFile` must preserve
 * atomic temp-then-rename semantics with `stillSo` checked right before the rename.
 */
export interface DeckFiles {
  stat(path: string): Promise<DeckFileStat>;
  access(path: string, mode: "exists" | "write"): Promise<void>;
  /**
   * Whether `path` is a cloud placeholder not downloaded to this computer (macOS
   * dataless file or `.Name.icloud` stub; Windows Files On-Demand placeholder).
   * Must never read the file's bytes.
   */
  isCloudPlaceholder(path: string, info?: DeckFileStat | null): Promise<boolean>;
  /** SHA-256 hex digest of the file's bytes on disk. */
  hashFile(path: string): Promise<string>;
  readFile(path: string): Promise<Uint8Array>;
  realpath(path: string): Promise<string>;
  removeStalePartials(folder: string): Promise<void>;
  writeWholeFile(
    path: string,
    bytes: Uint8Array,
    at?: string,
    options?: { durable?: boolean },
  ): Promise<unknown>;
  replaceFile(
    path: string,
    data: Uint8Array,
    stillSo: () => Promise<boolean>,
    mode?: number,
  ): Promise<boolean>;
  /**
   * Wraps saving a copy beside a deck or in the Output location (`save`). Absent:
   * calls `save(file)` directly.
   */
  saveCopy?(
    file: { name: string; data: Uint8Array; folder?: string; unasked?: boolean },
    save: () => Promise<SavedFile>,
  ): Promise<SavedFile>;
}

export interface SpawnOptions {
  cwd?: string;
  /** Added to (and overriding) the login-shell environment, or the whole environment when `replaceEnv` is true. */
  env?: Readonly<Record<string, string>>;
  /**
   * When true, `env` is the child's entire environment rather than layered over the login-shell
   * environment (for sealed runs built from an explicit allowlist).
   */
  replaceEnv?: boolean;
  /**
   * Leaves out the login-shell environment's variables whose names this
   * matches: the Executor's, those that look like secrets. `env` is added
   * afterwards, whatever its names.
   */
  omitEnv?: (name: string) => boolean;
  /**
   * On macOS and Linux, starts the process as the leader of a new process
   * group, so it can be stopped together with every process it starts (see
   * `stopProcessTree` in ./execution). Windows has no process groups; there the tree is
   * found by parent process instead.
   */
  processGroup?: boolean;
}

/**
 * Starts child processes with the User's login-shell environment, so `npx` and
 * `uvx` resolve even when the app was opened from the Dock or Start menu. The
 * command is looked up on that environment's PATH. Used by local Connectors,
 * and by the local `Executor` for the programs Tools run (Skill scripts).
 */
export interface ProcessLauncher {
  /**
   * Resolves once the process is running, with its standard input, output and
   * error piped. Rejects if it can't start: a command that isn't found rejects
   * with an error whose `code` is "ENOENT".
   */
  spawn(command: string, args: readonly string[], options?: SpawnOptions): Promise<ChildProcess>;
}

/** How the programs an `Executor` runs are confined (see `SandboxLevel` in ./api, where the UI reads it). */
export type { SandboxLevel } from "./api";

/**
 * A folder an `ExecRequest` allows: an absolute path, or the run's own
 * working folder (its `cwd`, or the new one the Executor makes), whose path
 * the caller can't know beforehand. `WORKING_FOLDER` in ./execution.
 */
export type ExecFolder = string | { readonly kind: "working-folder" };

/** What a program may touch. A folder allowed covers everything inside it. */
export interface ExecAllow {
  read: readonly ExecFolder[];
  write: readonly ExecFolder[];
  /** Any host, none, or only these hosts. */
  network: "none" | "any" | readonly string[];
}

/** A program for an `Executor` to run, and what it may touch. */
export interface ExecRequest {
  /** The program: looked up on the PATH of the environment it runs with, unless a path. */
  command: string;
  /** Its arguments, as they are: no shell comes in between. */
  args: readonly string[];
  /** Its working folder. Not given: a new, empty temporary folder, removed when the run ends. */
  cwd?: string;
  /**
   * Added to (and overriding) the environment programs get here: the login
   * shell's, on the desktop, without the variables whose names look like
   * secrets (see `looksLikeSecret` in ./execution).
   */
  env: Readonly<Record<string, string>>;
  /**
   * "minimal": of the login environment, only `MINIMAL_ENVIRONMENT` is passed on, then `env`: for
   * code a model wrote, which could print any variable to it (`DATABASE_URL`, `SSH_AUTH_SOCK`)
   * or be steered by one (`BASH_ENV`, `DYLD_*`, `LD_PRELOAD`). "own-python": all of it less names
   * that look like secrets and the User's own Python's settings (`USERS_PYTHON`), for IncarnaMind's
   * own Python. Not given: all of it, less names that look like secrets.
   */
  environment?: "minimal" | "own-python";
  /**
   * What it may read, write and reach. Enforced from "os" up; at "none" it is
   * only declared, for approvals (see `declaredAccess` in ./execution).
   */
  allow: ExecAllow;
  /** How long it may run before it is stopped, with every process it started. */
  timeoutMs: number;
  /** How much of each output is kept: the start of its standard output, the end of its error output. */
  maxOutputBytes: number;
  /** Bounds beyond its time and output, for code a model wrote (`ExecLimits`). */
  limits?: ExecLimits;
  /** Stops it at once, with every process it started (e.g. the User stops the Answer). */
  signal: AbortSignal;
}

/**
 * What a program may use besides time and output. Files and processes are
 * the kernel's limits, set where the program starts (`ulimit`, macOS and
 * Linux); memory and the working folder are watched while it runs, since
 * macOS refuses a memory limit, and it is stopped with every process it
 * started when it goes over (`ExecResult.limit`).
 */
export interface ExecLimits {
  /** The largest file it may write, in bytes. */
  fileBytes?: number;
  /** How many more processes it may run at once than the User's account already runs. */
  processes?: number;
  /** Its processes' resident memory together, in bytes. */
  memoryBytes?: number;
  /** What its working folder may hold, in bytes. */
  folderBytes?: number;
}

/** How a program an `Executor` ran ended, and what it wrote (see `SkillScriptRun`, which adds `error`). */
export interface ExecResult {
  /** Its exit code; null when it was stopped (its timeout, or its signal). */
  exitCode: number | null;
  /** It ran longer than its timeout, so it was stopped with every process it started. */
  timedOut: boolean;
  /** The start of its standard output, up to `maxOutputBytes`; a character cut in half is left out. */
  stdout: string;
  /** The end of its error output, up to `maxOutputBytes`; a character cut in half is left out. */
  stderr: string;
  /** It wrote more to its standard output than is kept. */
  stdoutTruncated: boolean;
  /** It wrote more to its error output than is kept. */
  stderrTruncated: boolean;
  /**
   * It was stopped with every process it started: because it went over this limit of its
   * `ExecLimits` ("memory", "folder"), or because its disk use stayed unmeasurable
   * ("folder-unknown"), which fails closed since unmeasured files aren't bounded.
   */
  limit?: "memory" | "folder" | "folder-unknown";
}

/**
 * Runs the programs Tools start (Skill scripts now; later a shell or a
 * converter), as confined as this host can. The core never starts a Tool's
 * process itself, so a sandbox can come later without changing the Tools.
 * The core defaults to the local one at level "none" (./execution); the
 * desktop app gives it the OS sandbox's, at "os", where that can start
 * (src/main/sandbox.ts). Connectors' own server processes don't come here:
 * they use `ProcessLauncher`.
 */
export interface Executor {
  readonly level: SandboxLevel;
  /**
   * Runs a program to its end, with no input, and resolves with how it ended
   * and what it wrote. Rejects if it can't start: a command that isn't found
   * rejects with an error whose `code` is "ENOENT", and a signal stopped
   * already with its reason, before anything runs.
   */
  run(request: ExecRequest): Promise<ExecResult>;
}

/**
 * What Skill scripts run with (see `src/core/skills/scripts.ts`). bash, and
 * Python until `codeRuntime` has IncarnaMind's own installed, come from the
 * User's login-shell PATH; JavaScript runs on the app's own Node.js, so the
 * User needn't install one.
 */
export interface ScriptRuntimes {
  /**
   * The Node.js that runs JavaScript scripts. Defaults to the one running the
   * core (`process.execPath`) with `ELECTRON_RUN_AS_NODE=1`: in the desktop
   * app that is Electron's bundled Node, running as plain Node.
   */
  node?: { command: string; env?: Readonly<Record<string, string>> };
  /**
   * The OS whose interpreters are used: `python` instead of `python3`, and no
   * shell scripts, on Windows. Defaults to `process.platform`; tests pretend.
   */
  platform?: NodeJS.Platform;
}

/** The built-in embedding model's downloaded files, as the core hands them to an `Embedder`. */
export interface EmbeddingModelFiles {
  /** The ONNX model, an absolute path. */
  model: string;
  /** The tokenizer's `tokenizer.json` and `tokenizer_config.json`, absolute paths. */
  tokenizer: string;
  tokenizerConfig: string;
  /** Texts are cut to this many tokens, special tokens included. */
  maxTokens: number;
}

/**
 * Runs the built-in embedding model, one text at a time, off the core's
 * thread: the desktop app runs it in an Electron utility process, and tests
 * pass a deterministic fake. The core downloads and checks the files first,
 * and adds the model's "passage: " or "query: " prefix to each text.
 */
export interface Embedder {
  /**
   * Loads the model, if it isn't loaded already: call before `embed`, and
   * again after `embed` fails (e.g. the process running it crashed). Rejects
   * if the model can't start.
   */
  load(files: EmbeddingModelFiles): Promise<void>;
  /** The text's vector. Rejects if the model isn't loaded or fails on it. */
  embed(text: string): Promise<Float32Array>;
  /** Stops the model and frees its memory: what it is still asked rejects. Loading again starts it afresh. */
  close(): void;
}

/**
 * A query and texts with the scores the reranking model as trained (fp32, on
 * the CPU) gives them, which its GPU file must match before it reranks.
 */
export interface RerankingCheck {
  query: string;
  texts: readonly string[];
  /** Logits, one per text. */
  scores: readonly number[];
}

/** The built-in reranking model's downloaded files: the embedding model's kinds, and its GPU file if it has one. */
export interface RerankingModelFiles extends EmbeddingModelFiles {
  /** The model's GPU file, null while it isn't downloaded, and the check it must pass. */
  gpu?: { model: string | null; check: RerankingCheck };
}

/**
 * Why a reranking model with a GPU file runs on the CPU:
 * - "not-downloaded": a GPU adapter was found, but the GPU file isn't downloaded yet;
 * - "no-adapter": no GPU adapter was found;
 * - "session": the model failed on the GPU;
 * - "check": the GPU's scores for the check were off by more than 0.1 logits.
 */
export type CpuFallbackReason = "not-downloaded" | "no-adapter" | "session" | "check";

/** Where `CrossEncoder.load` runs the model. */
export interface RerankingDevice {
  device: "gpu" | "cpu";
  /** Set when the model has a GPU file but runs on the CPU; `message` is technical detail in English, for the log. */
  fallback?: { reason: CpuFallbackReason; message: string };
  /**
   * Set when the GPU file has copies between host and GPU memory for its session to leave out
   * (src/core/reranking/hostCopies.ts): whether the session opened the copy of it written without
   * them, how long writing it took when this load wrote it, and anything that went wrong, in English.
   */
  copy?: { opened: boolean; writtenMs?: number; problem?: string };
}

/**
 * Runs the built-in reranking model, a cross-encoder, off the core's thread:
 * the desktop app runs it in an Electron utility process of its own, and tests
 * pass a deterministic fake. The core downloads and checks the files first.
 */
export interface CrossEncoder {
  /**
   * Loads the model, if it isn't loaded already, on the GPU when its GPU file
   * is given and passes the check, otherwise on the CPU. Rejects if the model
   * can't start.
   */
  load(files: RerankingModelFiles): Promise<RerankingDevice>;
  /**
   * How well each text answers the query, in the order given: the model's own
   * scores, higher is better. Rejects if the model isn't loaded or fails.
   */
  score(query: string, texts: readonly string[]): Promise<number[]>;
  /** Stops the model and frees its memory: what it is still asked rejects. Loading again starts it afresh. */
  close(): void;
}

/** The text-recognition model's downloaded files (#397), as the core hands them to a `TextRecognizer`. */
export interface TextRecognitionFiles {
  /** The ONNX model that finds the lines of text on a page: an absolute path. */
  detector: string;
  /** The ONNX model that reads each line, its character list inside it: an absolute path. */
  recognizer: string;
}

/** A page's picture in shades of grey, one byte a pixel, row by row. */
export interface PagePicture {
  width: number;
  height: number;
  pixels: Uint8Array;
}

/** A corner of a line's box, in the picture's pixels. */
export type PicturePoint = [number, number];

/** A line of text read from a page's picture. */
export interface RecognizedLine {
  text: string;
  /** Its box's corners: top-left, top-right, bottom-right, bottom-left, as the text runs. */
  quad: [PicturePoint, PicturePoint, PicturePoint, PicturePoint];
  /** How sure the model is of the line, from 0 to 1: the mean of its characters'. */
  confidence: number;
  /**
   * Its characters, in order (`text` is their text joined): how sure the
   * model is of each, from 0 to 1, and where its middle is along the line,
   * from 0 (where the line starts) to 1.
   */
  characters: { text: string; confidence: number; at: number }[];
}

/**
 * Reads the text on pages' pictures (#397), off the core's thread: the
 * desktop app runs the built-in model in an Electron utility process, and
 * tests pass a fake. The core downloads and checks the files first.
 */
export interface TextRecognizer {
  /** Loads the model, if it isn't loaded already. Rejects if it can't start. */
  load(files: TextRecognitionFiles): Promise<void>;
  /**
   * The lines of text on a page's picture, in no particular order. `page` is
   * its page number, which only a fake reads. Rejects if the model isn't
   * loaded or fails on it.
   */
  read(picture: PagePicture, page: number): Promise<RecognizedLine[]>;
  /**
   * The lines of text on a picture file (PNG, JPEG, GIF, WebP or AVIF), and
   * the size it was read at. It is decoded where the model runs, so a file
   * that breaks the decoder takes only that down.
   */
  readFile(file: Uint8Array, page: number): Promise<PictureRead>;
  /** Stops the model and frees its memory. Loading again starts it afresh. */
  close(): void;
}

export interface PictureRead {
  lines: RecognizedLine[];
  width: number;
  height: number;
}

/** What an old Office or WPS file is converted to, with the User's own LibreOffice (#762). */
export type OfficeTarget = "docx" | "xlsx" | "pptx";

/** A file converted to a format IncarnaMind reads, or why it wasn't. */
export type OfficeConversion =
  | {
      outcome: "converted";
      /** The copy's file name, with its new extension ("Report.docx"). */
      name: string;
      bytes: Uint8Array;
    }
  | { outcome: "failed"; message: string };

/**
 * Converts one of the User's files to a format IncarnaMind reads, with the
 * LibreOffice installed on this computer (#762): found where it is, by its
 * real path, never bundled, copied or downloaded, and run headless with a
 * private profile of its own, so no window shows and the User's LibreOffice
 * is never touched. Its temporary folder is removed whatever happens.
 * Absent where the computer has no LibreOffice, or the host has none to run.
 */
export interface OfficeConverter {
  /** Whether one is installed here. The host caches the answer. */
  available(): Promise<boolean>;
  /** Converts a copy of `path`; the original is never written, renamed or removed. */
  convert(path: string, target: OfficeTarget): Promise<OfficeConversion>;
}

/** One file of a built-in model, as recorded when the app was built. */
export interface ModelFile {
  /** Relative to the model's folder in the data folder, and to the source's base URL unless `url` says. */
  path: string;
  /** Where it is downloaded from, when it isn't at `path` under the source's base URL. */
  url?: string;
  size: number;
  /** SHA-256 of the file, in hex. */
  sha256: string;
}

/** Where the built-in embedding model's files are downloaded from. */
export interface EmbeddingModelSource {
  /** Ends with "/"; each file's path is resolved against it. */
  baseUrl: string;
  files: readonly ModelFile[];
}

/**
 * Sends crash reports, scrubbed of the User's content, to IncarnaMind's
 * developers. The desktop app passes one only when it was built with a
 * crash-report address (a Sentry DSN). The core turns it on only once the User
 * has opted in, at startup or when they opt in, and off the moment they opt out.
 */
export interface CrashReporter {
  /** Starts reporting, or stops it at once. Must not throw: a reporter that can't start says so in the log. */
  setEnabled(enabled: boolean): void;
}

/** One usage event, checked against the catalog (./usageEvents), ready to send. */
export interface UsageEventMessage {
  /** The install's random ID, which the User can reset. */
  installId: string;
  event: UsageEventName;
  /** The event's fields, then the common fields (`COMMON_FIELDS`). Nothing else. */
  properties: Readonly<Record<string, UsageValue>>;
}

/**
 * Sends usage data (#187): anonymous product events, never the User's files,
 * Questions or Answers. The desktop app passes one only when it was built with
 * an analytics project (PostHog); the core turns it on only while the User
 * agrees, and off the moment they don't.
 */
export interface UsageDataSender {
  /** Where events go, for the Privacy page. */
  readonly service: ExternalService;
  /**
   * A test build (for invited testers): usage data is on until the User turns it off,
   * as testers agree to when they join, and a first-run notice says so.
   * Otherwise it is off until the User agrees.
   */
  readonly testerBuild: boolean;
  /** This build's version, sent with every event. */
  readonly appVersion: string;
  /** Starts sending, or stops at once and drops everything queued. Must not throw. */
  setEnabled(enabled: boolean): void;
  /** Queues an event. Called only while sending is on. Must not throw, offline or not. */
  capture(message: UsageEventMessage): void;
  /**
   * Sends one event the User allowed on its own while sending is off (the first run's picks,
   * #3296): it goes, and nothing else starts or is kept. Must not throw, offline or not.
   */
  captureOnce(message: UsageEventMessage): void;
}

/** Meetings record 16 kHz mono, as 16-bit samples: what speech-to-text reads, at a third of the size of 48 kHz. */
export const MEETING_SAMPLE_RATE = 16_000;

/**
 * What a capture says about one source (see `AudioCapture`):
 * - "waiting": the system's permission prompt is open, and nothing is captured until it is answered;
 * - "recording": its audio is coming in, again after a device change too;
 * - "denied": the OS or the User doesn't allow it;
 * - "unavailable": there is no such device, or this computer can't record it;
 * - "ended": it stopped and couldn't be started again.
 */
export type CaptureState = "waiting" | "recording" | "denied" | "unavailable" | "ended";

/** Where a capture delivers what it hears. */
export interface AudioSink {
  /**
   * Samples from one source, in the order captured: `MEETING_SAMPLE_RATE` mono, signed 16-bit.
   * `capturedAt` is when the last of them was captured, in ms since the epoch on the clock `now`
   * reads; without it they count as captured as they arrive. Microphone samples captured while
   * the User had it paused are dropped, however late they arrive.
   */
  audio(source: AudioSource, samples: Int16Array, capturedAt?: number): void;
  /** A source started, couldn't start, or stopped. */
  state(source: AudioSource, state: CaptureState): void;
}

/** One recording in progress, from `AudioCapture.start`. */
export interface CaptureSession {
  /**
   * Stops the microphone at its source, or starts it again; the computer's sound goes on. A
   * microphone that is off isn't open, so no samples come from it.
   */
  setMicrophone(on: boolean): void;
  /** Stops capturing. Resolves once the last samples have reached the sink. */
  stop(): Promise<void>;
}

/**
 * Records a Meeting's audio: the microphone, and the computer's own sound (the
 * other people in the Meeting) where the OS lets an app hear it. The desktop app
 * captures in a hidden window of its own (src/main/meetings, ADR-0015); tests
 * pass a fake that makes a tone or silence. The core keeps the recording's
 * state and writes what comes in to disk.
 */
export interface AudioCapture {
  /** Whether this computer can record its own sound at all: not on Linux, for now. */
  readonly systemAudio: boolean;
  /**
   * Starts capturing the microphone, and the computer's sound when
   * `systemAudio` is true. Never throws: each source's state reaches the sink,
   * including a source that can't start.
   */
  start(request: { systemAudio: boolean }, sink: AudioSink): CaptureSession;
  /** Opens the system's settings where the User allows IncarnaMind to record this source. */
  openSettings(source: AudioSource): Promise<void>;
}

/**
 * Tells which call apps are using the microphone (#208), as the system says, and nothing else:
 * no audio, no window titles, no browser tabs. The desktop app asks Core Audio on macOS, the
 * per-app microphone record Windows keeps, and PulseAudio's recording streams on Linux.
 */
export interface CallWatcher {
  /** Whether a known microphone release can start the countdown to stop recording. */
  endRecordingOnRelease?: boolean;
  /**
   * Why calls can't be noticed with this copy, when the host knows before watching (this build has
   * no watcher program, the computer has no `pactl`). `watch` says it too.
   */
  problem?: CallWatchProblem;
  /**
   * Starts watching: `apps` gets the ids of the call apps using the microphone now
   * (src/shared/meetingApps.ts), then again each time that changes; `problem` once this computer
   * can't tell. A watcher that stopped says nothing until it runs again: no apps is never what it
   * means. `exact` is false where the system can't say when one app lets go of the microphone
   * (macOS 12 and 13), so an app missing then may still be in its call. Returns what stops watching.
   */
  watch(listener: {
    apps(ids: readonly string[], exact: boolean): void;
    problem(problem: CallWatchProblem): void;
  }): () => void;
}

/**
 * Whether the system opens IncarnaMind when the User logs in (#189): macOS's and Windows's login
 * items, a Linux desktop's autostart entry.
 */
export interface LoginItem {
  get(): OpenAtLogin;
  set(on: boolean): OpenAtLogin;
  /** Opens the system's settings where the User approves IncarnaMind opening at login. */
  openSettings(): Promise<void>;
}

export { SCREEN_THUMBNAIL_WIDTH };

/** A frame of the shared window, in grey for reading and in colour for a Question or Citation. */
export interface ScreenFrame {
  picture: PagePicture;
  /** Retained in memory for a picture request or a Citation card, encoded on demand. */
  image: { bytes: number; jpeg(): Uint8Array } | null;
}

/** Where a shared window's capture delivers what it sees. */
export interface ScreenSink {
  /** About once a second: the window, drawn small, in grey (`SCREEN_THUMBNAIL_WIDTH` wide). */
  sample(thumbnail: PagePicture): void;
  /** It stopped by itself: the window closed, or its sharing was stopped from outside. */
  ended(): void;
}

/** One shared window being captured, from `ScreenCapture.start`. */
export interface ScreenSession {
  /** The window's name, as the system gives it ("Zoom Meeting"). */
  readonly name: string;
  /** The window as it is now, at full size. Rejects once the capture has ended. */
  grab(keepImage: boolean): Promise<ScreenFrame>;
  /** Stops capturing. Nothing of the window is kept. */
  stop(): void;
}

/** Why a window couldn't be captured (see `ScreenCapture.start`). */
export class ScreenCaptureError extends Error {
  override name = "ScreenCaptureError";
  readonly reason: "whole-screen" | "denied" | "closed";
  constructor(reason: "whole-screen" | "denied" | "closed", message: string) {
    super(message);
    this.reason = reason;
  }
}

/**
 * Whether IncarnaMind may capture a window: on macOS, the Screen Recording
 * permission, which macOS asks for the first time the windows are listed
 * ("not-asked" until then). Elsewhere always "granted".
 */
export type ScreenPermission = "granted" | "not-asked" | "denied";

/**
 * Captures one window the User chose during a Meeting, video only, to read
 * its text (ADR-0031). The desktop app captures in the meeting capture window
 * (src/main/meetings), from the windows IncarnaMind's own picker lists; tests
 * pass a fake that shows what they script. Frames stay in memory.
 */
export interface ScreenCapture {
  permission(): ScreenPermission;
  /**
   * The windows IncarnaMind's picker offers: never IncarnaMind's own, never a
   * whole screen. On macOS the first call asks for the permission. Rejects
   * with `ScreenCaptureError` "denied" when it isn't given.
   */
  windows(): Promise<ShareableWindow[]>;
  /**
   * Starts capturing a window from `windows()`. Rejects with
   * `ScreenCaptureError` when it can't be captured, or is a whole screen.
   */
  start(
    window: Pick<ShareableWindow, "id" | "name">,
    sink: ScreenSink,
    signal: AbortSignal,
  ): Promise<ScreenSession>;
}

/**
 * Draws a cited page with the Document viewer's view for its kind, off
 * screen, so it can be saved (#133): every kind but PDF, whose pages the core
 * draws itself. Rejects when the page can't be drawn, and when `signal` aborts.
 */
export type CapturePage = (request: PageCaptureRequest, signal: AbortSignal) => Promise<DrawnPage>;

/**
 * A speech-to-text engine's downloaded files, as the core hands them to a
 * `Transcriber` (#136). Engine-neutral: each engine names its own files.
 */
export interface TranscriptionModelFiles {
  /** Which engine reads them: "qwen3-asr" (sherpa-onnx); a second engine comes with #137. */
  engine: string;
  /** The engine's files by what they are ("encoder", "decoder", "tokenizer"…), absolute paths. */
  files: Readonly<Record<string, string>>;
  /** Silero VAD, which finds where speech starts and ends: an absolute path. */
  vad: string;
  /** How many threads decoding may use. */
  threads: number;
  /**
   * The streaming model that reads the live words as they are said (#2662), when there is one:
   * which kind it is, and its files by what they are, absolute paths.
   */
  live?: { engine: string; files: Readonly<Record<string, string>> };
}

/**
 * Speech a `Transcriber` found in a stream and decoded. While the speaker
 * goes on, its words so far are partial: read as they are said by a
 * streaming model (#2662), or the speech so far decoded again every few
 * seconds. Once they pause, the whole of it is decoded (final).
 */
export interface SpeechSegment {
  stream: string;
  /**
   * From 1 in its stream: a partial and the final text of the same speech share it. A partial
   * that goes on into the speech after, before its final text came, has its first speech's id.
   */
  id: number;
  /** Where it starts and ends, in ms of its stream's audio. */
  startMs: number;
  endMs: number;
  text: string;
  final: boolean;
  /** How long decoding it took, in ms: what tells whether this computer keeps up. */
  decodeMs: number;
  /** The engine couldn't decode it: a final with no text. */
  failed?: true;
  /** Who said it, as the engine tells speakers apart within the stream ("1", "2"): Soniox does. */
  speaker?: string;
  /**
   * Its words and when each started, in ms of its stream's audio, where the service says
   * (#138): a final segment's, in order. The text may write them otherwise (spaces, case).
   */
  words?: { text: string; ms: number }[];
  /** Word times came from a separate streaming reading of the same audio. */
  draftWordTimes?: true;
}

/**
 * A stream's audio sent to a cloud transcription service instead (#141, #866), with the User's
 * key. OpenAI's live model needs our own voice activity detection: `vad` is Silero's file. Qwen's
 * address is the host of the key's region: a key works in no other. Deepgram's is the server the
 * User gave (Deepgram's own, Cloudflare Workers AI or their own server); its key may be empty
 * for their own server. Gladia is told the languages the User speaks that it transcribes, as its
 * language detection needs a short list. `words`: the meeting's words to know, as the service's
 * own field takes them (#1031), sent with the session's setup; none when the User hasn't allowed
 * them, or the meeting has none.
 */
export type CloudStream = { words: string[] } & (
  | { service: "openai"; model: string; apiKey: string; vad: string }
  | { service: "soniox"; model: string; apiKey: string }
  | { service: "qwen"; model: string; apiKey: string; url: string }
  | { service: "deepgram"; model: string; apiKey: string; url: string }
  | { service: "assemblyai"; model: string; apiKey: string }
  | { service: "gemini"; model: string; apiKey: string }
  | { service: "elevenlabs"; model: string; apiKey: string }
  | { service: "speechmatics"; model: string; apiKey: string }
  | { service: "gladia"; model: string; apiKey: string; languages: string[] }
  | { service: "xai"; model: string; apiKey: string }
);

/**
 * Why a cloud stream ended before it was finished: the connection was lost ("dropped"), the
 * service refused the key (Qwen: one made in the other region too), or the account has no credit
 * left ("credit").
 */
export type CloudLoss = "dropped" | "refused" | "credit";

/**
 * Turns speech into text off the core's thread (#136): the desktop app runs
 * the engine and Silero VAD in an Electron utility process
 * (src/main/transcriber.ts); tests pass a fake. Audio comes as streams: a
 * Meeting's live audio while it records, and stretches read back from its
 * files to catch up. Each stream's audio is decoded in order, one stretch of
 * speech at a time.
 */
export interface Transcriber {
  /** Starts the engine with these files, if it isn't running them already. Rejects if it can't start. */
  load(model: TranscriptionModelFiles): Promise<void>;
  /**
   * The words a stream's speech may hold (the names in the call, #1031), told to an engine on this
   * computer that can lean towards them, before the stream's audio. A cloud stream isn't told.
   */
  words(stream: string, words: readonly string[]): void;
  /** Audio for a stream, `MEETING_SAMPLE_RATE` mono, signed 16-bit, in order. */
  push(stream: string, samples: Int16Array): void;
  /**
   * No more audio comes for the stream: the speech it ends with is decoded.
   * Resolves once its last segment has been reported; rejects if the engine stops first.
   */
  finish(stream: string): Promise<void>;
  /** Forgets a stream, and its audio not yet decoded. */
  drop(stream: string): void;
  /**
   * Forgets cloud streams the User said no to: their audio not sent yet is thrown away, ahead of
   * anything else, and their sockets close. Resolves once that is confirmed; an engine that
   * doesn't confirm in time is stopped, so it sends nothing more. Never rejects.
   */
  dropCloud(streams: readonly string[]): Promise<void>;
  /**
   * The stream's audio goes to a cloud service from now on, before any is pushed. If it can't,
   * or the connection is lost, the listeners hear `lost` and the stream is gone.
   */
  open(stream: string, cloud: CloudStream): void;
  /** Hears every segment, and how far each stream is done: all its audio up to `doneMs` has given its final text. */
  listen(listener: TranscriberListener): void;
  /** Stops the engine and frees its memory: what it is still asked rejects. Loading again starts it afresh. */
  close(): void;
}

export interface TranscriberListener {
  segment(segment: SpeechSegment): void;
  /**
   * `heardMs`: how far a cloud service has answered for (see `CloudStreamReport`), or this
   * computer's engine has heard with only its queued readings owed (see `SpeechReport`); `doneMs`
   * when absent.
   */
  progress(stream: string, doneMs: number, heardMs?: number): void;
  /** A stretch of a stream couldn't be decoded: it has no text, and the stream goes on. */
  failed(stream: string, message: string): void;
  /** The engine stopped by itself (it crashed, or ran out of memory): its streams are gone. */
  stopped(reason: string): void;
  /**
   * The engine let its models go after a long idle (#2673): its streams are gone, and the next
   * audio loads it again. Nothing failed.
   */
  unloaded(): void;
  /** The transcriber moved a stream to another engine, for the stream's audio from now on. */
  switched(change: EngineSwitch): void;
  /** A cloud stream ended before it was finished (see `CloudLoss`): its audio not yet transcribed is lost. */
  lost(stream: string, loss: CloudLoss, code?: number): void;
  /**
   * A cloud stream's connection is ready for audio. The core holds the stream's audio until
   * then, so what the User stops before it opens never leaves the core.
   */
  opened(stream: string): void;
}

export interface EngineSwitch {
  stream: string;
  from: TranscriptionEngine;
  to: TranscriptionEngine;
  reason: EngineSwitchReason;
}

/** The speaker models' downloaded files (#138), absolute paths, as the core hands them to a `SpeakerSeparator`. */
export interface SpeakerModelFiles {
  /** Finds where each voice speaks: pyannote's segmentation model. */
  segmentation: string;
  /** Tells voices apart: a speaker embedding model. */
  embedding: string;
  threads: number;
}

/** Where one voice speaks, in the Meeting's time. Voices are numbered from 0 in the order first heard. */
export interface VoiceTurn {
  startMs: number;
  endMs: number;
  voice: number;
}

export interface RoomSpeakerReviewer {
  downloadBytes(): number;
  separate(meetingId: string, recording: Blob, signal: AbortSignal): Promise<VoiceTurn[]>;
}

/**
 * Tells the voices in one source's recording apart after the call (#138), off the core's
 * thread and at low priority: the desktop app runs it in a utility process of its own
 * (src/main/speakerSeparator.ts); tests pass a fake. `parts` are the source's WAV files
 * (16-bit PCM, mono, `MEETING_SAMPLE_RATE`), each with where it starts in the Meeting's time.
 * `spans`, when given, are the separated side's Transcript line ranges in the Meeting's time so
 * the pass can classify speech the segmentation model missed. Rejects if the models can't load
 * or the audio can't be read.
 */
export interface SpeakerSeparator {
  separate(request: {
    parts: readonly { path: string; offsetMs: number }[];
    model: SpeakerModelFiles;
    spans?: readonly { startMs: number; endMs: number }[];
  }): Promise<VoiceTurn[]>;
}

/**
 * Draws an SVG document as a PNG, for a picture in an export (a chart in a
 * Word file, #436) and for an SVG picture an outside agent puts in a Note
 * (#3413). The desktop app draws it in a hidden window that loads nothing
 * from the network (src/main/pictures.ts); tests pass a fake.
 */
export interface Pictures {
  /** The SVG drawn at its own size in pixels (its `width` and `height`), as PNG bytes. */
  png(svg: string): Promise<Uint8Array>;
}

/**
 * Runs Analyses (ADR-0023): code a model wrote, over inputs cited from the
 * User's Documents, in a sandbox with no files and no network. The desktop
 * app runs Python in a hidden, sandboxed window (src/main/analysis.ts); tests
 * pass a fake (./analysis/fake). Each job names its language, so a second
 * one can run behind the same port.
 */
export interface AnalysisRuntime {
  /** The languages it runs, each with what it runs them with; none when it can't run on this computer. */
  readonly languages: readonly AnalysisVersions[];
  /** Why no language can run, so its problem keeps the right remedy. */
  readonly unavailable?: Extract<AnalysisEnd, { kind: "unavailable" }>;
  /**
   * Runs a job in a namespace of its own, with the same seeds and no clock,
   * to its end, its time limit or `signal`, one job at a time. Never rejects:
   * a failure is how the result ends (an error in the code, timed out,
   * stopped, out of memory, or unavailable).
   */
  run(job: AnalysisJob, signal: AbortSignal): Promise<AnalysisResult>;
  /** Stops what is running and frees the interpreter's memory; the next run starts another. */
  close(): void;
}

/**
 * Whether IncarnaMind may read the Mac's calendars (#190): allowed, refused in System Settings,
 * held back by the Mac's administrator, or not asked yet.
 */
export type SystemCalendarAccess = "allowed" | "denied" | "restricted" | "not-asked";

/** A calendar in the Mac's Calendar app. */
export interface SystemCalendarInfo {
  id: string;
  title: string;
  /** The account it is in there: "iCloud", "Exchange", a CalDAV server's name. */
  source: string;
  /** Subscribed and birthday calendars aren't the User's Meetings, and don't count by default. */
  kind: "local" | "caldav" | "exchange" | "subscription" | "birthday" | "other";
}

/** A person on an event of the Mac's calendar. */
export interface SystemCalendarPerson {
  name: string | null;
  email: string | null;
  /** The Mac's own User. */
  self: boolean;
  status: "accepted" | "declined" | "tentative" | "pending" | "unknown";
}

/** An event of the Mac's calendar, one occurrence of a recurring one. */
export interface SystemCalendarEvent {
  calendarId: string;
  /** The system's id of the event, the same for every occurrence of a recurring one. */
  id: string;
  /** The invite's own id (its iCalendar UID), the same in every calendar that holds it. */
  externalId: string | null;
  /** When this occurrence was meant to start (ISO 8601), for a recurring one; null otherwise. */
  occurrence: string | null;
  title: string;
  /** ISO 8601. */
  start: string;
  end: string;
  allDay: boolean;
  status: "confirmed" | "tentative" | "cancelled" | "none";
  attendees: SystemCalendarPerson[];
  organizer: SystemCalendarPerson | null;
  url: string | null;
  location: string | null;
  notes: string | null;
}

/**
 * The Mac's own calendars, read through the system's calendar API (#190): those of the iCloud,
 * Exchange and CalDAV accounts added to Calendar. Read only. The desktop app runs a small helper
 * of its own; absent where there is none (Windows, Linux).
 */
export interface SystemCalendar {
  /** Whether IncarnaMind may read them. Never asks the User. */
  access(): Promise<SystemCalendarAccess>;
  /** Asks the system for access, which asks the User once; resolves with what they chose. */
  requestAccess(): Promise<SystemCalendarAccess>;
  calendars(): Promise<SystemCalendarInfo[]>;
  /** The events of `calendarIds` that overlap `from` to `to` (ISO 8601). */
  events(input: {
    from: string;
    to: string;
    calendarIds: readonly string[];
  }): Promise<SystemCalendarEvent[]>;
  /** Opens System Settings at Privacy & Security › Calendars. */
  openSettings(): Promise<void>;
}

/**
 * A calendar service's OAuth client and addresses (#190, #209). The client IDs come from the
 * build; a copy built without them doesn't offer the service.
 */
export interface CalendarServiceConfig {
  clientId: string;
  /**
   * Google's client secret for an installed app, which its token endpoint asks for with PKCE too.
   * Google doesn't treat it as confidential in an installed app; it comes from the build, never
   * the repository, and is never logged. Microsoft's public client has none.
   */
  clientSecret?: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** Where a token is revoked at disconnect, where the service has such an address. */
  revokeUrl?: string;
  /** The calendar API's base, e.g. "https://www.googleapis.com/calendar/v3". */
  apiBaseUrl: string;
  /** Where the account's name is read (Microsoft's /me); absent where the calendars name it. */
  accountUrl?: string;
}

export interface CoreAdapters {
  paths: Paths;
  /**
   * This build's identity, which changes whenever its code may: what the core works out of a Note
   * and keeps (what frames its results, for Home's row, #3986) stands only for the build that
   * worked it out, since another may read the Note otherwise.
   */
  build: string;
  /** The OS's preferred languages, most preferred first, as BCP 47 tags such as "zh-Hans-CN". */
  systemLanguages(): readonly string[];
  /**
   * The OS's region, as an ISO 3166 country code such as "GB" ("" when it doesn't say), for what
   * goes by country rather than by language, such as the paper a PDF is printed on. Absent, or
   * "": the region of the most preferred system language.
   */
  systemRegion?(): string;
  /**
   * The name the computer knows the User by, which their edits go under as
   * tracked changes in a Word file until they choose another (#107): their
   * full name where the OS keeps one. Absent: the account's name.
   */
  systemUserName?(): string;
  keychain: Keychain;
  browser: Browser;
  /**
   * Opens Documents' files in other apps and shows them in the file manager.
   * Absent (tests that don't need it): both are refused.
   */
  shell?: FileShell;
  /** Absent (tests that aren't about Canvases): an agent can't publish one (#3406). */
  canvasFiles?: CanvasFiles;
  /** Absent: no agent's Skill is written, brought up to date or removed (#3430). */
  agentSkillFiles?: AgentSkillFiles;
  /** Absent (tests that aren't about it): there is none to show. */
  modelRuntimeFolder?: ModelRuntimeFolder;
  /** Absent (tests): it is never installed, so it can't be opened. */
  ollamaApp?: OllamaApp;
  /** How long Open Ollama waits for Ollama to answer, in ms (default 20 s). */
  ollamaStartTimeoutMs?: number;
  /** Prints PDF exports. Absent (tests that don't export PDFs): a PDF export is refused. */
  printer?: Printer;
  /** Keeps web pages as they look. Absent (tests that aren't about it): none is kept. */
  pageLook?: PageLook;
  /**
   * Draws a chart's picture for a Word export. Absent (tests that don't need
   * it): a chart goes into Word as the table of its values instead.
   */
  pictures?: Pictures;
  /** How Linked folders are watched (see `LinkedFolderOptions`). */
  linkedFolders?: LinkedFolderOptions;
  /** File-system operations for editing a deck by hand (#149). Defaults to Node's fs. */
  deckFiles?: Partial<DeckFiles>;
  /**
   * How web pages are fetched (#261): through the public-internet fetcher by
   * default, within 20 seconds and 10 MB. `fetch` stands another in for a
   * test; tests shorten the limits.
   */
  webPages?: { fetch?: PageFetch; limits?: FetchLimits; pictureLimits?: PictureLimits };
  /**
   * How the fetcher a saved page and web search use resolves host names and
   * makes its connections (#128): the system's resolver and undici's by
   * default. Tests stand a local server in for the web; the fetcher's guard
   * still decides.
   */
  web?: PublicFetchOptions;
  processes: ProcessLauncher;
  /**
   * Runs the programs Tools start, such as Skill scripts (see `Executor`).
   * Defaults to the local one at sandbox level "none", starting them through
   * `processes`, with working folders in `paths.tempDir`. The desktop app
   * passes the OS sandbox's where it can start.
   */
  executor?: Executor;
  /** What Skill scripts run with (see `ScriptRuntimes`); the defaults suit the desktop app. */
  scriptRuntimes?: ScriptRuntimes;
  /**
   * Runs `run_code` (ADR-0025), on an `executor` at level "os" only: the host copies the
   * Documents, runs the code with IncarnaMind's own Python or bash, and reads back what it left.
   * Absent: no Answer is offered `run_code`.
   */
  codeRuntime?: CodeHost;
  /**
   * Facts laid over every source's for a model, `provider` as the catalog names it: a test's, to
   * turn a Tool on or off for a model whatever the catalog says (`codeTool: false`). The app passes
   * none.
   */
  modelFacts?(provider: string, modelId: string): ModelFactsLayer | undefined;
  /**
   * Why the OS sandbox can't start on this computer, when it can't and the User can fix it:
   * Linux without bubblewrap, socat or ripgrep, or one that doesn't let apps start a sandbox.
   * Settings says so, with how to fix it; absent: it starts, or there is none to start (Windows).
   */
  sandboxProblem?: SandboxProblem;
  /**
   * Outside agents (#351): how an agent starts the shim that reaches this app
   * (the desktop app's own binary, run as Node, with its shim script), where
   * the shim's socket is (by default in the data folder, see
   * src/core/agents/socket.ts), and the version the server names itself with.
   */
  agents?: {
    /**
     * Whether connecting agents is offered at all (the desktop app's
     * `SHOW_AGENT_CONNECTION`). Not offered, the socket never listens and
     * Privacy lists no agents, whatever an earlier build saved. Defaults to offered.
     */
    offered?: boolean;
    launcher?: AgentLauncher;
    socketPath?: string;
    /** Private per-user runtime directory from the host (e.g. $XDG_RUNTIME_DIR on Linux). */
    runtimeDir?: string;
    version?: string;
    /** The shim's script, built (`out/main/agentShim.js`): Claude's install file carries a copy. */
    shimScript?: string;
    /**
     * Where apps are installed, to tell which agents are on this computer: macOS's Applications
     * folders, Windows' program folders, Linux's folders of launchers. Defaults, on macOS, to the
     * Applications folders.
     */
    applications?: readonly string[];
    /**
     * The folders on the PATH a terminal of the User's has, where agents' commands are. None when
     * not given.
     */
    commandFolders?(): Promise<readonly string[]>;
    /** Opens a link in an agent's app: Cursor's install link, or one with a request typed (#3373). */
    openLink?(url: string): Promise<void>;
    /** Reaches a mounted editable Note editor in the host window for lossless agent writes (#3839). */
    openNoteEditor?: OpenNoteEditor;
    /** Awaited once an admitted Tool call starts, before it runs; tests hold a call open here. */
    beforeCall?(tool: AgentToolName, summary: string): Promise<void> | void;
  };
  /** Runs the built-in embedding model (see `Embedder`). */
  embedder: Embedder;
  /**
   * Where the built-in embedding model's files come from. Defaults to the
   * pinned Hugging Face revision; tests point it at a local server, or give no
   * files for a fake embedder that needs none.
   */
  embeddingModelSource?: EmbeddingModelSource;
  /** Runs the built-in reranking model (see `CrossEncoder`), when the User turns it on. */
  crossEncoder: CrossEncoder;
  /**
   * Reads scanned pages with the built-in text recognition model (#397).
   * Absent (tests that don't need it): a PDF's scanned pages are left with
   * the little text they have.
   */
  textRecognizer?: TextRecognizer;
  /**
   * This computer's own decoder for a picture the engine that draws pictures
   * can't read (a HEIC, #1937), as a PNG (#762). Absent: such a picture
   * can't be read here. Tests pass a stand-in.
   */
  decodePicture?(bytes: Uint8Array): Promise<Uint8Array | null>;
  /** Converts old Office and WPS files with the User's own LibreOffice (#762). Absent: none is here. */
  officeConverter?: OfficeConverter;
  /**
   * Where the text recognition model's files come from. Defaults to the
   * pinned Hugging Face revisions; tests give no files for a fake that needs none.
   */
  textRecognitionModelSource?: EmbeddingModelSource;
  /**
   * How many scans are read at once (#1502): what the computer can bear, as the host works it
   * out with `scansAtOnce` (src/core/documents/processor.ts). Absent: one.
   */
  scansAtOnce?: number;
  /**
   * Test-only (#3906): Documents wait to be read until this settles, as they wait while a meeting
   * is recorded, so a smoke test can press Check while the Documents are still being read.
   */
  readingHeldUntil?: Promise<void>;
  /**
   * Where the built-in reranking model's files come from. Defaults to the
   * pinned Hugging Face revision; tests give no files for a fake that needs none.
   */
  rerankingModelSource?: EmbeddingModelSource;
  /**
   * How the built-in models' files are fetched from their sources (#1578). The desktop app's
   * `fetch` follows the system proxy, and `proxy` says what it is for Hugging Face, so a change
   * runs the sources' probe again. Defaults to Node's `fetch` and the copies the app ships with;
   * tests give their own copies, a shorter stall, and a `fetch` that reaches no real host.
   */
  modelDownloads?: {
    fetch?: typeof fetch;
    proxy?(): Promise<string>;
    copies?: ModelCopies;
    stallMs?: number;
  };
  /** Defaults to the system clock. Tests may pass a fake one. */
  now?: () => Date;
  /**
   * Builds chat models from provider settings. Defaults to the AI SDK
   * providers; tests pass AI SDK mock models.
   */
  createChatModel?: ChatModelFactory;
  /**
   * Looks up models in Ollama (`/api/tags`, `/api/show`) for the settings
   * their requests carry and how they cite. Defaults to asking Ollama, with
   * this computer's memory; tests pass a stub.
   */
  ollamaModels?: OllamaModels;
  /** Looks for the servers of the presets on this computer. Tests pass a stand-in, so none is asked. */
  localServers?: LocalServers;
  /**
   * Where Ollama is for the Tagging setting's Automatic when no Ollama
   * provider is saved. Defaults to OLLAMA_HOST, else 127.0.0.1:11434.
   */
  ollamaUrl?: string;
  /**
   * Which models Ollama has installed at an address, for Automatic tagging's
   * local decision models. Defaults to asking Ollama (`/api/tags`);
   * tests, and the smoke tests' scripted model, give their own, so nothing
   * reaches an Ollama that happens to run on the computer.
   */
  localModels?(baseUrl: string): Promise<readonly string[]>;
  /**
   * Where the ChatGPT plan provider signs in and sends Questions. Defaults to
   * OpenAI's servers; tests point it at a local fake authorization server and API.
   */
  chatGptPlan?: Partial<ChatGptPlanEndpoints>;
  /** In place of this build's Claude account profile: tests point it at a local fake. */
  claudeAccount?: AnthropicOAuthConfig;
  /**
   * The Copilot route's ways to sign in, in place of the ones this build has
   * (./providers/copilot/config); tests point them at a local fake of GitHub.
   */
  copilotProfiles?: Partial<Record<CopilotProfileId, CopilotProfile>>;
  /**
   * Where the ChatGPT sign-in is kept instead of `keychain`: a store that
   * several data folders on this computer share, and a lock file that keeps
   * their token refreshes apart. Only a development or test build passes one
   * (a ChatGPT test profile, see docs/agents/checks.md); release builds never do.
   */
  chatGptStore?: { keychain: Keychain; lockFile: string };
  /**
   * How long a remote Connector's browser sign-in waits for the User.
   * Defaults to five minutes; tests shorten it.
   */
  connectorSignInTimeoutMs?: number;
  connectorFetch?: typeof fetch;
  /**
   * Timings tests shorten: how long after a new version of a Document its
   * Folder's Minds are watched for contradictions (#112, 30 seconds), and how
   * long a check of one claim may take, in every flow (3 minutes), as the sort
   * of a write's claims may too (`sortTimeLimit`, which tests end themselves).
   */
  contradictionWatch?: {
    delayMs?: number;
    claimTimeLimitMs?: number;
    sortTimeLimit?: () => AbortSignal;
  };
  /**
   * How long a request at a Note's foot may hear nothing from the User's AI before its line says
   * it is still waiting for it (#3677). Defaults to 30 seconds; tests shorten it.
   */
  ownAiQuietMs?: number;
  /**
   * How often windows hear working updates of a Note's conversation at most. Defaults to 200 ms;
   * tests shorten it.
   */
  ownAiTellMs?: number;
  /**
   * How long a Note's check on the User's own AI may take, all its runs side by side together
   * (#3946). Defaults to 15 minutes, as long as one run may; tests shorten it.
   */
  ownAiCheckMs?: number;
  /**
   * The Connectors directory's entries, in its JSON form, in place of the
   * list that ships with the app; tests point an entry at a local stand-in.
   */
  connectorDirectory?: unknown;
  /**
   * Where the Connectors search asks the MCP Registry. Defaults to the
   * official one; tests point it at a local stand-in. Consent is still the Registry's.
   */
  connectorRegistryUrl?: string;
  /**
   * Where requests to TypeSafe's hosted Jev go. Defaults to
   * https://api.typesafe.ai; tests point it at a local fake server. Consent
   * still treats them as going to TypeSafe.
   */
  jevHostedUrl?: string;
  /** Where each decision model host's requests go (#1907). Defaults to the hosts'; tests use a local fake. */
  decisionOrigins?: Partial<Record<DecisionHost, string>>;
  /**
   * Whether a measured decision model reads a check's sentences first for a User who hasn't said,
   * where the check's AI model already runs on its host's service (#3118). Defaults to what ships;
   * tests and the gate's runs set it.
   */
  decisionReadsByDefault?: boolean;
  /**
   * Whether a fresh profile opens on the first run's setup (#3296). Left out: it does. A test
   * build says no unless a test asks for it, so the specs that need the example made at once get it.
   */
  setupOnFirstRun?: boolean;
  /**
   * Where Look up (#286) and checking references ask Crossref's,
   * arXiv's and OpenAlex's APIs. Defaults to theirs; tests point them at a
   * local fake server. Consent still treats the requests as going to each.
   */
  referenceLookup?: { crossref?: string; arxiv?: string; openalex?: string };
  /**
   * Where Find sources (#296) asks each Source provider, by its id
   * ("openalex", "arxiv", "pubmed", "crossref", "openfda", "dailymed", "clinicaltrials", "ecfr", "govinfo"). Defaults to the real
   * services; tests point them at a local stand-in. Consent still treats the
   * requests as going to each provider.
   */
  sourceProviders?: SourceProviderUrls;
  /**
   * How the core keeps requests to one service apart in time (arXiv's three
   * seconds, NCBI's three a second, a provider's rate limit waited out): the
   * real clock, unless a test passes one it moves itself.
   */
  paceTimers?: PaceTimers;
  /**
   * Turns Question context into a streamed Answer. Defaults to the AI SDK
   * engine; an alternative agent layer plugs in here.
   */
  answerEngine?: AnswerEngine;
  /**
   * Runs the Tool-calling loop of each Run, such as an Answer's (see
   * `RunEngine`). Defaults to the one on AI SDK 7; another loop library
   * plugs in here, and must pass the same contract suite.
   */
  runEngine?: RunEngine;
  /**
   * Shows a Task's system notification (#126) when the User isn't looking
   * at its Mind. Absent: Tasks notify nobody.
   */
  notifications?: SystemNotifications;
  /** Which call apps use the microphone, for the offers to take notes (#208). Absent: no offers. */
  callWatcher?: CallWatcher;
  /** Opening at login (#189). Absent: Settings doesn't offer it. */
  loginItem?: LoginItem;
  /** Kinds of Task the host adds to the core's own (`Core.startTask`): a test build's scripted one. */
  taskKinds?: readonly TaskKind[];
  /**
   * Builds embedding models for the providers the User can choose instead of
   * the built-in model. Defaults to the AI SDK providers; tests pass AI SDK
   * mock models.
   */
  createEmbeddingModel?: EmbeddingModelFactory;
  /**
   * Builds Cohere and Voyage reranking models. Defaults to the AI SDK
   * providers; tests pass AI SDK mock models.
   */
  createRerankingModel?: RerankingModelFactory;
  /**
   * Reorders the document-search Tool's hybrid hits before they are grouped,
   * replacing the rerank the User sets up, built in or with a Cohere or
   * Voyage key (an alternative search layer plugs in here). None by default.
   */
  reranker?: Reranker;
  /**
   * Which models take the faster Answer paths, instead of the lists beside the catalog
   * (../providers/catalog/answerPaths). Only tests and the evaluation pass one.
   */
  answerPaths?: AnswerPathsOverride;
  /**
   * Which written sentences take the check's fast paths, instead of the list beside the catalog
   * (../providers/catalog/checkPaths). Only tests and the evaluation pass one.
   */
  checkPaths?: CheckPathsOverride;
  /**
   * Whether a call's notes start once its words are final, while its speakers are told apart
   * (#2773), instead of after them; unset, they do. Only tests and the evaluation pass one.
   */
  notesBeforeSpeakers?: () => boolean | undefined;
  /**
   * Whether call help's own form may be judged the model's working, as before #2778; unset, it
   * isn't. Only tests and the evaluation pass one.
   */
  helpFormJudged?: () => boolean | undefined;
  /**
   * Whether an Answer's found quotes show as the model gave them, and `cite` says nothing of two
   * records with one quote, as before #2739; unset, they show their whole sentences. Only tests and
   * the evaluation pass one.
   */
  quotesAsGiven?: () => boolean | undefined;
  /**
   * Whether an earlier call's Transcript is sent and shown as before #3005, unmarked; only tests
   * and the evaluation pass one.
   */
  callsUnmarked?: () => boolean | undefined;
  /**
   * Whether a Meeting's notes are asked for with the Transcript's Passages as they overlap, a
   * line two Passages hold sent twice, as before #3151; only the evaluation passes one.
   */
  notesLinesRepeated?: () => boolean | undefined;
  /**
   * Tunes and watches the search Tool for Answers' searches (reranking depth,
   * Passages handed, a callback with each search's timings). Only the
   * evaluation passes one.
   */
  answerSearch?: AnswerSearchTuning;
  /**
   * Sends crash reports once the User opts in (see `CrashReporter`). Absent
   * when this copy can't send any: Settings then doesn't offer them.
   */
  crashReporter?: CrashReporter;
  /**
   * Sends usage data while the User agrees (see `UsageDataSender`). Absent
   * when this copy can't send any: nothing is sent or asked, and Settings
   * says IncarnaMind collects no usage data.
   */
  usageData?: UsageDataSender;
  /**
   * Records Meetings (see `AudioCapture`). Absent (tests that aren't about
   * Meetings): Meetings can't start.
   */
  audioCapture?: AudioCapture;
  /**
   * Captures the window the User shares during a Meeting (see
   * `ScreenCapture`). Absent: the meeting bar doesn't offer to read one.
   */
  screenCapture?: ScreenCapture;
  /**
   * Runs Analyses (see `AnalysisRuntime`). Absent (tests that aren't about
   * them, a host with no sandbox): Analyses can't run.
   */
  analysisRuntime?: AnalysisRuntime;
  /**
   * Draws cited pages other than PDFs' (see `CapturePage`). The desktop app
   * draws them in a hidden window (src/main/citedPageCapture.ts). Absent
   * (tests that aren't about them): only PDFs' cited pages are saved.
   */
  capturePage?: CapturePage;
  /**
   * Transcribes Meetings on this computer (see `Transcriber`). Absent (tests
   * that aren't about transcripts): Meetings record without a Transcript.
   */
  transcriber?: Transcriber;
  /**
   * Tells a Meeting's speakers apart after the call (see `SpeakerSeparator`). Absent (tests
   * that aren't about it): lines keep the labels of where they came from.
   */
  speakerSeparator?: SpeakerSeparator;
  roomSpeakerReviewer?: RoomSpeakerReviewer;
  /**
   * Runs the User's own command-line AI for a check they pressed (ADR-0032, see `OwnAiRunner`).
   * Absent (a host that can't start programs, tests that aren't about it): a check asks by the link.
   */
  ownAi?: OwnAiRunner;
  /**
   * Downloads and runs Anthropic's official Claude Code installer on explicit User press (#3638).
   * Absent on hosts that cannot install local programs; nothing is downloaded without a press.
   */
  claudeCodeInstaller?: ClaudeCodeInstaller;
  summarizeWithMeetingAgent?(request: {
    purpose?: "candidate-review" | "call-help" | "meeting-brief";
    client: "claude-code" | "codex";
    /** App-authored instructions only; the client may put them in its trusted context. */
    instructions: string;
    prompt: string;
    signal: AbortSignal;
  }): Promise<string>;
  /** Where the speaker models are downloaded from. Defaults to the pinned Hugging Face revisions. */
  speakerModelSource?: { segmentation: EmbeddingModelSource; embedding: EmbeddingModelSource };
  /**
   * Where the speech-to-text model and Silero VAD are downloaded from.
   * Defaults to the pinned Hugging Face revisions; tests give no files for a
   * fake that needs none.
   */
  transcriptionModelSource?: {
    model: EmbeddingModelSource;
    vad: EmbeddingModelSource;
    live?: EmbeddingModelSource;
  };
  /**
   * Asks a cloud transcription service whether it takes a key of its own (#141), before it is
   * kept. The global `fetch` by default; tests answer without the network.
   */
  transcriptionKeyFetch?: typeof fetch;
  /** HTTP transport for a user-requested post-call speaker review. */
  transcriptionReviewFetch?: typeof fetch;
  /** The Mac's own calendars (#190). Absent: this copy offers none. */
  systemCalendar?: SystemCalendar;
  /**
   * Google Calendar's and Microsoft 365's OAuth clients and addresses (#190). A service left out
   * isn't offered.
   */
  calendarServices?: { google?: CalendarServiceConfig; microsoft?: CalendarServiceConfig };
  /** How the calendar services are reached: the global `fetch` by default; tests answer locally. */
  calendarFetch?: typeof fetch;
  /**
   * How often calendars are read while the app runs (5 minutes), and how long it waits after a
   * failure, doubling from the first to the last (1 to 30 minutes). Tests shorten them.
   */
  calendarSync?: { intervalMs?: number; retryMs?: readonly number[] };
  /** Where the core logs what happens (see `Logger`). None by default. */
  log?: Logger;
}

/** The command-line AIs IncarnaMind can start, from their definitions (`noteConversation`). */
export type OwnAiClient = NoteConversationClientId;

/**
 * Whether the agent's command is on this computer, as its login shell finds it: missing, older than
 * IncarnaMind needs, not signed in, ready, or unknown when it couldn't be started or didn't answer
 * in time; "unsupported": there, but not one IncarnaMind runs in the background as it is (Codex
 * too old, signed out or not answering), so the job goes by its link with nothing said. Read
 * without any model call.
 */
export type OwnAiStatus =
  | { kind: "ready" }
  | { kind: "missing" }
  | { kind: "signed-out" }
  | { kind: "too-old"; found: string; lowest: string }
  | { kind: "unknown" }
  | { kind: "unsupported" };

/** Why a run of the User's own AI ended before it finished. */
export type OwnAiFailure =
  | "signed-out"
  | "plan-limit"
  | "billing"
  | "timeout"
  | "isolation"
  /** A kept conversation Claude Code no longer has: its own sweep or the User removed it. */
  | "lost-conversation"
  /**
   * Claude Code got nowhere for as long as a run that still works never does: it sent nothing, or
   * only that it was alive or retrying.
   */
  | "stalled"
  /** Claude Code began compacting its conversation and didn't finish in time. */
  | "compaction"
  /**
   * Before anything reached the model, the agent turned out not to be one IncarnaMind can hold to
   * its Tools as it is (Codex's tool list wasn't the expected one): the job goes by its link.
   */
  | "unsupported"
  /**
   * This version of the agent runs Note conversations here, but does not run a sealed background
   * Check (e.g. an unverified Qwen Code version outside the verified built-in tool list; #4049).
   */
  | "check-unsupported"
  /**
   * Managed system settings on this computer cannot be verified as safe for a sealed background
   * Check, so this program runs Note conversations only here (#4049, ADR-0037).
   */
  | "managed-settings"
  /**
   * A workspace settings folder or file inside the conversation folder is a symlink or could not
   * be replaced safely, so the turn did not start (#4049).
   */
  | "unsafe-settings"
  /** The agent's stream showed something other than its words, its reasoning and the allowed Tools. */
  | "outside"
  /** A line of the agent's stream couldn't be read. */
  | "unreadable"
  /** The agent's service ended the request with an error it gave no category for. */
  | "service"
  /**
   * Before anything was sent, the agent didn't take what a Note's conversation needs of it (#3653):
   * Claude Code didn't register the hook that makes a write to its own instructions ask. An update
   * brings it.
   */
  | "update"
  /** OpenCode's inherited `OPENCODE_CONFIG_CONTENT` environment variable is not valid JSON (#3653). */
  | "bad-config"
  /** The agent printed more of one request than IncarnaMind keeps (#3955), and was stopped. */
  | "too-much"
  /**
   * The agent's own error said the request was more than its model holds at once, which sending
   * it again doesn't change (#3970).
   */
  | "too-long"
  /** Before anything was sent, a Note's conversation's folder couldn't be made (#3959). */
  | "folder"
  /**
   * Before anything was sent, what the data folder kept of a Note's conversation couldn't be
   * moved out of it, or not yet: its files are still there (#3959).
   */
  | "unmoved"
  /** The agent never finished loading IncarnaMind's Tools before the turn started (#3966). */
  | "tools-unavailable"
  /**
   * A path IncarnaMind hands the agent holds characters it can't take (#3966): sending again
   * doesn't help.
   */
  | "unusable-path"
  /** The command-line program is no longer installed on this computer. */
  | "missing"
  | "other";

/**
 * What a run is doing, as its stream says while it goes: the words it writes to the User (between
 * its Tool calls, or its reply as it comes), Tool call updates and reasoning as it arrives; and,
 * at most about once a second, that something came at all.
 * Between "compacting" and "compacted", Claude Code condenses its conversation, saying nothing.
 */
export type OwnAiProgress =
  | { kind: "heard" }
  | { kind: "compacting" }
  | { kind: "compacted" }
  | { kind: "said"; text: string }
  /** A call of IncarnaMind's server as it starts, receives input or ends. */
  | {
      kind: "tool";
      name: string;
      id?: string;
      input?: Record<string, unknown>;
      inputLength?: number;
      done?: true;
      failed?: true;
    }
  /**
   * The AI thinks. `text`: the summary of its thinking so far, in its own words, where the agent
   * gives one (#3677); "" as a new stretch of thinking begins.
   */
  | { kind: "thinking"; text?: string; id?: string; startedAt?: number; completedAt?: number }
  /** The paragraph a call of IncarnaMind's server writing into a Note is at, as it streams (#3677). */
  | { kind: "writing"; tool: string; text: string }
  /** Incremental `propose_changes` text streamed directly into the Note render layer (#4046). */
  | {
      kind: "draft";
      callId: string;
      mindId: string;
      version?: string;
      changes: readonly import("./api").OwnAiDraftChangeDelta[];
    }
  /** Ends a streamed draft whose call stopped before executing (#4046). */
  | { kind: "draftEnd"; callId: string }
  /** The Passage of the quote a call of IncarnaMind's server is writing, as it streams (#3677). */
  | { kind: "quoting"; passageId: string }
  /** The model the run answers on, as its start names it. */
  | { kind: "model"; model: string }
  /** The models the agent offers, as it answered `listModels` before the prompt went. */
  | { kind: "models"; models: OwnAiModel[] }
  /**
   * A step of a run with its own abilities (#3653), by the id its stream gives the call: begun,
   * ended, ended with an error, or asked about in a way IncarnaMind can't show, and so denied.
   */
  | {
      kind: "own";
      id: string;
      action: NoteAction;
      preview?: true;
      state: "going" | "done" | "failed" | "refused";
      output?: string;
      /** True when IncarnaMind's per-program exempt list treats this tool as reading nothing outside the conversation (#4050). */
      conversationOnly?: true;
    }
  /** The agent's own permission mode, as it names it at its start and as it changes. */
  | { kind: "mode"; mode: string }
  /** The agent refused to switch to `mode`, by its own code for why (#3765). */
  | { kind: "modeRefused"; mode: string; reason: string }
  /**
   * The agent took a request sent while the run goes, by the id it was sent with (#3765): what the
   * run does from now on is for that request.
   */
  | { kind: "taken"; id: string }
  /**
   * A request of the run ended before the last did (#3765), and the agent goes on to one it hasn't
   * taken yet; `run` resolves with the last.
   */
  | { kind: "answered"; end: OwnAiEnd }
  /**
   * The AI answered, and the run reads on while work it put in the background still runs (#3903):
   * `reply`, the request's words so far.
   */
  | { kind: "background"; reply: string }
  /**
   * A tool call, subagent, or item outside IncarnaMind's own Tools that didn't map to a shown
   * `own` step (#4050): marks the conversation's read set unknown without altering its step list.
   */
  | { kind: "outside" };

/** Details reported by the User's own AI when a plan or API key hits its usage limit. */
export interface OwnAiLimit {
  kind?: "plan" | "key";
  /** ISO 8601 UTC timestamp when the limit resets, if the program gave one. */
  resetsAt?: string;
}

/** How a run of the User's own AI ended, or one of its requests before the last (#3765). */
export type OwnAiEnd =
  | {
      kind: "finished";
      reply: string;
      /** Where `reply` joins the words of several results (#3897), the last's (#3947). */
      newest?: string;
      /**
       * It ended the request at a question the User denied, or IncarnaMind refused, as Codex's
       * request does: what it asked didn't run, and it did nothing after (#3653).
       */
      endedAtAsk?: true;
      /** Work it put in the background still ran at the run's end, and was stopped (#3897). */
      backgroundStopped?: true;
      /** Background work was waited for, and no reply arrived after it closed (#3976). */
      backgroundNoReply?: true;
      /** OpenCode stopped answering while waiting quietly after background work (#3976). */
      stoppedAnswering?: true;
      /**
       * What ended the run early, after `reply`'s words (#3955): a turn of its own that failed after
       * them, or a limit while work in the background still ran. The words aren't its answer.
       */
      endedBy?: OwnAiFailure;
      endedLimit?: OwnAiLimit;
    }
  | { kind: "failed"; reason: OwnAiFailure; limit?: OwnAiLimit };

/**
 * What a run with its own abilities asks before it does something with a tool of its own (#3653):
 * the action, the id of its step, and the answers its question suggests.
 */
export interface OwnAiAsk {
  step: string | null;
  action: NoteAction;
  /** The answers its question suggests, in its order, as the card says them. */
  suggested: NoteSuggested[];
  /**
   * What its question offers to allow until the request ends, as the agent gave it (Codex's "for
   * this session", #3653): the card's "request" answer, applied whole.
   */
  forRequest?: NoteSuggested[];
}

/** A model the User's command-line AI offers, as it lists them itself. */
export interface OwnAiModel {
  value: string;
  resolvedModel: string;
  displayName: string;
  description: string;
}

/**
 * The User's own command-line AI, started once for a job the User pressed, with no window and no
 * chat kept (ADR-0032). The desktop app runs Claude Code and Codex (src/main/ownAi.ts).
 */
/** A prompt handed to a running agent: either ready text or a lazy builder evaluated at delivery (#4059). */
export type OwnAiPrompt = string | (() => string);

/** Evaluates a lazy or static agent prompt right when the adapter sends it (#4059). */
export const resolveOwnAiPrompt = (prompt: OwnAiPrompt): string =>
  typeof prompt === "function" ? prompt() : prompt;

export interface OwnAiRunner {
  /** Whether the agent's command is on this computer, found without starting anything of it. */
  installed(client: OwnAiClient): Promise<boolean>;
  /**
   * Whether a Note's input chooses the agent's permission mode for its conversation (#3765), as a
   * run's `modes`; where it doesn't, the agent keeps the User's own settings for it.
   */
  choosesModes(client: OwnAiClient): boolean;
  status(
    client: OwnAiClient,
    warm?: {
      server: AgentLaunch;
      leaseKey: string;
      instructions: string;
      conversationKey?: string;
      signal?: AbortSignal;
    },
  ): Promise<OwnAiStatus>;
  /**
   * Whether the remembered preflight for `client` still matches the current launch environment
   * and resolved executable on disk (cheap filesystem check, no subprocesses). When false,
   * cached preflight for `client` has been invalidated so the next check re-probes it.
   */
  preflightFresh?(client: OwnAiClient): Promise<boolean>;
  /**
   * Clears remembered installed/version/sign-in preflight checks for `client` (or every program
   * when omitted) so the next request rechecks.
   */
  invalidatePreflight?(client?: OwnAiClient): void;
  /**
   * Stops warm conversation processes/pooled servers for `client` (or all programs when omitted),
   * optionally narrowed to a single `conversationKey`.
   */
  closeWarm?(client?: OwnAiClient, conversationKey?: string): Promise<void>;
  /**
   * Whether a live, idle warm process or pooled server is still retained for
   * `(client, conversationKey, leaseKey)`. Used after a turn ends or stops so the core keeps a
   * warm MCP lease only while the adapter actually kept its process warm.
   */
  hasWarm?(client: OwnAiClient, conversationKey: string, leaseKey: string): boolean;
  /**
   * One run, resolved when it ends. `server`: IncarnaMind's server as the agent starts it, with a
   * grant; `tools`: the only ones of it the agent may call, or all of them; `instructions`:
   * IncarnaMind's own, the same for every run of a conversation; `prompt`: what the run is asked;
   * `conversation`: the conversation the agent keeps, by the key of its working folder and the
   * agent's own id for it, started or continued. Aborting `signal` stops it, and every process it
   * started. `reply`: the agent's last words.
   */
  run(request: {
    client: OwnAiClient;
    server: AgentLaunch;
    /** Identifies a warm turn-gated MCP lease when reusing a warm conversation process or server pool. */
    leaseKey?: string;
    /**
     * Resolves once IncarnaMind's grant server finishes answering `tools/list` after this call
     * subscribes, so agents whose MCP servers connect asynchronously can wait before sending a
     * prompt (#3966).
     */
    waitForToolsListed?(signal: AbortSignal): Promise<void>;
    tools: readonly string[] | "all";
    /**
     * The agent works with its own tools too, on the User's own settings for it (#3653): beside
     * IncarnaMind's server it keeps what it can do by itself, IncarnaMind's instructions are added
     * to its own, and each question it asks goes to `ask`, answered as the User answers it.
     * `signal` aborts when the agent withdraws the question or the run ends. Absent: none of its
     * own tools, and nothing it may ask is allowed (ADR-0032).
     */
    own?: {
      ask(asked: OwnAiAsk, signal: AbortSignal): Promise<NoteAnswer>;
      /**
       * Hands the run, once, how to send the agent the requests the User sends while it goes
       * (#3765), each with an id its "taken" step names. The agent takes them in order, at its next
       * step or once its reply ends, and the run goes on until each one has its answer.
       */
      meanwhile?(send: (id: string, prompt: OwnAiPrompt) => void): void;
    };
    instructions: string;
    prompt: string;
    /** Optional lazy prompt builder evaluated right when the adapter delivers the initial turn (#4059). */
    deliverPrompt?: () => string;
    /** Optional deferred prompt builder invoked after `initialize` reports the program's version (#4043). */
    buildPrompt?(): string;
    /** Called once `initialize` reports the program's version when the run configured its output limit (#4043). */
    onProgramVersion?(version: string | null): void;
    /** Reports whether the active tool-call delivery path is verified to carry a larger part without cutting it (#3948). */
    onPartDelivery?(verified: boolean): void;
    /** Called once all open Codex tool calls and yielded cells settle cleanly without truncation (#3948). */
    onDeliverySettled?(): void;
    /** Called if the program truncates one of IncarnaMind's own Tool results despite raised limits (#4043, #3948). */
    onOutputTruncated?(keptFraction?: number): void;
    conversation?: { key: string; sessionId: string; resume: boolean };
    /** One of the values a run's "models" step gave; absent: the agent's own default. */
    model?: string;
    /**
     * The agent's permission mode chosen by the input for the conversation (#3765): the run starts
     * in `start`, and each mode `hear`'s listener is given while it runs is asked of the agent at
     * once, which takes it from its next step; one it refuses is heard as a "modeRefused" step.
     * No `start`: the User's own settings for the agent. Nothing is written to those settings.
     */
    modes?: { start?: string; hear(listener: (mode: string) => void): () => void };
    /**
     * Asks the agent, in this run's own process and before the prompt goes, which models it
     * offers: a question it answers itself, with no model call. Heard as a "models" step.
     */
    listModels?: boolean;
    /** Hears what the run is doing as it goes: its words as they come, each call as it starts. */
    progress?(step: OwnAiProgress): void;
    /**
     * Called once, as the request is about to reach the agent's model; a run that ends before it
     * sent nothing. One that ends "unsupported" always ends before it.
     */
    started?(): void;
    signal: AbortSignal;
  }): Promise<OwnAiEnd>;
  /**
   * Removes IncarnaMind's local record and working folder for a kept conversation, and deletes the
   * agent's own transcript where the agent supports it (Claude Code `claude purge`, Codex
   * `thread/delete`, OpenCode `session/delete`). Qwen Code offers no session-delete command and
   * keeps its own local session files untouched (ADR-0032, ADR-0037). False when an agent that
   * supports deletion couldn't be reached, so the sweep retries later.
   */
  purge(key: string): Promise<boolean>;
  /**
   * Whether managed system settings on this computer prevent running a sealed background Check for
   * `client` (leaving it to Note conversations only), without starting the program (#4049).
   */
  sealedCheckBlocked?(client: OwnAiClient): Promise<"managed-settings" | null>;
  /**
   * The real path a kept conversation's working folder has, by its key; null, or absent, where
   * the runner keeps none.
   */
  folder?(key: string): Promise<string | null>;
}

export type ClaudeCodeAdapterInstallResult =
  | { kind: "installed"; binaryPath: string }
  | { kind: "already-installed"; binaryPath: string }
  | { kind: "cancelled" }
  | {
      kind: "failed";
      reason: "network" | "checksum" | "unsupported" | "root" | "failed";
      detail?: string;
    };

export type ClaudeCodeSignInResult =
  | { kind: "signed-in" }
  | { kind: "no-plan" }
  | { kind: "cancelled" }
  | { kind: "failed"; detail?: string };

export type ClaudeCodeAuthCheck =
  | { kind: "signed-in" }
  | { kind: "signed-out" }
  | { kind: "no-plan" }
  | { kind: "missing" }
  | { kind: "unknown" };

/**
 * Host capability that installs Anthropic's official Claude Code binary into the User's folder
 * and launches Anthropic's own browser sign-in without ever seeing credentials (#3638).
 */
export interface ClaudeCodeInstaller {
  /** Display folder where Anthropic's installer places the launcher (`~/.local/bin`, `%USERPROFILE%\.local\bin`). */
  readonly installDirectoryDisplay: string;
  /** True when the app itself runs as root on POSIX, where Anthropic's user-space installer refuses to run. */
  isRoot?(): boolean;
  /** Returns the existing `claude` executable path if already installed, without starting it. */
  findBinary(): Promise<string | null>;
  /**
   * Downloads and runs Anthropic's unmodified installer over HTTPS with no admin elevation.
   * Aborting `signal` kills the installer process tree and cleans up partial downloads.
   */
  install(options: {
    signal: AbortSignal;
    onStage?(stage: "downloading" | "installing"): void;
  }): Promise<ClaudeCodeAdapterInstallResult>;
  /** Launches `claude auth login` so the User signs in directly with Anthropic in their browser. */
  startSignIn(options: { signal: AbortSignal }): Promise<ClaudeCodeSignInResult>;
  /** Checks whether Claude Code is signed in (`claude auth status --json`) without reading secrets. */
  checkAuth(): Promise<ClaudeCodeAuthCheck>;
}
