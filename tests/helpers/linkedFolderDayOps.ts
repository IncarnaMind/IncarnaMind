/**
 * Seeded disk operations and User app operations for random days in a Linked folder.
 */
import { chmod, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { Core } from "../../src/core";
import {
  ALL_SHARED_ID,
  ANNOTATION_COLOURS,
  type CheckItem,
  CITATION_NODE,
  type Document,
} from "../../src/core/api";
import {
  buildFileBytes,
  bytesHash,
  CAN_CHMOD_BLOCK,
  type DayFileKind,
  type DayModel,
  type DiskFile,
  fsPathKey,
  KINDS,
  makeFileFacts,
  pickFreshRelPath,
  type RootState,
} from "./linkedFolderDayModel";
import { connectToMind } from "./mindClient";
import { editMind } from "./minds";

export interface RuntimeHandle {
  core: Core;
  dataDir: string;
  press: (item: CheckItem, again?: boolean) => Promise<boolean>;
  reopen: () => Promise<void>;
  waitQuiet: (label: string, expectWatcher?: boolean) => Promise<void>;
  scratchDir: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const liveRoots = (model: DayModel): RootState[] =>
  [model.roots.A, model.roots.B].filter((r) => r.linkedId !== null && r.movedAwayPath === null);

function liveEditableFiles(root: RootState): DiskFile[] {
  return [...root.files.values()].filter((f) => !f.unreadable && !f.empty && !f.deletedInApp);
}

function toggleAsciiCase(name: string): string | null {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 0; i < stem.length; i++) {
    const ch = stem[i] as string;
    const lower = ch.toLowerCase();
    const upper = ch.toUpperCase();
    if (lower !== upper) {
      const flipped = ch === lower ? upper : lower;
      return `${stem.slice(0, i)}${flipped}${stem.slice(i + 1)}${ext}`;
    }
  }
  return null;
}

async function ensureWrite(root: RootState, relPath: string, bytes: Buffer): Promise<string> {
  const full = join(root.path, ...relPath.split("/"));
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, bytes);
  return full;
}

function noteChanged(model: DayModel, file: DiskFile, newBytes: Buffer, newVolatile: string): void {
  const newHash = bytesHash(newBytes);
  if (newHash !== file.sha256) model.realContentReads += 1;
  file.bytes = newBytes;
  file.sha256 = newHash;
  file.volatileLine = newVolatile;
}

export async function opAddFile(
  model: DayModel,
  root: RootState,
  opts: { kind?: DayFileKind; refSentence?: string; preferSubdir?: string } = {},
): Promise<string> {
  const kind = opts.kind ?? model.rng.pick(KINDS);
  const relPath = pickFreshRelPath(model, root, kind, opts.preferSubdir);
  const { title, stableLine, volatileLine } = makeFileFacts(model, opts.refSentence);
  const bytes = buildFileBytes(kind, title, stableLine, volatileLine);
  await ensureWrite(root, relPath, bytes);
  const file: DiskFile = {
    relPath,
    kind,
    bytes,
    sha256: bytesHash(bytes),
    stableLine,
    volatileLine,
    unreadable: false,
    empty: false,
    deletedInApp: false,
    docId: null,
    movedFolderId: null,
    notCited: false,
  };
  root.files.set(relPath, file);
  model.realContentReads += 1;
  return `add(${root.label}:${relPath})`;
}

