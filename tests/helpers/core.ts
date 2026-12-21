import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { onTestFinished } from "vitest";
import {
  CHOSEN_PROVIDER_FLOWS,
  type ChatProvider,
  type Core,
  type CoreAdapters,
  type CoreEventName,
  type CoreEvents,
  createCore,
  DATABASE_FILE,
  type Keychain,
  type Paths,
  type SaveChatProviderInput,
  type SecretProtection,
} from "../../src/core";
import type { WatchFolder } from "../../src/core/documents/watcher";
import { createFakeEmbedder } from "../../src/core/embedding/fake";
import { scriptedLocalServers } from "../../src/core/providers/localServers";
import { createFakeCrossEncoder } from "../../src/core/reranking/fake";
import { migrate, migrations, openDatabase, type SqlValue } from "../../src/core/storage";
import { ensureWorkspace } from "../../src/core/workspace";
import { createAgentSkillFiles } from "../../src/main/agentSkillFiles";
import { createConversationFilesStore } from "../../src/main/conversationFiles";

/** The citation-style engine, styles and locales the app ships (ADR-0016). */
export const CITATION_STYLES = fileURLToPath(
  new URL("../../resources/citation-styles", import.meta.url),
);

/** A model source with nothing to download: the fake embedding model needs no files. */
export const NO_MODEL_FILES = { baseUrl: "http://127.0.0.1/", files: [] } as const;

/**
 * Model downloads reach only a test's own servers on this computer: the sources' probe of the
 * real hosts, and any real source, get no answer.
 */
export const LOCAL_FETCH: typeof fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  return url.hostname === "127.0.0.1"
    ? fetch(input, init)
    : Promise.reject(new TypeError(`Tests reach no host: ${url.host}.`));
};

/** An address nothing answers at (the discard port), for services a test doesn't stand in for. */
const NOWHERE = "http://127.0.0.1:9";

/** A fresh, empty data folder, deleted when the current test finishes. */
export async function createTempDataFolder(): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "incarnamind-test-"));
  // A conversation's files can still be being written just after `close` (#1741).
  onTestFinished(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5 }));
  return dataDir;
}

let migrated: string | undefined;

/**
 * A database with every migration applied, built once for these migrations and kept in the
 * system's temporary folder. A core that starts in an empty data folder takes about 130 ms to
 * apply them, and 9 ms from a copy of this; nearly every test starts one.
 */
function migratedDatabase(): string {
  if (migrated) return migrated;
  const version = createHash("sha256").update(JSON.stringify(migrations)).digest("hex");
  const file = join(tmpdir(), `incarnamind-test-migrated-${version.slice(0, 16)}.db`);
  if (!existsSync(file)) {
    const folder = mkdtempSync(join(tmpdir(), "incarnamind-test-migrating-"));
    const building = join(folder, DATABASE_FILE);
    const db = openDatabase(building);
    try {
      migrate(db);
    } finally {
      db.close();
    }
    // Built aside and moved into place: a test file that starts meanwhile finds it whole or not at all.
    renameSync(building, file);
    rmSync(folder, { recursive: true, force: true });
  }
  migrated = file;
  return file;
}

/**
 * Makes `dataDir` a data folder an earlier version started: its database, with the workspace its
 * first start made, so the next start isn't the first (#3758).
 */
export function startedBefore(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true });
  const database = join(dataDir, DATABASE_FILE);
  copyFileSync(migratedDatabase(), database);
  const db = openDatabase(database);
  try {
    ensureWorkspace(db, () => new Date().toISOString());
  } finally {
    db.close();
  }
}

/**
 * A temporary folder for one core, removed after it closes. In the system's own, each core's
 * count of changes waiting stayed for good, and every core start lists that folder (#1741).
 */
function temporaryFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "incarnamind-test-temp-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

/**
 * What a core left in the temporary folder it was given as `paths.tempDir`, but for the one file
 * the core keeps there all the time: its count of changes waiting (#2309).
 */
export async function filesInTemp(folder: string): Promise<string[]> {
  return (await readdir(folder)).filter(
    (name) => !/^incarnamind-unsaved-[0-9a-f]{16}\.json$/.test(name),
  );
}

export interface MemoryKeychain extends Keychain {
  /** What is stored, for assertions. */
  readonly secrets: ReadonlyMap<string, string>;
}

/**
 * An in-memory stand-in for the OS keychain. Like the real one, it refuses to
 * store secrets when `protection` is "unavailable", or "plain-text" until
 * `allowPlainText` is called (Linux without a keyring).
 */
export function createMemoryKeychain(protection: SecretProtection = "os"): MemoryKeychain {
  const secrets = new Map<string, string>();
  let plainTextAllowed = false;
  const assertProtected = () => {
    if (protection === "unavailable" || (protection === "plain-text" && !plainTextAllowed)) {
      throw new Error(`The fake keychain refuses to store secrets (${protection}).`);
    }
  };
  return {
    secrets,
    protection: () => protection,
    allowPlainText: () => {
      plainTextAllowed = true;
    },
    get: async (name) => secrets.get(name) ?? null,
    set: async (name, secret) => {
      assertProtected();
      secrets.set(name, secret);
    },
    delete: async (name) => {
      secrets.delete(name);
    },
  };
}

