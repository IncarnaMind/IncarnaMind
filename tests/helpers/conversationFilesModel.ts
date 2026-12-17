/**
 * Model-based check of the conversation-files rule (#4392): at the start of every request, and
 * after every change has settled, a conversation's folder holds exactly the text of the Documents
 * and Notes its program may read for that Note now, and nothing else of ours. Operations are drawn
 * from a seeded generator; the expected set is worked out from the core's public reads.
 */
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { formatByteSize } from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, NOT_IN_A_FOLDER_ID, type SearchScope } from "../../src/core/api";
import { setMindScope } from "../../src/shared/mindScope";
import {
  askOrRefused,
  connectProgram,
  filesUnder,
  type RunSeen,
  startWorld,
  turnEnd,
  type World,
} from "./conversationFilesWorld";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  waitForProcessing,
  writeSourceFile,
} from "./documents";
import { connectToMind } from "./mindClient";
import { note, readMind, writeMind } from "./minds";

export type Op =
  | { k: "addDoc"; folder: number; name: number }
  | { k: "bulk"; folder: number; count?: number }
  | { k: "changeText"; doc: number }
  | { k: "rename"; doc: number; name: number }
  | { k: "deleteDoc"; doc: number }
  | { k: "restoreDoc"; doc: number }
  | { k: "moveDoc"; doc: number; folder: number }
  | { k: "sameName"; doc: number }
  | { k: "linkFolder" }
  | { k: "linkedAdd"; name: number }
  | { k: "writeNote"; note: number }
  | { k: "scope"; note: number; how: number; pick: number }
  | { k: "ask"; note: number; prog: number; fresh: boolean }
  | { k: "askStopped"; note: number; prog: number }
  | { k: "askQueued"; note: number; prog: number; between: number }
  | { k: "share"; how: number }
  | { k: "consent"; prog: number; on: boolean }
  | { k: "local"; on: boolean }
  | { k: "disconnect"; prog: number }
  | { k: "reconnect"; prog: number }
  | { k: "deleteConversation"; conv: number }
  | { k: "deleteNote"; note: number }
  | { k: "restoreNote"; note: number }
  | { k: "restart" }
  | { k: "purgeDoc"; doc: number }
  | { k: "wall"; on: boolean }
  | { k: "during"; what: number; pick: number; note: number; prog: number }
  | { k: "quitSoon"; doc: number }
  | { k: "quitLayout"; note: number; prog: number }
  | { k: "removeOverLayout"; pick: number; note: number; prog: number; clear: boolean }
  | { k: "quitClear"; what: number; note: number; prog: number }
  | { k: "overlapLayouts"; note: number; prog: number; doc: number }
  | { k: "foreign"; conv: number; where: number }
  | { k: "lostRecord" };

const NAMES = [
  "Report",
  "report",
  "Résumé 简历",
  "Résumé 简历",
  "Minutes",
  "季度报告",
  "Index",
  "Straße",
  "STRASSE",
  `Long ${"Harbour quarterly review ".repeat(15)}`,
];
/** Enough Documents at once for the index to be split by Folder (CONVERSATION_INDEX_SPLIT_BYTES). */
const BULK = 200;
const FOLDER_NAMES = ["Alpha", "Beta", "Gamma"];
const NOTE_KEYS = ["A", "B", "C"] as const;

interface DocM {
  key: number;
  id: string;
  version: number;
  path: string;
  deleted: boolean;
  purged: boolean;
}
interface NoteM {
  key: (typeof NOTE_KEYS)[number];
  id: string;
  version: number;
  scope: SearchScope | null;
  folderId: string | null;
  deleted: boolean;
}
interface ProgM {
  client: "claude-code" | "codex";
  id: string | null;
  consent: boolean;
  folderIds: () => string[];
}
interface ConvM {
  id: string;
  note: number;
  prog: number;
  pairingId: string;
  deleted: boolean;
}
/**
 * A file the person put in a conversation's folder (#4553): it stays, unless it is in the library
 * the app's own record names, whose index says a file added there is removed at the next layout.
 */
interface ForeignM {
  path: string;
  text: string;
  conv: string;
  inLive: boolean;
}

export interface Violation {
  readonly step: number;
  readonly what: string;
}

/**
 * A difference that stays on disk between requests by design (#4392): an older version of a
 * Document or Note the program may still read, or one the Note's Search scope left out.
 */
export interface Lag {
  readonly step: number;
  readonly what: string;
}

export const tokenOf = (kind: "d" | "n", key: number | string, version: number) =>
  `q${kind}${key}v${version}q`;
const TOKEN = /q[dn][0-9A-C]+v\d+q/g;

/** Mulberry32: small, seeded, the same on every machine. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WEIGHTS: [Op["k"], number][] = [
  ["addDoc", 8],
  ["bulk", 1],
  ["changeText", 5],
  ["rename", 3],
  ["deleteDoc", 4],
  ["restoreDoc", 3],
  ["moveDoc", 4],
  ["sameName", 3],
  ["linkFolder", 1],
  ["linkedAdd", 2],
  ["writeNote", 3],
  ["scope", 4],
  ["ask", 20],
  ["askStopped", 2],
  ["askQueued", 2],
  ["share", 3],
  ["consent", 3],
  ["local", 3],
  ["disconnect", 1],
  ["reconnect", 2],
  ["deleteConversation", 1],
  ["deleteNote", 1],
  ["restoreNote", 1],
  ["restart", 1],
  ["purgeDoc", 2],
  ["wall", 2],
  ["during", 4],
  ["quitSoon", 1],
  ["quitLayout", 1],
  ["quitClear", 1],
  ["removeOverLayout", 2],
  ["overlapLayouts", 1],
  ["foreign", 3],
  ["lostRecord", 1],
];

/** Text the User took away is gone from every copy this long after the change (#4392). */
const TAKEN_AWAY_MS = 2_000;

export function generate(seed: number, length: number): Op[] {
  const rand = seeded(seed);
  const int = (n: number) => Math.floor(rand() * n);
  const total = WEIGHTS.reduce((sum, [, w]) => sum + w, 0);
  const ops: Op[] = [];
  for (let i = 0; i < length; i += 1) {
    let roll = rand() * total;
    let kind: Op["k"] = "ask";
    for (const [k, w] of WEIGHTS) {
      roll -= w;
      if (roll < 0) {
        kind = k;
        break;
      }
    }
    const r = int(64);
    switch (kind) {
      case "addDoc":
        ops.push({ k: kind, folder: int(4), name: int(NAMES.length) });
        break;
      case "changeText":
      case "deleteDoc":
      case "restoreDoc":
      case "sameName":
        ops.push({ k: kind, doc: r });
        break;
      case "rename":
        ops.push({ k: kind, doc: r, name: int(NAMES.length) });
        break;
      case "moveDoc":
        ops.push({ k: kind, doc: r, folder: int(4) });
        break;
      case "bulk":
        ops.push({ k: kind, folder: int(4), count: 130 });
        break;
      case "linkedAdd":
        ops.push({ k: kind, name: int(NAMES.length) });
        break;
      case "writeNote":
      case "deleteNote":
      case "restoreNote":
        ops.push({ k: kind, note: int(3) });
        break;
      case "scope":
        ops.push({ k: kind, note: int(2), how: int(3), pick: r });
        break;
      case "ask":
        ops.push({ k: kind, note: int(2), prog: int(3) === 0 ? 1 : 0, fresh: int(5) === 0 });
        break;
      case "askStopped":
        ops.push({ k: kind, note: int(2), prog: int(2) });
        break;
      case "askQueued":
        ops.push({ k: kind, note: int(2), prog: int(2), between: r });
        break;
      case "share":
        ops.push({ k: kind, how: int(4) });
        break;
      case "consent":
        ops.push({ k: kind, prog: int(2), on: int(2) === 0 });
        break;
      case "local":
        ops.push({ k: kind, on: int(2) === 0 });
        break;
      case "disconnect":
      case "reconnect":
        ops.push({ k: kind, prog: int(2) });
        break;
      case "quitClear":
        ops.push({ k: kind, what: int(2), note: int(3), prog: int(2) });
        break;
      case "deleteConversation":
        ops.push({ k: kind, conv: r });
        break;
      case "purgeDoc":
      case "quitSoon":
        ops.push({ k: kind, doc: r });
        break;
      case "wall":
        ops.push({ k: kind, on: int(3) !== 0 });
        break;
      case "during":
        ops.push({ k: kind, what: int(6), pick: r, note: int(2), prog: int(2) });
        break;
      case "quitLayout":
        ops.push({ k: kind, note: int(2), prog: int(2) });
        break;
      case "removeOverLayout":
        ops.push({ k: kind, pick: r, note: int(2), prog: int(2), clear: int(2) === 0 });
        break;
      case "overlapLayouts":
        ops.push({ k: kind, note: int(2), prog: int(2), doc: r });
        break;
      case "foreign":
        ops.push({ k: kind, conv: r, where: int(4) });
        break;
      default:
        ops.push({ k: kind } as Op);
    }
  }
  return ops;
}