export async function opSaveFile(
  model: DayModel,
  root: RootState,
  mode: "plain" | "atomic" | "delete-create" | "double",
): Promise<string | null> {
  const candidates = liveEditableFiles(root);
  if (candidates.length === 0) return null;
  const file = model.rng.pick(candidates);
  const full = join(root.path, ...file.relPath.split("/"));
  const sameWords = mode !== "double" && model.rng.next() < 0.35;

  const makeNext = () => {
    if (sameWords) return { bytes: file.bytes, volatileLine: file.volatileLine };
    const ver = model.nextVerNum++;
    const fee = 100 + ((ver * 17 + model.seed) % 900);
    const volatileLine = `Revision ${ver} updates the pilotage tariff to ${fee} copper coins.`;
    const bytes = buildFileBytes(
      file.kind,
      `Updated ${basename(file.relPath)}`,
      file.stableLine,
      volatileLine,
    );
    return { bytes, volatileLine };
  };

  if (mode === "plain") {
    const next = makeNext();
    await writeFile(full, next.bytes);
    noteChanged(model, file, next.bytes, next.volatileLine);
    return `savePlain(${root.label}:${file.relPath},same=${sameWords})`;
  }

  if (mode === "atomic") {
    const next = makeNext();
    const lockRel = file.relPath.includes("/")
      ? `${dirname(file.relPath)}/~$${basename(file.relPath)}`
      : `~$${basename(file.relPath)}`;
    const lockFull = join(root.path, ...lockRel.split("/"));
    const tmpFull = join(dirname(full), `.~WRL${model.nextVerNum}.tmp`);
    const hadLock = [...root.lockFiles.keys()].some(
      (each) => fsPathKey(each) === fsPathKey(lockRel),
    );
    if (!hadLock) await writeFile(lockFull, Buffer.from("lock"));
    await writeFile(tmpFull, next.bytes);
    await rename(tmpFull, full);
    if (!hadLock) await rm(lockFull, { force: true });
    noteChanged(model, file, next.bytes, next.volatileLine);
    return `saveAtomic(${root.label}:${file.relPath},same=${sameWords})`;
  }

  if (mode === "delete-create") {
    const next = makeNext();
    await rm(full, { force: true });
    await writeFile(full, next.bytes);
    noteChanged(model, file, next.bytes, next.volatileLine);
    return `saveDeleteCreate(${root.label}:${file.relPath},same=${sameWords})`;
  }

  // Two saves within a second: final version must win.
  const first = makeNext();
  await writeFile(full, first.bytes);
  noteChanged(model, file, first.bytes, first.volatileLine);
  await sleep(15);
  const second = makeNext();
  await writeFile(full, second.bytes);
  noteChanged(model, file, second.bytes, second.volatileLine);
  return `saveDouble(${root.label}:${file.relPath})`;
}

export async function opToggleLockFile(model: DayModel, root: RootState): Promise<string | null> {
  if (root.lockFiles.size > 0 && model.rng.next() < 0.5) {
    const rel = model.rng.pick([...root.lockFiles.keys()]);
    await rm(join(root.path, ...rel.split("/")), { force: true });
    root.lockFiles.delete(rel);
    return `rmLock(${root.label}:${rel})`;
  }
  const candidates = liveEditableFiles(root);
  if (candidates.length === 0) return null;
  const target = model.rng.pick(candidates);
  const dir = target.relPath.includes("/")
    ? target.relPath.slice(0, target.relPath.lastIndexOf("/"))
    : "";
  const lockRel = dir ? `${dir}/~$${basename(target.relPath)}` : `~$${basename(target.relPath)}`;
  const lockKey = fsPathKey(lockRel);
  for (const existing of root.lockFiles.keys()) {
    if (fsPathKey(existing) === lockKey) return null;
  }
  const lockBytes = Buffer.from(`office-lock-${model.nextVerNum++}`);
  await ensureWrite(root, lockRel, lockBytes);
  root.lockFiles.set(lockRel, lockBytes);
  return `addLock(${root.label}:${lockRel})`;
}