/** Adapters a test overrides; the paths it leaves out keep `startCore`'s. */
export type TestAdapters = Omit<Partial<CoreAdapters>, "paths"> & { paths?: Partial<Paths> };

const unwatched: WatchFolder = () => ({ close() {} });
let watching = false;

/**
 * For a test file about what changes on disk by itself: its cores watch their folders for real.
 * The others don't, because closing a real watch takes a third of a second on macOS, and seconds
 * on a busy one, each time a core that holds a Document closes.
 */
export function watchFoldersForReal(): void {
  watching = true;
}

/**
 * Starts the core on `dataDir` with test adapters: an English OS, an in-memory
 * keychain, no browser, shell or processes, the deterministic fake embedding
 * and reranking models, which have no files to download, Linked folders that settle quickly
 * and are watched only after `watchFoldersForReal()`, and no lookups of models in Ollama. Closed when the current test finishes; call `close()` yourself to
 * simulate quitting the app.
 */
export function startCore(dataDir: string, overrides: TestAdapters = {}): Core {
  const { paths, ...rest } = overrides;
  const database = join(dataDir, DATABASE_FILE);
  if (!existsSync(database)) {
    mkdirSync(dataDir, { recursive: true });
    copyFileSync(migratedDatabase(), database);
  }
  let ownAi = rest.ownAi;
  let conversationFilesStore = rest.conversationFilesStore;
  if (ownAi && !("conversationFilesStore" in overrides)) {
    const rawOwnAi = ownAi;
    const convRoot = join(dataDir, "conversation-files");
    const defaultFolderOf = async (key: string) => {
      const dir = join(convRoot, key);
      mkdirSync(dir, { recursive: true });
      return dir;
    };
    let seenParent: string | null = null;
    const folderOf = async (key: string) => {
      const dir = rawOwnAi.folder ? await rawOwnAi.folder(key) : await defaultFolderOf(key);
      if (rawOwnAi.folder && dir && !seenParent) seenParent = dirname(dir);
      return dir;
    };
    ownAi = new Proxy(rawOwnAi, {
      get(target, prop, receiver) {
        if (prop === "folder") return folderOf;
        return Reflect.get(target, prop, receiver);
      },
    });
    conversationFilesStore = createConversationFilesStore({
      folderOf,
      conversationsRoot: () => seenParent ?? convRoot,
      stateFile: join(dataDir, "conversation-files-dirs.json"),
    });
  }
  const core = createCore({
    build: "tests",
    systemLanguages: () => ["en-US"],
    systemUserName: () => "Priya Raman",
    keychain: createMemoryKeychain(),
    browser: {
      open: async () => {
        throw new Error("Tests can't open a browser.");
      },
    },
    processes: {
      spawn: async () => {
        throw new Error("This test didn't provide a process launcher.");
      },
    },
    createChatModel: () => {
      throw new Error("This test didn't provide a chat model.");
    },
    // Nothing asks the LM Studio or Unsloth Studio on this computer: neither runs.
    localServers: scriptedLocalServers(),
    // Nothing asks the Ollama on this computer: it runs, and its models get the default settings.
    ollamaModels: {
      describe: async () => null,
      loaded: async () => null,
      running: async () => true,
    },
    embedder: createFakeEmbedder(),
    embeddingModelSource: NO_MODEL_FILES,
    crossEncoder: createFakeCrossEncoder(),
    rerankingModelSource: NO_MODEL_FILES,
    modelDownloads: { fetch: LOCAL_FETCH, copies: {} },
    // Find sources never reaches the real services from a test: a test that searches gives its stand-in.
    sourceProviders: {
      openalex: NOWHERE,
      arxiv: NOWHERE,
      pubmed: NOWHERE,
      crossref: NOWHERE,
      openfda: NOWHERE,
      dailymed: NOWHERE,
      clinicaltrials: NOWHERE,
      ecfr: NOWHERE,
      govinfo: NOWHERE,
    },
    // The public internet's fetcher (web search, a saved page's pictures) reaches no host from a
    // test: a test that fetches gives its stand-in web (../helpers/web).
    web: {
      resolve: async (host) => {
        throw new Error(`Tests reach no host: ${host}.`);
      },
    },
    // The agents' skills folders are in the test's own home, below.
    agentSkillFiles: createAgentSkillFiles(),
    ...rest,
    ...(ownAi !== undefined && { ownAi }),
    ...(conversationFilesStore !== undefined && { conversationFilesStore }),
    // A home and a Documents folder of its own, so a test never reads or writes the User's.
    paths: Object.defineProperties(
      {
        dataDir,
        home: join(dataDir, "home"),
        documents: join(dataDir, "Documents"),
        citationStyles: CITATION_STYLES,
        ...(paths?.tempDir === undefined && { tempDir: temporaryFolder() }),
      },
      Object.getOwnPropertyDescriptors(paths ?? {}),
    ),
    // Linked folders settle and retry quickly in tests.
    linkedFolders: {
      settleMs: 30,
      retryMs: 300,
      ...(!watching && { watch: unwatched }),
      ...overrides.linkedFolders,
    },
  });
  // As the app quits: what is still removing or writing conversation files finishes first (#1741).
  onTestFinished(async () => {
    await core.closingFiles();
    core.close();
  });
  return core;
}