interface State {
  world: World;
  src: string;
  folders: string[];
  linked: { dir: string; folderId: string } | null;
  docs: DocM[];
  notes: NoteM[];
  progs: ProgM[];
  convs: ConvM[];
  localOnly: boolean;
  walled: boolean;
  shareHow: number;
  violations: Violation[];
  lags: Lag[];
  step: number;
  runsChecked: number;
  outcomes: Map<string, number>;
  foreign: ForeignM[];
}

const pick = <T>(list: readonly T[], at: number): T | undefined =>
  list.length === 0 ? undefined : list[at % list.length];

async function setUp(): Promise<State> {
  const world = await startWorld();
  const folders: string[] = [];
  for (const name of FOLDER_NAMES) {
    folders.push((await world.core.createLibraryGroup({ name, description: "" })).id);
  }
  const alpha = folders[0];
  if (!alpha) throw new Error("Missing the top Folder");
  const nested = await world.core.createLibraryGroup({
    name: `Long ${"Harbour folder ".repeat(6)}`,
    description: "",
    parentId: alpha,
  });
  folders.push(nested.id);
  const notes: NoteM[] = [];
  for (const key of NOTE_KEYS) {
    const folderId = key === "A" ? null : (folders[key === "B" ? 0 : 1] ?? null);
    const mind = await world.core.createMind({
      title: `Note ${key}`,
      ...(folderId && { folderId }),
    });
    notes.push({ key, id: mind.id, version: 0, scope: null, folderId, deleted: false });
  }
  const state: State = {
    world,
    src: await createSourceFolder(),
    folders,
    linked: null,
    docs: [],
    notes,
    progs: [],
    convs: [],
    localOnly: false,
    walled: false,
    shareHow: 0,
    violations: [],
    lags: [],
    step: -1,
    runsChecked: 0,
    outcomes: new Map(),
    foreign: [],
  };
  const shared = () => {
    const alpha = state.folders[0] ?? "";
    const beta = state.folders[1] ?? "";
    return [[alpha], [alpha, beta], [], [NOT_IN_A_FOLDER_ID, beta]][state.shareHow] ?? [alpha];
  };
  state.progs.push({
    client: "claude-code",
    id: null,
    consent: true,
    folderIds: () => [ALL_SHARED_ID],
  });
  state.progs.push({ client: "codex", id: null, consent: true, folderIds: shared });
  for (const prog of state.progs) {
    prog.id = await connectProgram(world, prog.client, prog.folderIds());
  }
  for (const each of notes) await writeNote(state, each);
  return state;
}

async function writeNote(state: State, each: NoteM): Promise<void> {
  each.version += 1;
  const client = await connectToMind(state.world.core, each.id);
  writeMind(client, [note(`Note ${each.key} says ${tokenOf("n", each.key, each.version)} today.`)]);
  await client.settled();
  client.doc.destroy();
}

const docText = (doc: DocM) =>
  `# Harbour\n\nThe fact ${tokenOf("d", doc.key, doc.version)} holds.\n`;

async function addDoc(state: State, folderId: string | null, name: string, inLinked = false) {
  const key = state.docs.length;
  const dir = inLinked && state.linked ? state.linked.dir : join(state.src, `d${key}`);
  const requestedName = `${name}.md`;
  const diskName = Buffer.byteLength(requestedName, "utf8") > 200 ? "source.md" : requestedName;
  const draft: DocM = {
    key,
    id: "",
    version: 1,
    path: join(dir, diskName),
    deleted: false,
    purged: false,
  };
  await writeSourceFile(dir, diskName, docText(draft));
  if (inLinked) {
    await state.world.core.reconcileDocuments();
    const docs = await waitForDocuments(state.world.core, (all) => {
      if (!all.some((d) => d.path === draft.path)) throw new Error("not linked yet");
    });
    draft.id = docs.find((d) => d.path === draft.path)?.id ?? "";
    await waitForProcessing(state.world.core, [draft.id]);
  } else {
    const [doc] = await addAndProcess(state.world.core, [draft.path]);
    if (!doc) throw new Error(`Could not add ${name}`);
    draft.id = doc.id;
    if (diskName !== requestedName) await state.world.core.renameDocument(doc.id, requestedName);
    if (folderId) await state.world.core.assignDocumentGroup(doc.id, folderId);
  }
  state.docs.push(draft);
  return draft;
}

async function addMany(state: State, folderId: string | null, count = BULK) {
  const drafts: DocM[] = [];
  for (let n = 0; n < count; n += 1) {
    const key = state.docs.length + n;
    const name = `${n === 0 ? "Straße" : n === 1 ? "STRASSE" : (NAMES[n % 7] ?? "Doc")}.md`;
    const draft: DocM = { key, id: "", version: 1, path: "", deleted: false, purged: false };
    draft.path = await writeSourceFile(join(state.src, `d${key}`), name, docText(draft));
    drafts.push(draft);
  }
  const docs = await addAndProcess(
    state.world.core,
    drafts.map((d) => d.path),
  );
  for (const [at, doc] of docs.entries()) {
    const draft = drafts[at];
    if (!draft) continue;
    draft.id = doc.id;
    if (folderId) await state.world.core.assignDocumentGroup(doc.id, folderId);
  }
  state.docs.push(...drafts);
}

const liveDoc = (state: State, at: number) =>
  pick(
    state.docs.filter((d) => !d.deleted),
    at,
  );

/** The folder holding a conversation's copies, by its index file, or null. */
function libraryOf(files: ReadonlyMap<string, string>): string | null {
  for (const rel of files.keys()) {
    const match = rel.match(/^([^/]+)\/INDEX\.txt$/);
    if (match?.[1]) return match[1];
  }
  return null;
}

interface Expected {
  allowed: boolean;
  docs: Map<string, string[]>;
  notes: Map<string, string>;
  /** Every live Document the program reaches, whatever the Note's Search scope. */
  reached: Set<string>;
  /** Every other Note the program reaches, whatever the Note's Search scope. */
  reachedNotes: Set<string>;
  why: string;
}