export async function opRenameFile(
  model: DayModel,
  root: RootState,
  caseOnly: boolean,
): Promise<string | null> {
  const candidates = liveEditableFiles(root);
  if (candidates.length === 0) return null;
  const file = model.rng.pick(candidates);
  const dir = file.relPath.includes("/")
    ? file.relPath.slice(0, file.relPath.lastIndexOf("/"))
    : "";
  let newRel: string;
  if (caseOnly) {
    const flipped = toggleAsciiCase(basename(file.relPath));
    if (!flipped) return null;
    newRel = dir ? `${dir}/${flipped}` : flipped;
    // On case-sensitive Linux, make sure newRel isn't already another file.
    if (root.files.has(newRel)) return null;
  } else {
    newRel = pickFreshRelPath(model, root, file.kind, dir);
  }
  const oldFull = join(root.path, ...file.relPath.split("/"));
  const newFull = join(root.path, ...newRel.split("/"));
  await mkdir(dirname(newFull), { recursive: true });
  await rename(oldFull, newFull);
  root.files.delete(file.relPath);
  file.relPath = newRel;
  root.files.set(newRel, file);
  return `${caseOnly ? "renameCase" : "rename"}(${root.label}:${newRel})`;
}

export async function opMoveToSubfolder(model: DayModel, root: RootState): Promise<string | null> {
  const candidates = liveEditableFiles(root);
  if (candidates.length === 0) return null;
  const file = model.rng.pick(candidates);
  const currentDir = file.relPath.includes("/")
    ? file.relPath.slice(0, file.relPath.lastIndexOf("/"))
    : "";
  const targets = [
    "",
    "archive",
    "2026/spring",
    "档案",
    "café".normalize("NFC"),
    "📁 filings",
  ].filter((d) => fsPathKey(d) !== fsPathKey(currentDir));
  const targetDir = model.rng.pick(targets);
  const newRel = targetDir ? `${targetDir}/${basename(file.relPath)}` : basename(file.relPath);
  const taken = new Set([...root.files.keys()].map(fsPathKey));
  if (taken.has(fsPathKey(newRel))) return null;

  const oldFull = join(root.path, ...file.relPath.split("/"));
  const newFull = join(root.path, ...newRel.split("/"));
  await mkdir(dirname(newFull), { recursive: true });
  await rename(oldFull, newFull);
  root.files.delete(file.relPath);
  file.relPath = newRel;
  root.files.set(newRel, file);
  return `moveSub(${root.label}:${newRel})`;
}

export async function opCopyFile(model: DayModel, root: RootState): Promise<string | null> {
  const candidates = liveEditableFiles(root);
  if (candidates.length === 0 || root.files.size >= 10) return null;
  const src = model.rng.pick(candidates);
  const newRel = pickFreshRelPath(model, root, src.kind);
  await ensureWrite(root, newRel, src.bytes);
  root.files.set(newRel, {
    relPath: newRel,
    kind: src.kind,
    bytes: Buffer.from(src.bytes),
    sha256: src.sha256,
    stableLine: src.stableLine,
    volatileLine: src.volatileLine,
    unreadable: false,
    empty: false,
    deletedInApp: false,
    docId: null,
    movedFolderId: null,
    notCited: false,
  });
  model.realContentReads += 1;
  return `copy(${root.label}:${src.relPath}->${newRel})`;
}

export async function opSwapTwoFiles(
  model: DayModel,
  root: RootState,
  scratchDir: string,
): Promise<string | null> {
  const candidates = liveEditableFiles(root);
  if (candidates.length < 2) return null;
  const first = candidates[0] as DiskFile;
  const second = candidates.find((f) => f.relPath !== first.relPath && f.kind === first.kind);
  if (!second) return null;

  const fullA = join(root.path, ...first.relPath.split("/"));
  const fullB = join(root.path, ...second.relPath.split("/"));
  const tmp = join(scratchDir, `swap-${model.nextVerNum++}.${first.kind}`);
  await rename(fullA, tmp);
  await rename(fullB, fullA);
  await rename(tmp, fullB);

  // Swap disk contents & metadata in the model at each path; docId is re-synced from Core after quiet.
  const aBytes = first.bytes;
  const aHash = first.sha256;
  const aStable = first.stableLine;
  const aVolatile = first.volatileLine;
  first.bytes = second.bytes;
  first.sha256 = second.sha256;
  first.stableLine = second.stableLine;
  first.volatileLine = second.volatileLine;
  second.bytes = aBytes;
  second.sha256 = aHash;
  second.stableLine = aStable;
  second.volatileLine = aVolatile;
  first.docId = null;
  second.docId = null;
  model.realContentReads += 2;
  return `swap(${root.label}:${first.relPath}<->${second.relPath})`;
}

