import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { NoteSelectionBlock } from "../../src/core/api";
import type { FakeScanScript } from "../../src/core/documents/scan/fake";
import type {
  FixtureDocument,
  LiveProgramId,
  LiveShapeCase,
  ProgramSpec,
  PromptLang,
} from "./fixtures";
import type { LiveConversationMode, LiveCoreHost } from "./hostTypes";
import type { ScopeProfileReport } from "./stretches";
import type { CheckCounts } from "./table";

export interface CheckToolCounts {
  supported: number;
  needLook: number;
  notChecked: number;
  canBeCited: number;
}

export interface NoteStepVerificationInput {
  replyText: string;
  noteText: string;
  noteSummary: "yes" | "no" | "—";
  checkCounts: CheckCounts | null;
  checkToolCounts: CheckToolCounts | null;
  scopeReport: ScopeProfileReport;
}

export interface NoteSequenceCase {
  shape: string;
  label: string;
  notePrompt: string;
  quote?: string;
  selection?: readonly NoteSelectionBlock[];
  writesNote?: boolean;
  checksNote?: boolean;
  clearsScopeBefore?: boolean;
  scopeTarget?: string;
  expectedDocIds?: readonly string[];
  verifyStep?: (input: NoteStepVerificationInput) => string[];
}

export interface NoteRepeatShapeContext {
  lang: PromptLang;
  host: LiveCoreHost;
  folderId: string;
  coreDocIds: readonly string[];
  folderDocIds: readonly string[];
  runSequenceFor: (
    mindId: string,
    lang: PromptLang,
    cases: readonly NoteSequenceCase[],
  ) => Promise<void>;
}

export interface DryRunSetupContext {
  spec: ProgramSpec;
  workspaceDir: string;
  again?: boolean;
}

export interface DryRunSetupResult {
  driver?: "own-ai-check-driver";
  scenarioDirName?: string;
  env?: Record<string, string>;
}

export interface OpenHostOptions {
  dataDir: string;
  appHome: string;
  sourceOnly?: boolean;
  sourceOnlyReason?: string;
  enableSeededMeetings?: boolean;
  tellSpeakersApart?: boolean;
  workbookCellPageCap?: number;
  checkFirstDraw?: number;
  checkFirstDrawFirstSessionOnly?: boolean;
  scanScript?: FakeScanScript;
}

export type CheckTargetKind = "note" | "file";

export interface DedicatedShapeContext {
  spec: ProgramSpec;
  programId: LiveProgramId;
  programTitle: string;
  hostKind: "source" | "app";
  appPath?: string;
  dryRun: boolean;
  repeats: number;
  langs: readonly PromptLang[];
  docCounts?: readonly number[];
  questions?: number;
  mode?: LiveConversationMode;
  model?: string;
  workbookCaps?: readonly number[];
  workbookCells?: readonly (100 | 500)[];
  firstDraws?: readonly number[];
  firstDrawFirstSessionOnly?: boolean;
  sentenceCounts?: readonly number[];
  checkTargets?: readonly CheckTargetKind[];
  conversationFiles?: boolean;
  checkAfter?: boolean;
  /** Of `meeting-tasks`: which calls, Write notes pressed again, the Transcript as a file. */
  calls?: readonly string[];
  again?: boolean;
  transcriptAsFile?: boolean;
  keepData?: boolean;
  baseDataDir?: string;
  workbookCols?: number;
  timeoutMs: number;
  startedAt: string;
  workspaceDir: string;
  docsDir: string;
  docsFolderName?: string;
  repliesFile?: string;
  docPaths: readonly string[];
  tapShim: string;
  wireOut: string;
  env?: Readonly<Record<string, string>>;
  openHost: (options: OpenHostOptions) => Promise<LiveCoreHost>;
}

export interface DedicatedShapeResult {
  markdown: string;
  json: unknown;
  failed: boolean;
}