/** What the conversation's program may read now, from the core's public reads. */
async function expectedFor(state: State, conv: ConvM): Promise<Expected> {
  const core = state.world.core;
  const none = (why: string): Expected => ({
    allowed: false,
    docs: new Map(),
    notes: new Map(),
    reached: new Set(),
    reachedNotes: new Set(),
    why,
  });
  const prog = state.progs[conv.prog];
  const pairing = (await core.getAgents()).pairings.find((p) => p.id === conv.pairingId);
  if (!pairing || prog?.id !== conv.pairingId) return none("program disconnected");
  if (!prog.consent) return none("consent taken back");
  if ((await core.getEmbeddingSettings()).localOnly) return none("Local mode");
  if (conv.deleted) return none("conversation deleted");
  const own = state.notes[conv.note];
  if (!own || own.deleted) return none("Note deleted");
  const library = await core.getLibrary();
  const parentOf = new Map(library.groups.map((g) => [g.id, g.parentId]));
  const wallFlagOf = new Map(library.groups.map((g) => [g.id, g.keepInside]));
  const wallOf = (groupId: string | null): string | null => {
    for (let at = groupId; at !== null && at !== undefined; at = parentOf.get(at) ?? null) {
      if (wallFlagOf.get(at)) return at;
    }
    return null;
  };
  const insideAny = (groupId: string | null, roots: ReadonlySet<string>) => {
    for (let at = groupId; at !== null && at !== undefined; at = parentOf.get(at) ?? null) {
      if (roots.has(at)) return true;
    }
    return false;
  };
  const all = pairing.folderIds.includes(ALL_SHARED_ID);
  const granted = new Set(pairing.folderIds);
  const walls = new Set(library.groups.filter((g) => g.keepInside).map((g) => g.id));
  const reaches = (groupId: string | null) =>
    all
      ? groupId === null || !insideAny(groupId, walls)
      : groupId === null
        ? granted.has(NOT_IN_A_FOLDER_ID)
        : insideAny(groupId, granted);
  const folderOf = new Map(library.assignments.map((a) => [a.documentId, a.groupId ?? null]));
  const live = await core.listDocuments();
  const readable = live.filter((d) => reaches(folderOf.get(d.id) ?? null));
  const ownFolder = own.folderId;
  const walledFolderId = wallOf(ownFolder);
  // Independent model of the Note box's effective scope (#4392): worked out directly from the
  // Note's saved scope, its Folder, and work walls (not by calling the product's resolver).
  const folderHasDoc = (root: string): boolean =>
    live.some((d) => {
      const f = folderOf.get(d.id) ?? null;
      return (
        f !== null &&
        insideAny(f, new Set([root])) &&
        (walledFolderId !== null || wallOf(f) === null)
      );
    });
  let effectiveScope: { folderIds: string[]; documentIds: string[] } | null;
  if (walledFolderId !== null) {
    const chosen = own.scope;
    const validFolders =
      chosen && chosen.folderIds.length > 0 && chosen.documentIds.length === 0
        ? chosen.folderIds.filter((id) => insideAny(id, new Set([walledFolderId])))
        : [];
    const validDocs =
      chosen && chosen.folderIds.length === 0 && chosen.documentIds.length > 0
        ? chosen.documentIds.filter((id) => {
            const f = folderOf.get(id) ?? null;
            return f !== null && insideAny(f, new Set([walledFolderId]));
          })
        : [];
    effectiveScope =
      validFolders.length === (chosen?.folderIds.length ?? 0) && validFolders.length > 0
        ? { folderIds: validFolders, documentIds: [] }
        : validDocs.length === (chosen?.documentIds.length ?? 0) && validDocs.length > 0
          ? { folderIds: [], documentIds: validDocs }
          : { folderIds: [walledFolderId], documentIds: [] };
  } else {
    const chosen = own.scope;
    const keptFolders = chosen ? chosen.folderIds.filter((id) => wallOf(id) === null) : [];
    const keptDocs = chosen
      ? chosen.documentIds.filter((id) => wallOf(folderOf.get(id) ?? null) === null)
      : [];
    effectiveScope =
      keptFolders.length > 0 || keptDocs.length > 0
        ? { folderIds: keptFolders, documentIds: keptDocs }
        : ownFolder !== null && folderHasDoc(ownFolder)
          ? { folderIds: [ownFolder], documentIds: [] }
          : null;
  }
  const scoped =
    effectiveScope === null
      ? readable
      : readable.filter(
          (d) =>
            d.meetingMindId === own.id ||
            effectiveScope.documentIds.includes(d.id) ||
            insideAny(folderOf.get(d.id) ?? null, new Set(effectiveScope.folderIds)),
        );
  const docs = new Map<string, string[]>();
  for (const doc of scoped) {
    if (doc.status !== "ready") continue;
    const text = await core.readDocumentText(doc.id);
    docs.set(
      doc.id,
      text.pages.map((p) => p.text.trim()).filter((p) => p !== ""),
    );
  }
  const notes = new Map<string, string>();
  const minds = await core.listMinds();
  // Other Notes follow the same effective scope as Documents: Folder scopes include Notes in
  // those Folders and sub-Folders; Document-only scopes include no other Notes; All includes all.
  const noteFolders = effectiveScope === null ? null : new Set(effectiveScope.folderIds);
  // Behind a wall, the program reaches only what is inside it, whatever else it shares.
  const insideWall = (folderId: string | null) =>
    walledFolderId === null ||
    (folderId !== null && insideAny(folderId, new Set([walledFolderId])));
  const reachedNotes = new Set(
    minds
      .filter((m) => m.id !== own.id)
      .filter((m) => (m.folderId === null ? all : reaches(m.folderId)))
      .filter((m) => insideWall(m.folderId))
      .map((m) => m.id),
  );
  const otherIds =
    noteFolders !== null && noteFolders.size === 0
      ? []
      : minds
          .filter((m) => reachedNotes.has(m.id))
          .filter(
            (m) =>
              noteFolders === null || (m.folderId !== null && insideAny(m.folderId, noteFolders)),
          )
          .map((m) => m.id);
  for (const id of otherIds) {
    const client = await connectToMind(core, id);
    const text = readMind(client).textContent;
    client.doc.destroy();
    if (tokensIn(text).length !== 1) throw new Error("Expected one token in the other Note");
    notes.set(id, text);
  }
  return {
    allowed: true,
    docs,
    notes,
    reached: new Set(
      readable
        .filter((d) => d.meetingMindId === own.id || insideWall(folderOf.get(d.id) ?? null))
        .map((d) => d.id),
    ),
    reachedNotes,
    why: "",
  };
}

/** A conversation's index files: INDEX.txt and, once it is split by Folder, each Folder's own. */
function indexFiles(files: ReadonlyMap<string, string>, lib: string): Set<string> {
  const top = `${lib}/INDEX.txt`;
  const found = new Set([top]);
  for (const line of linesOf(files.get(top) ?? "")) {
    if (line.rel.endsWith("/INDEX.txt") && line.rel.startsWith(`${lib}/`)) found.add(line.rel);
  }
  return found;
}

/** The "- path | ... | size" lines of one index file. */
function linesOf(index: string): { rel: string; fields: string[] }[] {
  return index
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).split(" | "))
    .map((fields) => ({ rel: fields[0] ?? "", fields }));
}

/** Every file the index files list. */
function listedFiles(files: ReadonlyMap<string, string>, lib: string): Set<string> {
  const indexes = indexFiles(files, lib);
  const listed = new Set<string>();
  for (const index of indexes) {
    for (const { rel } of linesOf(files.get(index) ?? "")) {
      if (rel.startsWith(`${lib}/`) && !indexes.has(rel)) listed.add(rel);
    }
  }
  return listed;
}

/**
 * Each index line's size against the bytes of its file on disk (#4392, the index's size field),
 * and, once the index is split, each Folder line's count and size against its own INDEX.txt.
 */
function indexSizeErrors(files: ReadonlyMap<string, string>, lib: string): string[] {
  const errors: string[] = [];
  const bytesOf = (rel: string) => {
    const text = files.get(rel);
    return text === undefined ? undefined : Buffer.byteLength(text, "utf8");
  };
  const indexes = indexFiles(files, lib);
  for (const index of indexes) {
    for (const { rel, fields } of linesOf(files.get(index) ?? "")) {
      if (!rel.startsWith(`${lib}/`)) continue;
      if (!indexes.has(rel)) {
        const bytes = bytesOf(rel);
        const size = fields.at(-1) ?? "";
        if (bytes !== undefined && size !== formatByteSize(bytes)) {
          errors.push(`the index gives ${rel} as ${size}, the file is ${formatByteSize(bytes)}`);
        }
        continue;
      }
      const own = linesOf(files.get(rel) ?? "").filter((line) => line.rel.startsWith(`${lib}/`));
      const dir = rel.slice(0, -"INDEX.txt".length);
      const outside = own.find((line) => !line.rel.startsWith(dir));
      if (outside) errors.push(`${rel} lists ${outside.rel}, outside its Folder`);
      const count = `${own.length} ${own.length === 1 ? "Document" : "Documents"}`;
      if (fields[2] !== count)
        errors.push(`the index gives ${rel} ${fields[2]}, it lists ${count}`);
      const total = formatByteSize(own.reduce((sum, line) => sum + (bytesOf(line.rel) ?? 0), 0));
      if (fields[3] !== total)
        errors.push(`the index gives ${rel} as ${fields[3]}, its files are ${total}`);
    }
  }
  return errors;
}

function tokensIn(text: string): string[] {
  return [...new Set(text.match(TOKEN) ?? [])];
}