export async function opDeleteAndPutBack(
  model: DayModel,
  root: RootState,
  rt: RuntimeHandle,
): Promise<string | null> {
  const candidates = liveEditableFiles(root);
  if (candidates.length <= 1) return null;
  const file = model.rng.pick(candidates);
  const full = join(root.path, ...file.relPath.split("/"));
  const sameWords = model.rng.next() < 0.5;
  await rm(full, { force: true });
  root.files.delete(file.relPath);
  await rt.waitQuiet(`deleteBeforePutBack(${file.relPath})`);

  if (sameWords) {
    await ensureWrite(root, file.relPath, file.bytes);
    root.files.set(file.relPath, file);
  } else {
    const ver = model.nextVerNum++;
    const volatileLine = `Returned version ${ver} sets new harbour dues at ${200 + ver} coins.`;
    const bytes = buildFileBytes(
      file.kind,
      `Returned ${basename(file.relPath)}`,
      file.stableLine,
      volatileLine,
    );
    await ensureWrite(root, file.relPath, bytes);
    file.bytes = bytes;
    file.sha256 = bytesHash(bytes);
    file.volatileLine = volatileLine;
    root.files.set(file.relPath, file);
    model.realContentReads += 1;
  }
  return `deleteAndPutBack(${root.label}:${file.relPath},same=${sameWords})`;
}

export async function opReplaceWithOtherKind(
  model: DayModel,
  root: RootState,
): Promise<string | null> {
  const candidates = liveEditableFiles(root);
  if (candidates.length === 0) return null;
  const file = model.rng.pick(candidates);
  const otherKinds = KINDS.filter((k) => k !== file.kind);
  const newKind = model.rng.pick(otherKinds);
  const oldExt = extname(file.relPath);
  const newRel = `${file.relPath.slice(0, file.relPath.length - oldExt.length)}.${newKind}`;
  const taken = new Set([...root.files.keys()].map(fsPathKey));
  if (taken.has(fsPathKey(newRel))) return null;

  const sameWords = model.rng.next() < 0.5;
  const ver = model.nextVerNum++;
  const volatileLine = sameWords
    ? file.volatileLine
    : `Converted kind ${newKind} rev ${ver} sets fee to ${300 + ver}.`;
  const bytes = buildFileBytes(newKind, `Kind ${newKind} ${ver}`, file.stableLine, volatileLine);

  await rm(join(root.path, ...file.relPath.split("/")), { force: true });
  await ensureWrite(root, newRel, bytes);
  root.files.delete(file.relPath);
  root.missingByKey.set(file.relPath, {
    docId: file.docId,
    notCited: file.notCited,
    movedFolderId: file.movedFolderId,
  });
  const prior = root.missingByKey.get(newRel);
  if (prior) root.missingByKey.delete(newRel);
  root.files.set(newRel, {
    relPath: newRel,
    kind: newKind,
    bytes,
    sha256: bytesHash(bytes),
    stableLine: file.stableLine,
    volatileLine,
    unreadable: false,
    empty: false,
    deletedInApp: false,
    docId: prior?.docId ?? null,
    movedFolderId: prior?.movedFolderId ?? null,
    notCited: prior?.notCited ?? false,
  });
  model.realContentReads += 1;
  return `replaceKind(${root.label}:${file.relPath}->${newRel})`;
}

export async function opUnreadableMoment(
  model: DayModel,
  root: RootState,
  rt: RuntimeHandle,
): Promise<string | null> {
  if (!CAN_CHMOD_BLOCK) return null;
  const candidates = liveEditableFiles(root);
  if (candidates.length === 0) return null;
  const file = model.rng.pick(candidates);
  const full = join(root.path, ...file.relPath.split("/"));
  await chmod(full, 0o000);
  file.unreadable = true;
  await rt.core.reconcileDocuments();
  await rt.waitQuiet(`unreadable(${file.relPath})`);
  await chmod(full, 0o644);
  file.unreadable = false;
  await rt.core.reconcileDocuments();
  return `unreadableMoment(${root.label}:${file.relPath})`;
}