/**
 * Reads the data folder's database directly, for checking how things are
 * stored (e.g. that a delete is soft). Everything else goes through the core.
 */
/**
 * Each model's requests in a data folder, from the meter's own rows: how many, their tokens in
 * (cached and written to the cache among them) and out, and what they cost, priced per request
 * at its prompt's tier. For a live probe's report, so its spend can be recomputed.
 */
export function spentBy(dataDir: string): string[] {
  const rows = queryDatabase<{
    model: string;
    requests: number;
    input: number | null;
    cached: number | null;
    written: number | null;
    output: number | null;
    cost: number | null;
  }>(
    dataDir,
    `SELECT model_id AS model, COUNT(*) AS requests, SUM(input_tokens) AS input,
       SUM(cached_input_tokens) AS cached, SUM(cache_write_tokens) AS written,
       SUM(output_tokens) AS output, SUM(cost) AS cost
     FROM model_requests WHERE deleted_at IS NULL GROUP BY model_id ORDER BY model_id`,
  );
  return rows.map(
    (row) =>
      `  ${row.model}: ${row.requests} requests, ${row.input ?? 0} tokens in (${row.cached ?? 0} cached, ${row.written ?? 0} written to the cache), ${row.output ?? 0} out, ${(row.cost ?? 0).toFixed(4)} USD`,
  );
}

/**
 * Whether an edit's reply names the passage paragraph each of its own replaces (#2356): a line of
 * it, past what it quotes as taken out, starts with a name. Null for a reply with no paragraph of
 * its own.
 */
export function namesItsParagraphs(raw: string): boolean | null {
  const said = raw
    .replace(/<why>[\s\S]*?(?:<\/why>|$)/gi, "")
    .replace(/<removed>[\s\S]*?(?:<\/removed>|$)/gi, "")
    .trim();
  return said === "" ? null : /(?:^|\n)[ \t]*¶(?:\d+|\+)/.test(said);
}

/** How many of `replies` name their paragraphs, of those with a paragraph of their own, for a live report. */
export function namedSaid(replies: readonly string[]): string {
  const read = replies
    .map((reply) => ({ reply, named: namesItsParagraphs(reply) }))
    .filter(({ named }) => named !== null);
  const nameless = read
    .filter(({ named }) => !named)
    .map(({ reply }) => reply.replace(/<why>[\s\S]*$/i, "").trim());
  return `replies that name their paragraphs ${read.filter(({ named }) => named).length}/${read.length}${nameless.length > 0 ? `; nameless: ${JSON.stringify(nameless)}` : ""}`;
}

export function queryDatabase<Row>(
  dataDir: string,
  sql: string,
  params: readonly SqlValue[] = [],
): Row[] {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    return db.all<Row>(sql, params);
  } finally {
    db.close();
  }
}

/** A clock that only moves when the test moves it. */
export function manualClock(start = "2026-10-06T09:00:00.000Z") {
  let time = Date.parse(start);
  return {
    now: () => new Date(time),
    advance(ms: number) {
      time += ms;
    },
  };
}

/** A clock that starts at `start` and moves on one second every time it is read. */
export function tickingClock(start = "2026-10-06T09:00:00.000Z"): () => Date {
  let time = Date.parse(start);
  return () => {
    const date = new Date(time);
    time += 1000;
    return date;
  };
}

/**
 * Returns on the next turn of the event loop: by then every promise chain that needs no timer,
 * thread or process has run to its end. For checking what such work did or didn't do.
 */
export const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Resolves with the payload of the next `event` the core emits. */
export function nextEvent<E extends CoreEventName>(core: Core, event: E): Promise<CoreEvents[E]> {
  return new Promise((resolve) => {
    const stop = core.on(event, (payload) => {
      stop();
      resolve(payload);
    });
  });
}

/**
 * Saves a chat provider as it was left when choosing it wasn't yet the
 * consent (ADR-0022): nothing allowed or declined, so each flow's first send asks.
 */
export async function saveProviderUnasked(
  core: Core,
  input: SaveChatProviderInput,
): Promise<ChatProvider> {
  const provider = await core.saveChatProvider(input);
  const service = (await core.listChatProviders()).find((each) => each.id === provider.id)?.service;
  if (service) {
    for (const flow of CHOSEN_PROVIDER_FLOWS) await core.revokeConsent(flow, service.id);
  }
  return provider;
}