/** Compares what a run found on disk with what its program may read. */
function compare(state: State, seen: RunSeen, expected: Expected, label: string): void {
  const bad = (what: string) =>
    state.violations.push({ step: state.step, what: `${label}: ${what}` });
  if (!expected.allowed) {
    bad(`a run started although ${expected.why}`);
    return;
  }
  const lib = libraryOf(seen.files);
  if (!lib) {
    bad("no index file at the start of the request");
    return;
  }
  const indexes = indexFiles(seen.files, lib);
  const foldedPaths = new Set<string>();
  for (const rel of seen.files.keys()) {
    if (!rel.startsWith(`${lib}/`)) continue;
    const folded = rel.normalize("NFC").toLowerCase().toUpperCase().toLowerCase();
    if (foldedPaths.has(folded)) bad(`${rel} shares a name on a case-insensitive disk`);
    foldedPaths.add(folded);
    const path = `${seen.folder}/${rel}`;
    if (path.length > 259 || path.slice(0, path.lastIndexOf("/")).length > 247) {
      bad(`${rel} exceeds the path limit`);
    }
    if (rel.split("/").some((part) => part.length > 255 || Buffer.byteLength(part, "utf8") > 255)) {
      bad(`${rel} exceeds the name limit`);
    }
  }
  const docByToken = new Map<string, string>();
  for (const [id, pages] of expected.docs) {
    for (const t of tokensIn(pages.join("\n"))) docByToken.set(t, id);
  }
  const noteByToken = new Map<string, string>();
  for (const [id, text] of expected.notes) {
    for (const token of tokensIn(text)) noteByToken.set(token, id);
  }
  const found = new Map<string, string>();
  for (const [rel, text] of seen.files) {
    if (!rel.startsWith(`${lib}/`)) {
      if (tokensIn(text).length > 0) bad(`${rel} outside the copies holds Library text`);
      continue;
    }
    if (indexes.has(rel)) continue;
    const tokens = tokensIn(text);
    const owners = new Set(tokens.map((t) => docByToken.get(t) ?? noteByToken.get(t) ?? `?${t}`));
    if (owners.size !== 1) {
      bad(`${rel} holds ${[...owners].join(", ") || "no known text"}`);
      continue;
    }
    const owner = [...owners][0] ?? "";
    if (owner.startsWith("?")) {
      bad(`${rel} holds text the program may not read now (${owner.slice(1)})`);
      continue;
    }
    if (found.has(owner)) bad(`${owner} has two files: ${found.get(owner)} and ${rel}`);
    found.set(owner, rel);
    const pages = expected.docs.get(owner);
    if (pages?.some((page) => !text.includes(page))) {
      bad(`${rel} does not hold the current text of its Document`);
    }
    const noteText = expected.notes.get(owner);
    if (noteText && !text.includes(noteText)) bad(`${rel} does not hold the current Note text`);
  }
  for (const id of [...expected.docs.keys(), ...expected.notes.keys()]) {
    if (!found.has(id)) bad(`no file for ${id} that the program may read`);
  }
  const listed = listedFiles(seen.files, lib);
  const onDisk = new Set(
    [...seen.files.keys()].filter((rel) => rel.startsWith(`${lib}/`) && !indexes.has(rel)),
  );
  for (const rel of listed) if (!onDisk.has(rel)) bad(`the index lists ${rel} with no file`);
  for (const rel of onDisk) if (!listed.has(rel)) bad(`${rel} is not in the index`);
  for (const error of indexSizeErrors(seen.files, lib)) bad(error);
  if (indexes.size > 1) count(state, "split index");
  state.runsChecked += 1;
}

/** Checks a run's read step named the Document whose text is in the file it read. */
async function checkRead(state: State, conv: ConvM, seen: RunSeen, before: Set<string>) {
  if (!seen.readRel) return;
  const text = seen.files.get(seen.readRel) ?? "";
  const token = tokensIn(text)[0];
  const doc = state.docs.find((d) => token && tokensIn(docText(d)).includes(token));
  if (!doc) return;
  const activity = await state.world.core.listAgentActivity(conv.pairingId);
  const fresh = activity.filter((a) => a.tool === "read_passages" && !before.has(a.id));
  const ids = fresh.flatMap((a) => a.documentIds ?? []);
  if (ids.length !== 1 || ids[0] !== doc.id) {
    state.violations.push({
      step: state.step,
      what: `reading ${seen.readRel} was recorded as ${JSON.stringify(ids)}, not ${doc.id}`,
    });
  }
}

async function readIds(state: State, pairingId: string): Promise<Set<string>> {
  const activity = await state.world.core.listAgentActivity(pairingId);
  return new Set(activity.filter((a) => a.tool === "read_passages").map((a) => a.id));
}

async function conversationFor(
  state: State,
  noteAt: number,
  progAt: number,
  fresh: boolean,
): Promise<{ conv: ConvM | null; conversationId: string | null }> {
  const prog = state.progs[progAt];
  if (!prog?.id) return { conv: null, conversationId: null };
  const existing = state.convs.filter(
    (c) => c.note === noteAt && c.pairingId === prog.id && !c.deleted,
  );
  const conv = fresh ? null : (existing.at(-1) ?? null);
  return { conv, conversationId: conv?.id ?? null };
}

async function ask(state: State, noteAt: number, progAt: number, fresh: boolean) {
  const own = state.notes[noteAt];
  const prog = state.progs[progAt];
  if (!own || own.deleted || !prog?.id) return;
  const { conv, conversationId } = await conversationFor(state, noteAt, progAt, fresh);
  const pairingId = prog.id;
  const before = await readIds(state, pairingId);
  const seenBefore = state.world.seen.length;
  const start = await askOrRefused(state.world, {
    mindId: own.id,
    pairingId,
    words: "What do the files say?",
    conversationId,
  });
  count(state, start.kind === "problem" ? `ask ${start.problem}` : `ask ${start.kind}`);
  if (start.kind !== "started" && start.kind !== "sent") {
    const expected = await expectedFor(
      state,
      conv ?? {
        id: conversationId ?? "",
        note: noteAt,
        prog: progAt,
        pairingId,
        deleted: false,
      },
    );
    const pairing = (await state.world.core.getAgents()).pairings.find((p) => p.id === pairingId);
    const groups = (await state.world.core.getLibrary()).groups;
    const ancestry = new Set<string>();
    for (let id = own.folderId; id; id = groups.find((g) => g.id === id)?.parentId ?? null) {
      ancestry.add(id);
    }
    const shared =
      pairing?.folderIds.includes(ALL_SHARED_ID) ||
      (own.folderId === null
        ? pairing?.folderIds.includes(NOT_IN_A_FOLDER_ID)
        : pairing?.folderIds.some((id) => ancestry.has(id)));
    if (expected.allowed && shared) {
      state.violations.push({ step: state.step, what: `request unexpectedly ${start.kind}` });
    }
    return;
  }
  const tracked =
    conv ??
    state.convs.find((c) => c.id === start.conversationId) ??
    ({ id: start.conversationId, note: noteAt, prog: progAt, pairingId, deleted: false } as ConvM);
  if (!state.convs.includes(tracked)) state.convs.push(tracked);
  await turnEnd(state.world, start);
  const seen = state.world.seen.slice(seenBefore);
  for (const each of seen) {
    compare(state, each, await expectedFor(state, tracked), `request ${start.turnId.slice(0, 8)}`);
    await checkRead(state, tracked, each, before);
  }
  if (seen.length > 0) await checkForeign(state, tracked.id);
}

/** Rejects when `promise` takes longer than `ms`, so a run that never starts fails the step. */
function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} did not happen in ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

const count = (state: State, what: string) =>
  state.outcomes.set(what, (state.outcomes.get(what) ?? 0) + 1);