export async function opEmptyMoment(
  model: DayModel,
  root: RootState,
  rt: RuntimeHandle,
): Promise<string | null> {
  const candidates = liveEditableFiles(root).filter((f) => f.kind !== "docx");
  if (candidates.length === 0) return null;
  const file = model.rng.pick(candidates);
  const full = join(root.path, ...file.relPath.split("/"));
  const saved = Buffer.from(file.bytes);
  await writeFile(full, Buffer.alloc(0));
  file.bytes = Buffer.alloc(0);
  file.sha256 = bytesHash(file.bytes);
  file.empty = true;
  model.realContentReads += 1;
  await rt.waitQuiet(`empty(${file.relPath})`);

  await writeFile(full, saved);
  file.bytes = saved;
  file.sha256 = bytesHash(saved);
  file.empty = false;
  model.realContentReads += 1;
  return `emptyMoment(${root.label}:${file.relPath})`;
}

export async function opRenameSubfolder(model: DayModel, root: RootState): Promise<string | null> {
  const subdirs = new Set<string>();
  for (const rel of root.files.keys()) {
    const slash = rel.indexOf("/");
    if (slash > 0) subdirs.add(rel.slice(0, slash));
  }
  if (subdirs.size === 0) return null;
  const oldTop = model.rng.pick([...subdirs]);
  const newTop = `moved-${model.nextVerNum++}`;
  const takenTop = new Set([...root.files.keys()].map((r) => fsPathKey(r.split("/")[0] ?? "")));
  if (takenTop.has(fsPathKey(newTop))) return null;

  await rename(join(root.path, oldTop), join(root.path, newTop));
  const updatedFiles = new Map<string, DiskFile>();
  for (const [rel, f] of root.files) {
    if (rel.startsWith(`${oldTop}/`)) {
      const nextRel = `${newTop}${rel.slice(oldTop.length)}`;
      f.relPath = nextRel;
      if (f.deletedInApp) {
        // Moving a file that was deleted in the app to a new path escapes `keepsOut` for its old path.
        f.deletedInApp = false;
        f.docId = null;
        f.notCited = false;
        f.movedFolderId = null;
        model.realContentReads += 1;
      }
      updatedFiles.set(nextRel, f);
    } else {
      updatedFiles.set(rel, f);
    }
  }
  root.files = updatedFiles;
  const updatedLocks = new Map<string, Buffer>();
  for (const [rel, b] of root.lockFiles) {
    if (rel.startsWith(`${oldTop}/`)) updatedLocks.set(`${newTop}${rel.slice(oldTop.length)}`, b);
    else updatedLocks.set(rel, b);
  }
  root.lockFiles = updatedLocks;
  return `renameSubdir(${root.label}:${oldTop}->${newTop})`;
}

export async function opMoveWholeFolder(
  model: DayModel,
  root: RootState,
  rt: RuntimeHandle,
): Promise<string | null> {
  if (!root.linkedId || root.movedAwayPath !== null || root.files.size === 0) return null;
  const relocate = model.rng.next() < 0.4;
  if (relocate) {
    const relocated = join(rt.scratchDir, `relocated-${root.label}-${model.nextVerNum++}`);
    if (process.platform === "win32") {
      await rt.core.close();
      await rename(root.path, relocated);
      root.path = await realpath(relocated);
      await rt.reopen();
    } else {
      await rename(root.path, relocated);
      root.path = await realpath(relocated);
    }
    await rt.core.locateLinkedFolder(root.linkedId, root.path);
    return `locateFolder(${root.label})`;
  }
  const away = join(rt.scratchDir, `away-${root.label}-${model.nextVerNum++}`);
  if (process.platform === "win32") {
    await rt.core.close();
    await rename(root.path, away);
    root.movedAwayPath = away;
    await rt.reopen();
    await rt.core.close();
    await rename(away, root.path);
    root.movedAwayPath = null;
    await rt.reopen();
    return `moveFolderAwayBack(${root.label})`;
  }
  await rename(root.path, away);
  root.movedAwayPath = away;
  await rt.waitQuiet(`folderAway(${root.label})`);
  await rename(away, root.path);
  root.movedAwayPath = null;
  return `moveFolderAwayBack(${root.label})`;
}