export interface DryRunMcpClient {
  callTool: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

export interface DryRunSession {
  cwd: string;
  mcp: DryRunMcpClient | null;
  lastMindId: string;
  stopReason?: string;
}

export interface DryRunExtractedHandle {
  /** What `cites` takes: a Passage's handle, or a quote from a file in `library/`. */
  token: string | { file: string; quote: string };
  text: string;
  document: string;
  documentId: string;
  passageText: string;
}

export interface DryRunHelpers {
  isChinese: (text: string) => boolean;
  extractHandles: (passages: readonly Record<string, unknown>[]) => DryRunExtractedHandle[];
  /** Each line of the files in the conversation's `library/`; null when it has none. */
  libraryHandles: (cwd: string) => DryRunExtractedHandle[] | null;
  findHandle: (handles: readonly DryRunExtractedHandle[], needle: string) => string;
  judgeSentence: (
    sentenceText: string,
    handles: readonly DryRunExtractedHandle[],
    includeReplacedInCites?: boolean,
    forceJudge?: boolean,
  ) => Record<string, unknown>;
  selectReferenceEntries: (references: unknown) => number[] | undefined;
  scopedSearch: (
    session: DryRunSession,
    query: string,
    hasScopeGuidance: boolean,
  ) => Promise<Record<string, unknown>>;
  requestPermission: (
    sessionId: string,
    toolCallId: string,
    title: string,
    kind: string,
    rawInput: Record<string, unknown>,
  ) => Promise<unknown>;
  nextId: () => number;
  handlePreloadedCheck: (
    session: DryRunSession,
    sessionId: string,
    preloaded: Record<string, unknown>,
    emitReply: (text: string) => void,
  ) => Promise<void>;
  sendStandaloneReply: (sessionId: string, text: string) => void;
  reportFileAction: (
    sessionId: string,
    kind: "read" | "edit",
    filePath: string,
    isClaudeCli?: boolean,
  ) => void;
}

export interface DryRunNoteContext {
  session: DryRunSession;
  sessionId: string;
  mindId: string;
  promptText: string;
  zh: boolean;
  hasScopeGuidance: boolean;
  isClaudeCli: boolean;
  emitReply: (text: string) => void;
  helpers: DryRunHelpers;
}

export interface DryRunStandaloneContext {
  session: DryRunSession;
  sessionId: string;
  promptText: string;
  zh: boolean;
  helpers: DryRunHelpers;
}

export interface DryRunShapeHandler {
  /** Higher priority matches earlier when dispatching prompts in dryRunFake.mjs. */
  priority?: number;
  matchNote?: (promptText: string) => boolean;
  handleNote?: (ctx: DryRunNoteContext) => Promise<void>;
  matchStandalone?: (promptText: string) => boolean;
  handleStandalone?: (ctx: DryRunStandaloneContext) => Promise<void>;
}

export interface LiveShapeRequirement {
  shape: string;
  message: string;
}

export interface LiveShape {
  name: string;
  order?: number;
  defaultIncluded?: boolean;
  requires?: readonly LiveShapeRequirement[];
  supportsStandalone?: boolean;
  /** Records each reply's own output tokens, for runs of Claude Code the app may end itself. */
  recordsReplyTokens?: boolean;
  cases?: readonly LiveShapeCase[];
  extraFixtureDocs?: {
    inFolder?: readonly FixtureDocument[];
    outsideFolder?: readonly FixtureDocument[];
  };
  runInNoteRepeat?: (ctx: NoteRepeatShapeContext) => Promise<void>;
  dryRunSetup?: (ctx: DryRunSetupContext) => Promise<DryRunSetupResult | undefined>;
  runDedicated?: (ctx: DedicatedShapeContext) => Promise<DedicatedShapeResult>;
  dryRun?: DryRunShapeHandler;
}

const DEFAULT_SHAPES_DIR = fileURLToPath(new URL("./shapes", import.meta.url));

function isShapeExport(value: unknown): value is LiveShape {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { name?: unknown }).name === "string" &&
    (value as { name: string }).name.trim().length > 0
  );
}

/**
 * Discovers every shape module in `eval/ownAiLive/shapes/*.ts`, sorted deterministically by
 * `order` then `name`. Adding a new shape adds one file there with no edits to central lists.
 */
export async function loadRegisteredShapes(
  shapesDir: string = DEFAULT_SHAPES_DIR,
): Promise<LiveShape[]> {
  const entries = (await readdir(shapesDir))
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts") && !file.endsWith(".test.ts"))
    .sort();
  const seen = new Set<string>();
  const shapes: LiveShape[] = [];
  for (const file of entries) {
    const fullPath = join(shapesDir, file);
    const mod = (await import(pathToFileURL(fullPath).href)) as {
      shape?: unknown;
      default?: unknown;
    };
    const candidate = mod.shape ?? mod.default;
    if (!isShapeExport(candidate)) {
      throw new Error(`Shape file ${file} must export \`shape\` with a non-empty \`name\`.`);
    }
    const name = candidate.name.trim().toLowerCase();
    if (seen.has(name)) {
      throw new Error(`Duplicate live-profile shape "${name}" in ${file}.`);
    }
    seen.add(name);
    shapes.push({ ...candidate, name });
  }
  shapes.sort((a, b) => (a.order ?? 1000) - (b.order ?? 1000) || a.name.localeCompare(b.name));
  return shapes;
}

/** Standard Note/standalone cases gathered from every registered shape that defines `cases`. */
export async function loadStandardCases(
  shapesDir: string = DEFAULT_SHAPES_DIR,
): Promise<LiveShapeCase[]> {
  const shapes = await loadRegisteredShapes(shapesDir);
  return shapes.flatMap((each) => each.cases ?? []);
}