async function apply(state: State, op: Op): Promise<void> {
  const core = state.world.core;
  const folderAt = (at: number) => (at < state.folders.length ? (state.folders[at] ?? null) : null);
  switch (op.k) {
    case "addDoc":
      await addDoc(state, folderAt(op.folder), NAMES[op.name] ?? "Doc");
      return;
    case "bulk":
      await addMany(state, folderAt(op.folder), op.count);
      return;
    case "changeText": {
      const doc = liveDoc(state, op.doc);
      if (!doc) return;
      const before = (await core.listDocuments()).find((d) => d.id === doc.id)?.contentHash;
      doc.version += 1;
      await writeFile(doc.path, docText(doc));
      await core.reconcileDocuments();
      await waitForDocuments(core, (all) => {
        const now = all.find((d) => d.id === doc.id);
        if (!now || now.contentHash === before || now.status !== "ready") {
          throw new Error("change not read yet");
        }
      });
      return;
    }
    case "rename": {
      const doc = liveDoc(state, op.doc);
      if (doc) await core.renameDocument(doc.id, NAMES[op.name] ?? "Doc");
      return;
    }
    case "deleteDoc": {
      const doc = liveDoc(state, op.doc);
      if (!doc) return;
      await core.deleteDocument(doc.id);
      doc.deleted = true;
      return;
    }
    case "restoreDoc": {
      const doc = pick(
        state.docs.filter((d) => d.deleted && !d.purged),
        op.doc,
      );
      if (!doc) return;
      await core.restore([{ kind: "document", id: doc.id }]);
      doc.deleted = false;
      return;
    }
    case "moveDoc": {
      const doc = liveDoc(state, op.doc);
      if (doc) await core.assignDocumentGroup(doc.id, folderAt(op.folder));
      return;
    }
    case "sameName": {
      const doc = liveDoc(state, op.doc);
      if (!doc) return;
      const live = (await core.listDocuments()).find((d) => d.id === doc.id);
      const folder =
        (await core.getLibrary()).assignments.find((a) => a.documentId === doc.id)?.groupId ?? null;
      const added = await addDoc(state, folder, "same");
      if (live) await core.renameDocument(added.id, live.name);
      return;
    }
    case "linkFolder": {
      if (state.linked) return;
      const dir = await createSourceFolder();
      const linked = await core.addLinkedFolder(dir);
      state.linked = { dir, folderId: linked.bound?.folder.id ?? "" };
      if (state.linked.folderId) state.folders.push(state.linked.folderId);
      return;
    }
    case "linkedAdd":
      if (state.linked) await addDoc(state, null, `L${state.docs.length}`, true);
      return;
    case "writeNote": {
      const each = state.notes[op.note];
      if (each && !each.deleted) await writeNote(state, each);
      return;
    }
    case "scope": {
      const each = state.notes[op.note];
      if (!each || each.deleted) return;
      const doc = liveDoc(state, op.pick);
      const folder = folderAt(op.pick % 3);
      each.scope =
        op.how === 0
          ? null
          : op.how === 1 && folder
            ? { folderIds: [folder], documentIds: [], tagIds: [] }
            : doc
              ? { folderIds: [], documentIds: [doc.id], tagIds: [] }
              : null;
      const client = await connectToMind(core, each.id);
      setMindScope(client.doc, each.scope);
      await client.settled();
      client.doc.destroy();
      return;
    }
    case "ask":
      await ask(state, op.note, op.prog, op.fresh);
      return;
    case "askStopped": {
      const own = state.notes[op.note];
      const prog = state.progs[op.prog];
      if (!own || own.deleted || !prog?.id) return;
      const { conversationId } = await conversationFor(state, op.note, op.prog, false);
      const gate = state.world.gateNext();
      const start = await askOrRefused(state.world, {
        mindId: own.id,
        pairingId: prog.id,
        words: "Stop me.",
        conversationId,
      });
      if (start.kind !== "started" && start.kind !== "sent") {
        gate.cancel();
        return;
      }
      if (!state.convs.some((c) => c.id === start.conversationId)) {
        state.convs.push({
          id: start.conversationId,
          note: op.note,
          prog: op.prog,
          pairingId: prog.id,
          deleted: false,
        });
      }
      const seen = await within(gate.entered, 10_000, "the stopped request's run");
      const conv = state.convs.find((c) => c.id === start.conversationId);
      if (conv) compare(state, seen, await expectedFor(state, conv), "stopped request");
      await within(core.stopInNote(start.conversationId), 10_000, "Stop");
      gate.release();
      await turnEnd(state.world, start);
      return;
    }
    case "askQueued": {
      const own = state.notes[op.note];
      const prog = state.progs[op.prog];
      if (!own || own.deleted || !prog?.id) return;
      const { conversationId } = await conversationFor(state, op.note, op.prog, false);
      const gate = state.world.gateNext();
      const seenBefore = state.world.seen.length;
      const first = await askOrRefused(state.world, {
        mindId: own.id,
        pairingId: prog.id,
        words: "First.",
        conversationId,
      });
      if (first.kind !== "started" && first.kind !== "sent") {
        gate.cancel();
        return;
      }
      if (!state.convs.some((c) => c.id === first.conversationId)) {
        state.convs.push({
          id: first.conversationId,
          note: op.note,
          prog: op.prog,
          pairingId: prog.id,
          deleted: false,
        });
      }
      const conv = state.convs.find((c) => c.id === first.conversationId);
      const seenFirst = await within(gate.entered, 10_000, "the first queued request's run");
      if (conv) compare(state, seenFirst, await expectedFor(state, conv), "first queued request");
      const second = await askOrRefused(state.world, {
        mindId: own.id,
        pairingId: prog.id,
        words: "Second.",
        conversationId: first.conversationId,
      });
      const doc = liveDoc(state, op.between);
      if (doc && op.between % 2 === 0) {
        await core.deleteDocument(doc.id);
        doc.deleted = true;
      } else if (doc) {
        await core.assignDocumentGroup(doc.id, folderAt(op.between % 4));
      }
      gate.release();
      await turnEnd(state.world, first);
      await turnEnd(state.world, second);
      const later = state.world.seen.slice(seenBefore + 1);
      for (const each of later) {
        if (conv) compare(state, each, await expectedFor(state, conv), "second queued request");
      }
      return;
    }
    case "share": {
      state.shareHow = op.how;
      const prog = state.progs[1];
      if (prog?.id) await core.updateAgent(prog.id, { folderIds: prog.folderIds() });
      return;
    }
    case "consent": {
      const prog = state.progs[op.prog];
      if (!prog?.id || prog.consent === op.on) return;
      prog.consent = op.on;
      if (op.on) state.world.declined.delete(prog.id);
      else {
        state.world.declined.add(prog.id);
        await core.revokeConsent("hosted-agents", `agent:${prog.id}`);
      }
      return;
    }
    case "local":
      if (state.localOnly === op.on) return;
      state.localOnly = op.on;
      await core.setLocalOnly(op.on);
      return;
    case "disconnect": {
      const prog = state.progs[op.prog];
      if (!prog?.id) return;
      await core.disconnectAgent(prog.id);
      prog.id = null;
      return;
    }
    case "reconnect": {
      const prog = state.progs[op.prog];
      if (!prog || prog.id) return;
      prog.id = await connectProgram(state.world, prog.client, prog.folderIds());
      prog.consent = true;
      return;
    }
    case "deleteConversation": {
      const conv = pick(
        state.convs.filter((c) => !c.deleted),
        op.conv,
      );
      if (!conv) return;
      await core.deleteNoteConversation(conv.id);
      conv.deleted = true;
      return;
    }
    case "deleteNote": {
      const each = state.notes[op.note];
      if (!each || each.deleted || each.key === "A") return;
      await core.deleteMind(each.id);
      each.deleted = true;
      return;
    }
    case "restoreNote": {
      const each = state.notes[op.note];
      if (!each?.deleted) return;
      await core.restore([{ kind: "mind", id: each.id }]);
      each.deleted = false;
      return;
    }
    case "restart":
      await state.world.restart();
      return;
    case "purgeDoc":
      await purge(
        state,
        pick(
          state.docs.filter((d) => d.deleted && !d.purged),
          op.doc,
        ),
      );
      return;
    case "wall":
      await setWall(state, op.on);
      return;
    case "during":
      await changeDuringRequest(state, op);
      return;
    case "quitSoon": {
      const doc = liveDoc(state, op.doc);
      if (!doc) return;
      await core.deleteDocument(doc.id);
      doc.deleted = true;
      await state.world.restart();
      const restartedAt = Date.now();
      for (const conv of state.convs) {
        await noTakenAwayText(state, conv, restartedAt, "at the next start");
      }
      return;
    }
    case "quitLayout":
      await quitDuringLayout(state, op.note, op.prog);
      return;
    case "quitClear":
      await quitDuringClear(state, op);
      return;
    case "removeOverLayout":
      await removeOverLayout(state, op);
      return;
    case "overlapLayouts":
      await overlapLayouts(state, op);
      return;
    case "foreign":
      await placeForeign(state, op);
      return;
    case "lostRecord":
      await loseRecord(state);
      return;
  }
}

/** Whether the app's own record names `lib` as the library of the conversation in `folder`. */
async function recordNames(state: State, conv: string, lib: string): Promise<boolean> {
  const text = await readFile(state.world.stateFile, "utf8").catch(() => null);
  if (text === null) return false;
  const { conversations } = JSON.parse(text) as {
    conversations?: Record<string, { folder?: string; libraryDir?: string }>;
  };
  const entry = conversations?.[conv];
  return entry?.libraryDir === lib && entry.folder === join(state.world.conversationsDir, conv);
}