export async function opUnlinkAndLinkAgain(
  _model: DayModel,
  root: RootState,
  rt: RuntimeHandle,
): Promise<string | null> {
  if (!root.linkedId || root.movedAwayPath !== null) return null;
  await rt.core.removeLinkedFolder(root.linkedId);
  root.linkedId = null;
  root.missingByKey.clear();
  await rt.waitQuiet(`unlinked(${root.label})`);
  const added = await rt.core.addLinkedFolder(root.path);
  root.linkedId = added.id;
  return `unlinkRelink(${root.label})`;
}

export async function opTwoFolders(model: DayModel, rt: RuntimeHandle): Promise<string | null> {
  const { A, B } = model.roots;
  if (!A.linkedId || A.movedAwayPath !== null) return null;
  if (!B.linkedId) {
    await mkdir(B.path, { recursive: true });
    const added = await rt.core.addLinkedFolder(B.path);
    B.linkedId = added.id;
    await opAddFile(model, B);
    return `linkFolderB`;
  }
  if (B.movedAwayPath !== null) return null;
  const from = model.rng.next() < 0.6 ? A : B;
  const to = from === A ? B : A;
  const candidates = liveEditableFiles(from);
  if (candidates.length <= 1) return null;
  const src = model.rng.pick(candidates);

  if (model.rng.next() < 0.5) {
    // Move file between Linked folders A and B.
    const destRel = pickFreshRelPath(model, to, src.kind);
    const oldFull = join(from.path, ...src.relPath.split("/"));
    const newFull = join(to.path, ...destRel.split("/"));
    await mkdir(dirname(newFull), { recursive: true });
    await rename(oldFull, newFull);
    from.files.delete(src.relPath);
    src.relPath = destRel;
    src.docId = null;
    to.files.set(destRel, src);
    model.realContentReads += 1;
    return `moveBetween(${from.label}->${to.label}:${destRel})`;
  }
  // Copy identical words into the other Linked folder.
  if (to.files.size >= 8) return null;
  const destRel = pickFreshRelPath(model, to, src.kind);
  await ensureWrite(to, destRel, src.bytes);
  to.files.set(destRel, {
    relPath: destRel,
    kind: src.kind,
    bytes: Buffer.from(src.bytes),
    sha256: src.sha256,
    stableLine: src.stableLine,
    volatileLine: src.volatileLine,
    unreadable: false,
    empty: false,
    deletedInApp: false,
    docId: null,
    movedFolderId: null,
    notCited: false,
  });
  model.realContentReads += 1;
  return `copyBetween(${from.label}->${to.label}:${destRel})`;
}

export async function opClosedAppChanges(model: DayModel, rt: RuntimeHandle): Promise<string> {
  await rt.core.close();
  const root = model.roots.A;
  const sub: string[] = [];
  const count = 1 + Math.floor(model.rng.next() * 2);
  for (let i = 0; i < count; i++) {
    const roll = model.rng.next();
    let done: string | null = null;
    if (roll < 0.35) done = await opSaveFile(model, root, "plain");
    else if (roll < 0.65) done = await opRenameFile(model, root, false);
    else if (roll < 0.85) done = await opMoveToSubfolder(model, root);
    else done = await opAddFile(model, root);
    if (done) sub.push(done);
  }
  await rt.reopen();
  return `closed[${sub.join(",")}]`;
}

// --- User / App operations ---