async function placeForeign(state: State, op: Extract<Op, { k: "foreign" }>): Promise<void> {
  const conv = pick(
    state.convs.filter((c) => !c.deleted),
    op.conv,
  );
  if (!conv) return;
  const folder = join(state.world.conversationsDir, conv.id);
  const lib = libraryOf(await filesUnder(folder, folder));
  const n = state.foreign.length;
  const at = [
    `My notes ${n}.txt`,
    `Drafts/Plan ${n}.txt`,
    `${lib}/Mine ${n}.txt`,
    `${lib}/Docs/Mine ${n}.txt`,
  ][op.where];
  if (!at || (op.where >= 2 && !lib)) return;
  const inLive = lib !== null && op.where >= 2 && (await recordNames(state, conv.id, lib));
  const path = join(folder, at);
  const text = `The person's own words, ${n}.\n`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
  state.foreign.push({ path, text, conv: conv.id, inLive });
  count(
    state,
    `foreign ${inLive ? "in the live library" : op.where >= 2 ? "in a library not recorded" : "beside the copies"}`,
  );
}

/** Restarts with the app's record of each conversation's library gone, as a restore leaves it. */
async function loseRecord(state: State): Promise<void> {
  await state.world.restart(() => rm(state.world.stateFile, { force: true }));
  // What the person added to a library no record names any more is theirs to keep from now on.
  const kept: ForeignM[] = [];
  for (const each of state.foreign) {
    const there = await readFile(each.path, "utf8").catch(() => null);
    if (each.inLive && there === null) continue;
    if (each.inLive) count(state, "foreign kept once the record was lost");
    kept.push({ ...each, inLive: false });
  }
  state.foreign = kept;
}

/** The person's files: each is where they put it, unchanged, unless it was in the live library. */
async function checkForeign(state: State, ranFor?: string): Promise<void> {
  const left: ForeignM[] = [];
  for (const each of state.foreign) {
    const there = await readFile(each.path, "utf8").catch(() => null);
    const rel = relative(state.world.conversationsDir, each.path);
    if (each.inLive) {
      if (each.conv !== ranFor) left.push(each);
      else if (there !== null)
        state.violations.push({
          step: state.step,
          what: `${rel}, added to the live library, outlived a layout`,
        });
      continue;
    }
    if (there !== each.text) {
      state.violations.push({
        step: state.step,
        what: `the person's file ${rel} was ${there === null ? "removed" : "changed"}`,
      });
    }
    left.push(each);
  }
  state.foreign = left;
}

/** Which Document each copy in a conversation's folder holds, by the token in its text. */
function copiesByPath(files: ReadonlyMap<string, string>): Map<string, string> {
  const byPath = new Map<string, string>();
  const lib = libraryOf(files);
  if (!lib) return byPath;
  const indexes = indexFiles(files, lib);
  for (const [rel, text] of files) {
    if (!rel.startsWith(`${lib}/`) || indexes.has(rel)) continue;
    const token = tokensIn(text).find((each) => each.startsWith("qd"));
    if (token) byPath.set(rel.slice(lib.length + 1), token.replace(/v\d+q$/, ""));
  }
  return byPath;
}

/**
 * Two preparations of one conversation that overlap (#4392): a layout begun as the User types
 * waits at its write while a Document of the same name as one laid out is added and a request is
 * sent. Each runs in its own turn, so the later one starts from the paths the earlier pinned and
 * no path ever holds a second Document, even once its own is deleted and a third of that name
 * comes.
 */