function readyAvailableDocs(
  model: DayModel,
  docs: readonly Document[],
): { file: DiskFile; doc: Document }[] {
  const byPath = new Map<string, Document>();
  for (const d of docs) {
    if (d.path && d.fileStatus === "available" && d.status === "ready") {
      byPath.set(fsPathKey(d.path), d);
    }
  }
  const pairs: { file: DiskFile; doc: Document }[] = [];
  for (const root of liveRoots(model)) {
    for (const file of liveEditableFiles(root)) {
      const full = join(root.path, ...file.relPath.split("/"));
      const doc = byPath.get(fsPathKey(full));
      if (doc) pairs.push({ file, doc });
    }
  }
  return pairs;
}

export async function opHighlightAndComment(
  model: DayModel,
  rt: RuntimeHandle,
): Promise<string | null> {
  const docs = await rt.core.listDocuments();
  const pairs = readyAvailableDocs(model, docs);
  if (pairs.length === 0) return null;
  const { file, doc } = model.rng.pick(pairs);
  const onStable = model.rng.next() < 0.55;
  const quote = onStable ? file.stableLine : file.volatileLine;
  const colour = model.rng.pick(ANNOTATION_COLOURS);
  const note =
    model.rng.next() < 0.7 ? `User note ${model.nextVerNum++} on ${doc.name}` : undefined;
  const ann = await rt.core.createAnnotation({
    documentId: doc.id,
    parts: [{ unit: null, text: quote }],
    colour,
    ...(note !== undefined && { note }),
  });
  model.highlights.push({
    id: ann.id,
    docId: doc.id,
    quote: ann.quote,
    note: ann.note,
    colour: ann.colour,
    onStable,
  });
  return `highlight(${doc.name},stable=${onStable},note=${Boolean(note)})`;
}

export async function opCiteInNote(model: DayModel, rt: RuntimeHandle): Promise<string | null> {
  const docs = await rt.core.listDocuments();
  const pairs = readyAvailableDocs(model, docs).filter(({ doc }) => !doc.notCited);
  if (pairs.length === 0) return null;
  const { file, doc } = model.rng.pick(pairs);
  const onStable = model.rng.next() < 0.55;
  const quote = onStable ? file.stableLine : file.volatileLine;
  const cited = await rt.core.citeSelection({
    documentId: doc.id,
    parts: [{ unit: null, text: quote }],
    mindId: model.mindId,
  });
  if (cited.check !== "found") return null;

  // Append a paragraph with this Citation node into the Note so Citations are stored & retained.
  const client = await connectToMind(rt.core, model.mindId);
  editMind(client, (existing) => [
    ...existing,
    {
      type: "paragraph",
      content: [
        { type: "text", text: `${quote} ` },
        {
          type: CITATION_NODE,
          attrs: {
            passageId: cited.passageId ?? "",
            documentId: doc.id,
            documentName: doc.name,
            contentHash: cited.contentHash ?? doc.contentHash,
            pageFrom: cited.pageFrom,
            pageTo: cited.pageTo,
            location: cited.location,
            quote: cited.quote,
            check: cited.check,
            checkReason: cited.checkReason,
          },
        },
      ],
    },
  ]);
  await client.settled();
  model.citations.push({
    docId: doc.id,
    quote: cited.quote,
    contentHash: cited.contentHash ?? doc.contentHash,
    pageFrom: cited.pageFrom,
    pageTo: cited.pageTo,
    location: cited.location,
    onStable,
  });
  return `cite(${doc.name},stable=${onStable})`;
}

export async function opCheckFile(model: DayModel, rt: RuntimeHandle): Promise<string | null> {
  const docs = await rt.core.listDocuments();
  const pairs = readyAvailableDocs(model, docs);
  if (pairs.length < 2) return null;
  const { doc, file } = model.rng.pick(pairs);
  const sourceSnapshot = new Map<string, { hash: string; notCited: boolean }>();
  for (const each of docs) {
    if (each.fileStatus === "available" && each.status === "ready") {
      sourceSnapshot.set(each.id, { hash: each.contentHash, notCited: each.notCited });
    }
  }
  if (!(await rt.press({ kind: "file", documentId: doc.id }, true))) return null;
  // Replace any prior tracked check for this docId.
  model.fileChecks = model.fileChecks.filter((c) => c.docId !== doc.id);
  model.fileChecks.push({
    docId: doc.id,
    checkedHash: doc.contentHash,
    checkedLine: file.volatileLine,
    sourceSnapshot,
    mustBeOutdated: false,
  });
  return `checkFile(${doc.name})`;
}