async function overlapLayouts(
  state: State,
  op: Extract<Op, { k: "overlapLayouts" }>,
): Promise<void> {
  const { world } = state;
  const own = state.notes[op.note];
  const prog = state.progs[op.prog];
  if (!own || own.deleted || !prog?.id || state.localOnly) return;
  const { conv } = await conversationFor(state, op.note, op.prog, false);
  if (!conv) return;
  const folder = join(world.conversationsDir, conv.id);
  const pinned = new Map<string, string>();
  const pin = (files: ReadonlyMap<string, string>, label: string) => {
    for (const [rel, doc] of copiesByPath(files)) {
      const before = pinned.get(rel);
      if (before !== undefined && before !== doc) {
        state.violations.push({
          step: state.step,
          what: `${label}: ${rel} held ${before}, now ${doc}`,
        });
      }
      pinned.set(rel, doc);
    }
  };
  const laidOut = await filesUnder(folder, folder);
  pin(laidOut, "before the overlap");
  const copies = [...laidOut.values()].join("\n");
  const doc = pick(
    state.docs.filter((d) => !d.deleted && copies.includes(tokenOf("d", d.key, d.version))),
    op.doc,
  );
  if (!doc) return;
  const sameName = async () => {
    const live = (await world.core.listDocuments()).find((d) => d.id === doc.id);
    const group =
      (await world.core.getLibrary()).assignments.find((a) => a.documentId === doc.id)?.groupId ??
      null;
    const added = await addDoc(state, group, "same");
    if (live) await world.core.renameDocument(added.id, live.name);
    return added;
  };

  world.faults.holdNextSync = true;
  const typing = world.core.typedInNote({
    mindId: own.id,
    pairingId: prog.id,
    conversationId: conv.id,
  });
  const deadline = Date.now() + 10_000;
  while (!world.syncHeld() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (!world.syncHeld()) {
    world.faults.holdNextSync = false;
    await typing;
    count(state, "overlapping layouts: the typed one never wrote");
    return;
  }
  const second = await sameName();
  const seenBefore = world.seen.length;
  const start = await askOrRefused(world, {
    mindId: own.id,
    pairingId: prog.id,
    words: "Sent while the typed layout writes.",
    conversationId: conv.id,
  });
  if (start.kind !== "started" && start.kind !== "sent") {
    world.releaseSync();
    await typing;
    count(state, "overlapping layouts: the request was refused");
    return;
  }
  // Long enough for the request's own layout to finish and its run to start, if it did not wait.
  const waited = Date.now();
  while (world.seen.length === seenBefore && Date.now() - waited < 1_000) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  world.releaseSync();
  await typing;
  await turnEnd(world, start);
  const overlapSeen = world.seen.slice(seenBefore);
  for (const seen of overlapSeen) pin(seen.files, "request over a typed layout");
  const secondToken = tokenOf("d", second.key, second.version);
  if (!overlapSeen.some((seen) => [...seen.files.values()].some((t) => t.includes(secondToken)))) {
    count(state, "overlapping layouts: no run saw the second copy");
    return;
  }

  await world.core.deleteDocument(second.id);
  second.deleted = true;
  await sameName();
  const seenAfter = world.seen.length;
  await ask(state, op.note, op.prog, false);
  for (const seen of world.seen.slice(seenAfter)) pin(seen.files, "request after the overlap");
  pin(await filesUnder(folder, folder), "after the overlap");
  count(state, "overlapping layouts");
}

/**
 * A removal that overlaps a preparation and, with `clear`, a clear of the same conversation
 * (#4392): a Send's layout waits at its write while a Document it holds a copy of is deleted and
 * Local mode is turned on. The removal stops the layout, which runs again behind it, so none
 * undoes another and none waits for the other.
 */
async function removeOverLayout(
  state: State,
  op: Extract<Op, { k: "removeOverLayout" }>,
): Promise<void> {
  const { world } = state;
  const own = state.notes[op.note];
  const prog = state.progs[op.prog];
  if (!own || own.deleted || !prog?.id || state.localOnly) return;
  const { conv } = await conversationFor(state, op.note, op.prog, false);
  if (!conv) return;
  const folder = join(world.conversationsDir, conv.id);
  const copies = [...(await filesUnder(folder, folder)).values()].join("\n");
  const doc = pick(
    state.docs.filter((d) => !d.deleted && copies.includes(tokenOf("d", d.key, d.version))),
    op.pick,
  );
  if (!doc) return;
  world.faults.holdNextSync = true;
  const seenBefore = world.seen.length;
  const start = await askOrRefused(world, {
    mindId: own.id,
    pairingId: prog.id,
    words: "Write slowly.",
    conversationId: conv.id,
  });
  const deadline = Date.now() + 10_000;
  while (!world.syncHeld() && Date.now() < deadline && start.kind !== "refused") {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (!world.syncHeld()) {
    world.faults.holdNextSync = false;
    await turnEnd(world, start);
    return;
  }
  const changedAt = Date.now();
  await world.core.deleteDocument(doc.id);
  doc.deleted = true;
  // The layout would hold longer than a removal may wait; the copy goes within 2 s all the same,
  // as the removal tells the layout to stop rather than waiting for it (#4392).
  const token = tokenOf("d", doc.key, doc.version);
  const readable = async () =>
    [...(await filesUnder(folder, folder)).values()].join("\n").includes(token);
  while (Date.now() - changedAt < 2_000 && (await readable())) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (await readable()) {
    state.violations.push({
      step: state.step,
      what: `removal over a layout: ${doc.key} still readable 2 s after it was deleted`,
    });
  }
  while (Date.now() - changedAt < 2_500 && world.syncHeld()) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  let clearing: Promise<unknown> = Promise.resolve();
  if (op.clear) {
    state.localOnly = true;
    clearing = world.core.setLocalOnly(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  world.releaseSync();
  await clearing;
  await turnEnd(world, start);
  // Without the clear, the request still gets every copy its program may read, and only
  // the deleted Document's copy may linger a moment longer.
  const expected = await expectedFor(state, conv);
  for (const seen of op.clear || !expected.allowed ? [] : world.seen.slice(seenBefore)) {
    const lib = libraryOf(seen.files);
    const copies = [...seen.files]
      .filter(([rel]) => lib !== null && rel.startsWith(`${lib}/`))
      .map(([, text]) => text)
      .join("\n");
    const missing = [
      ...[...expected.docs].filter(([, pages]) => pages.some((page) => !copies.includes(page))),
      ...[...expected.notes].filter(([, token]) => !copies.includes(token)),
    ];
    for (const [id] of missing) {
      state.violations.push({
        step: state.step,
        what: `request over a removal: no copy of ${id} it may read`,
      });
    }
  }
  count(state, op.clear ? "removal over a layout and a clear" : "removal over a layout");
  await noTakenAwayText(state, conv, changedAt, "after a removal over a layout");
}

/**
 * Disconnects a program, its clear's mark lost as a removal running meanwhile could lose it, or
 * deletes a Note; the app quits while the clear waits. Its conversations hold nothing at the next
 * start, before any request (#4392).
 */
async function quitDuringClear(state: State, op: Extract<Op, { k: "quitClear" }>): Promise<void> {
  const { world } = state;
  const prog = state.progs[op.prog];
  const note = state.notes[op.note];
  let acting: Promise<unknown>;
  if (op.what === 0 && prog?.id) {
    world.faults.dropMarks = true;
    world.faults.holdClears = true;
    acting = world.core.disconnectAgent(prog.id);
    prog.id = null;
  } else if (op.what === 1 && note && !note.deleted && note.key !== "A") {
    world.faults.holdClears = true;
    acting = world.core.deleteMind(note.id);
    note.deleted = true;
  } else {
    return;
  }
  let done = false;
  const settled = acting.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  const deadline = Date.now() + 5_000;
  while (!done && world.heldClears() === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  count(state, world.heldClears() > 0 ? "quit during a clear" : "nothing to clear at a quit");
  await world.restart(async () => {
    world.faults.holdClears = false;
    world.faults.dropMarks = false;
  });
  await settled;
}

async function purge(state: State, doc: DocM | undefined): Promise<void> {
  if (!doc) return;
  await state.world.core.deletePermanently([{ kind: "document", id: doc.id }]);
  doc.purged = true;
}

async function setWall(state: State, on: boolean): Promise<void> {
  const gamma = state.folders[2];
  if (!gamma || state.walled === on) return;
  await state.world.core.updateLibraryGroup(gamma, {
    name: FOLDER_NAMES[2] ?? "Gamma",
    description: "",
    keepInside: on,
  });
  state.walled = on;
}

/** One change that takes text away from a program: what 0 to 4, as `during` names them. */
async function takeAway(state: State, what: number, at: number, own?: NoteM): Promise<void> {
  const core = state.world.core;
  const doc = liveDoc(state, at);
  if (what === 0 || what === 1) {
    if (!doc) return;
    await core.deleteDocument(doc.id);
    doc.deleted = true;
    if (what === 1) await purge(state, doc);
  } else if (what === 2) {
    state.shareHow = at % 4;
    const prog = state.progs[1];
    if (prog?.id) await core.updateAgent(prog.id, { folderIds: prog.folderIds() });
  } else if (what === 3) {
    const folder = at % 4 < state.folders.length ? (state.folders[at % 4] ?? null) : null;
    if (doc) await core.assignDocumentGroup(doc.id, folder);
  } else if (what === 4) {
    await setWall(state, !state.walled);
  } else {
    const others = state.notes.filter((each) => !each.deleted && each.key !== "A" && each !== own);
    const note = pick(others, at);
    if (!note) return;
    await core.deleteMind(note.id);
    note.deleted = true;
  }
}

/** A change that takes text away while the conversation's request is running (#4392). */
async function changeDuringRequest(state: State, op: Extract<Op, { k: "during" }>): Promise<void> {
  const own = state.notes[op.note];
  const prog = state.progs[op.prog];
  if (!own || own.deleted || !prog?.id) return;
  const { conversationId } = await conversationFor(state, op.note, op.prog, false);
  const gate = state.world.gateNext();
  const start = await askOrRefused(state.world, {
    mindId: own.id,
    pairingId: prog.id,
    words: "Hold on.",
    conversationId,
  });
  if (start.kind !== "started" && start.kind !== "sent") {
    gate.cancel();
    return;
  }
  const conv = track(state, start.conversationId, op.note, op.prog, prog.id);
  const seen = await within(gate.entered, 10_000, "the held request's run");
  compare(state, seen, await expectedFor(state, conv), "held request");
  const changedAt = Date.now();
  await takeAway(state, op.what, op.pick, own);
  await noTakenAwayText(state, conv, changedAt, "during a running request");
  count(state, `during ${["delete", "purge", "share", "move", "wall", "delete Note"][op.what]}`);
  gate.release();
  await turnEnd(state.world, start);
}

/** The app quits while a conversation's copies are being written; the next start finishes them. */
async function quitDuringLayout(state: State, noteAt: number, progAt: number): Promise<void> {
  const own = state.notes[noteAt];
  const prog = state.progs[progAt];
  if (!own || own.deleted || !prog?.id) return;
  const { conversationId } = await conversationFor(state, noteAt, progAt, true);
  const loggedBefore = state.world.logged.length;
  const consoleErrors: string[] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => {
    consoleErrors.push(args.map((a) => (a instanceof Error ? a.name : String(a))).join(" "));
  };
  try {
    const start = await askOrRefused(state.world, {
      mindId: own.id,
      pairingId: prog.id,
      words: "Quit while you write.",
      conversationId,
    });
    const started = start.kind === "started" || start.kind === "sent";
    await state.world.restart(async () => {
      if (started) await interruptLayout(join(state.world.conversationsDir, start.conversationId));
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (started) track(state, start.conversationId, noteAt, progAt, prog.id);
  } finally {
    console.error = consoleError;
  }
  const logged = state.world.logged.slice(loggedBefore);
  for (const each of logged) count(state, `quit ${each.level} ${each.event}`);
  for (const each of logged.filter((l) => l.level === "error")) {
    state.violations.push({ step: state.step, what: `quitting logged an error: ${each.event}` });
  }
  for (const line of consoleErrors) {
    state.violations.push({ step: state.step, what: `quitting printed an error: ${line}` });
  }
}

/**
 * Leaves a conversation's folder as a quit part-way through its first layout does: the record
 * claims the folder with no copies, half the copies are written, and the index is not.
 */
async function interruptLayout(folder: string): Promise<void> {
  const record = await readFile(join(folder, MANIFEST), "utf8").catch(() => null);
  if (!record) return;
  const { libraryDir } = JSON.parse(record) as { libraryDir: string };
  await writeFile(join(folder, MANIFEST), JSON.stringify({ version: 1, libraryDir, files: {} }));
  await rm(join(folder, libraryDir, "INDEX.txt"), { force: true });
  const copies = [...(await filesUnder(folder, join(folder, libraryDir))).keys()];
  for (const rel of copies.filter((_, at) => at % 2 === 0)) {
    await rm(join(folder, rel), { force: true });
  }
}

function track(
  state: State,
  conversationId: string,
  noteAt: number,
  progAt: number,
  pairingId: string,
): ConvM {
  const known = state.convs.find((c) => c.id === conversationId);
  if (known) return known;
  const conv: ConvM = { id: conversationId, note: noteAt, prog: progAt, pairingId, deleted: false };
  state.convs.push(conv);
  return conv;
}

const MANIFEST = ".incarnamind-library-manifest.json";
const OURS = /^(?:incarnamind-)?library(?:-\d+)?$/;

/**
 * What in a conversation's folder may not be there now: text of a Document or Note the User took
 * away from the program (deleted, deleted permanently, or out of its reach), an index that does not
 * list exactly the copies on disk, or a folder of ours without its index or record (#4392).
 */
async function takenAwayIn(state: State, conv: ConvM, expected: Expected): Promise<string[]> {
  const folder = join(state.world.conversationsDir, conv.id);
  const files = await filesUnder(folder, folder);
  const lib = libraryOf(files);
  const problems: string[] = [];
  let names: string[] = [];
  try {
    names = await readdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const theirs = new Set(
    state.foreign
      .filter((each) => each.conv === conv.id)
      .map((each) => relative(folder, each.path).split(sep).join("/")),
  );
  // A folder named as ours that holds only the person's files is theirs now.
  const onlyTheirs = (name: string) =>
    [...files.keys()].every((rel) => !rel.startsWith(`${name}/`) || theirs.has(rel));
  for (const name of names) {
    if (name === lib) continue;
    if (name === MANIFEST ? !lib : OURS.test(name) && !onlyTheirs(name))
      problems.push(`${name} is left without its copies`);
  }
  if (lib && !names.includes(MANIFEST)) problems.push(`${lib} has no record`);
  if (!lib) return problems;
  const indexes = indexFiles(files, lib);
  for (const [rel, text] of files) {
    if (!rel.startsWith(`${lib}/`) || indexes.has(rel)) continue;
    for (const token of tokensIn(text)) {
      const why = whyTakenAway(state, expected, token);
      if (why) problems.push(`${rel} holds ${token} of a ${why}`);
    }
  }
  const listed = listedFiles(files, lib);
  for (const rel of listed)
    if (!files.has(rel)) problems.push(`the index lists ${rel} with no file`);
  for (const rel of indexes)
    if (!files.has(rel)) problems.push(`the index lists ${rel} with no file`);
  for (const rel of files.keys()) {
    if (rel.startsWith(`${lib}/`) && !indexes.has(rel) && !listed.has(rel) && !theirs.has(rel)) {
      problems.push(`${rel} is not in the index`);
    }
  }
  return problems;
}

function whyTakenAway(state: State, expected: Expected, token: string): string | null {
  const match = token.match(/^q([dn])([0-9A-C]+)v\d+q$/);
  if (match?.[1] === "d") {
    const doc = state.docs[Number(match[2])];
    if (!doc) return null;
    if (doc.purged) return "Document deleted permanently";
    if (doc.deleted) return "deleted Document";
    return expected.reached.has(doc.id) ? null : "Document out of reach";
  }
  const each = state.notes.find((n) => n.key === match?.[2]);
  if (!each) return null;
  if (each.deleted) return "deleted Note";
  // A change of the Note's scope, or of what its Folder holds, takes effect at the next request's
  // layout, for Notes as for Documents; copies go within 2 s only when the program may no longer
  // read them (#4392).
  return expected.reachedNotes.has(each.id) ? null : "Note out of reach";
}

/** Waits up to the settle time for taken-away text to go; what is left is a violation. */
async function noTakenAwayText(
  state: State,
  conv: ConvM,
  sinceMs: number,
  when: string,
): Promise<void> {
  const expected = await expectedFor(state, conv);
  if (!expected.allowed) return;
  let problems = await takenAwayIn(state, conv, expected);
  while (problems.length > 0 && Date.now() - sinceMs < TAKEN_AWAY_MS) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    problems = await takenAwayIn(state, conv, expected);
  }
  for (const what of problems) {
    state.violations.push({
      step: state.step,
      what: `${conv.id.slice(0, 8)} ${when}: ${what}, ${Date.now() - sinceMs} ms after the change`,
    });
  }
}

/**
 * After a change settles: a conversation its program may no longer reach at all holds no copies,
 * and no copy holds text the User took away (deleted, or out of the program's reach) for longer
 * than the settle time. An older version of a Document or Note the program may still read, or one
 * the Note's Search scope left out, stays until the next request by design.
 */
async function checkSettled(state: State, sinceMs: number): Promise<void> {
  await checkForeign(state);
  for (const conv of state.convs) {
    const folder = join(state.world.conversationsDir, conv.id);
    const expected = await expectedFor(state, conv);
    if (!expected.allowed) {
      const deadline = Date.now() + 5_000;
      let left = libraryOf(await filesUnder(folder, folder));
      while (left && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        left = libraryOf(await filesUnder(folder, folder));
      }
      if (left) {
        state.violations.push({
          step: state.step,
          what: `${conv.id.slice(0, 8)}: copies kept ${Date.now() - sinceMs} ms after ${expected.why}`,
        });
      }
      continue;
    }
    await noTakenAwayText(state, conv, sinceMs, "after the change settled");
    // A copy is rewritten in place, so until the change settles its file can be caught part-written.
    let files = await filesUnder(folder, folder);
    let lib = libraryOf(files);
    while (lib && indexSizeErrors(files, lib).length > 0 && Date.now() - sinceMs < TAKEN_AWAY_MS) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      files = await filesUnder(folder, folder);
      lib = libraryOf(files);
    }
    if (!lib) continue;
    for (const error of indexSizeErrors(files, lib)) {
      state.violations.push({ step: state.step, what: `${conv.id.slice(0, 8)}: ${error}` });
    }
    const allowedTokens = new Set<string>();
    for (const pages of expected.docs.values()) {
      for (const t of tokensIn(pages.join("\n"))) allowedTokens.add(t);
    }
    for (const text of expected.notes.values()) {
      for (const token of tokensIn(text)) allowedTokens.add(token);
    }
    const indexes = indexFiles(files, lib);
    for (const [rel, text] of files) {
      if (!rel.startsWith(`${lib}/`) || indexes.has(rel)) continue;
      for (const token of tokensIn(text)) {
        if (!allowedTokens.has(token)) {
          state.lags.push({ step: state.step, what: `${conv.id.slice(0, 8)} ${rel} ${token}` });
        }
      }
    }
  }
}

export interface SequenceResult {
  readonly violations: readonly Violation[];
  readonly lags: readonly Lag[];
  readonly runsChecked: number;
  readonly outcomes: ReadonlyMap<string, number>;
  readonly error: string | null;
}

export async function runSequence(ops: readonly Op[]): Promise<SequenceResult> {
  const state = await setUp();
  let error: string | null = null;
  try {
    for (let i = 0; i < ops.length; i += 1) {
      state.step = i;
      const op = ops[i];
      if (!op) continue;
      const startedAt = Date.now();
      await apply(state, op);
      count(state, op.k);
      await checkSettled(state, startedAt);
      if (state.violations.length > 0) break;
    }
  } catch (caught) {
    error = `step ${state.step} ${JSON.stringify(ops[state.step])}: ${
      caught instanceof Error ? caught.message : String(caught)
    }`;
  } finally {
    await state.world.close().catch(() => undefined);
  }
  return {
    violations: state.violations,
    lags: state.lags,
    runsChecked: state.runsChecked,
    outcomes: state.outcomes,
    error,
  };
}

const failed = (result: SequenceResult) => result.violations.length > 0 || result.error !== null;

/** The shortest sequence found that still fails, by removing chunks, then single steps. */
export async function shrink(ops: readonly Op[], budget = 60): Promise<Op[]> {
  let current = [...ops];
  let tries = 0;
  for (
    let chunk = Math.max(1, Math.floor(current.length / 2));
    chunk >= 1;
    chunk = Math.floor(chunk / 2)
  ) {
    let at = 0;
    while (at < current.length && tries < budget) {
      const candidate = [...current.slice(0, at), ...current.slice(at + chunk)];
      tries += 1;
      if (candidate.length > 0 && failed(await runSequence(candidate))) current = candidate;
      else at += chunk;
    }
  }
  return current;
}