export async function opCheckNote(model: DayModel, rt: RuntimeHandle): Promise<string | null> {
  const docs = await rt.core.listDocuments();
  const pairs = readyAvailableDocs(model, docs).filter(({ doc }) => !doc.notCited);
  if (pairs.length === 0) return null;
  const sourceSnapshot = new Map<string, { hash: string; notCited: boolean }>();
  for (const each of docs) {
    if (each.fileStatus === "available" && each.status === "ready") {
      sourceSnapshot.set(each.id, { hash: each.contentHash, notCited: each.notCited });
    }
  }
  const firstPair = pairs[0];
  if (!firstPair) return null;
  // Ensure the Note has at least one claim sentence from an available Document.
  const client = await connectToMind(rt.core, model.mindId);
  if (client.blocks.length === 0) {
    editMind(client, () => [
      { type: "paragraph", content: [{ type: "text", text: firstPair.file.stableLine }] },
    ]);
    await client.settled();
  }
  if (!(await rt.press({ kind: "note", mindId: model.mindId }, true))) return null;
  model.noteCheck = { mindId: model.mindId, sourceSnapshot, mustBeOutdated: false };
  return `checkNote`;
}

export async function opToggleDontCite(model: DayModel, rt: RuntimeHandle): Promise<string | null> {
  const docs = await rt.core.listDocuments();
  const pairs = readyAvailableDocs(model, docs);
  if (pairs.length === 0) return null;
  const { file, doc } = model.rng.pick(pairs);
  const next = !doc.notCited;
  await rt.core.setNotCited(doc.id, next);
  file.notCited = next;
  return `dontCite(${doc.name}=${next})`;
}

export async function opMoveDocFolder(model: DayModel, rt: RuntimeHandle): Promise<string | null> {
  const docs = await rt.core.listDocuments();
  const pairs = readyAvailableDocs(model, docs);
  if (pairs.length === 0) return null;
  const { file, doc } = model.rng.pick(pairs);
  const target = file.movedFolderId === model.otherFolderId ? null : model.otherFolderId;
  await rt.core.assignDocumentGroup(doc.id, target);
  file.movedFolderId = target;
  return `moveFolder(${doc.name}->${target ? "Other" : "none"})`;
}

export async function opDeleteOrRestoreInApp(
  model: DayModel,
  rt: RuntimeHandle,
): Promise<string | null> {
  if (model.deletedDocIds.size > 0 && model.rng.next() < 0.65) {
    const id = model.rng.pick([...model.deletedDocIds]);
    const deleted = await rt.core.listDeleted();
    if (!deleted.some((item) => item.kind === "document" && item.id === id)) {
      model.deletedDocIds.delete(id);
      return null;
    }
    await rt.core.restore([{ kind: "document", id }]);
    model.deletedDocIds.delete(id);
    for (const root of [model.roots.A, model.roots.B]) {
      for (const f of root.files.values()) {
        if (f.docId === id) f.deletedInApp = false;
      }
    }
    return `restoreDoc(${id.slice(0, 6)})`;
  }
  const docs = await rt.core.listDocuments();
  const pairs = readyAvailableDocs(model, docs);
  if (pairs.length <= 2) return null;
  const { file, doc } = model.rng.pick(pairs);
  await rt.core.deleteDocument(doc.id);
  file.deletedInApp = true;
  file.docId = doc.id;
  model.deletedDocIds.add(doc.id);
  return `deleteDoc(${doc.name})`;
}

export async function ensureAgentConnected(core: Core): Promise<void> {
  await core.setAgentsEnabled(true);
  const existing = await core.listAgentsToAsk(null);
  if (existing.some((p) => p.name === "Claude Code")) return;
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: false,
  });
}
