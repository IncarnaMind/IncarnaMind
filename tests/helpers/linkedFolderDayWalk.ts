/**
 * Seeded random-day driver and invariant verifier for Linked folders:
 * runs real disk and User operations under the real OS watcher, checks all 6 invariants
 * after every step, checks watcher-vs-reconcile parity, open-vs-closed parity, and
 * bounded extraction counts.
 */
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Core } from "../../src/core";
import type { CheckItem, Document } from "../../src/core/api";
import { checkingCore, resultsIn } from "./checkedFiles";
import { createTempDataFolder, manualClock } from "./core";
import { createSourceFolder, linkAndProcess, waitForProcessing } from "./documents";
import { connectToFileCheck } from "./fileChecks";
import {
  buildFileBytes,
  bytesHash,
  type DayModel,
  type DiskFile,
  fsPathKey,
  makeFileFacts,
  type RootState,
  walkRealDisk,
} from "./linkedFolderDayModel";
import {
  ensureAgentConnected,
  opAddFile,
  opCheckFile,
  opCheckNote,
  opCiteInNote,
  opClosedAppChanges,
  opCopyFile,
  opDeleteAndPutBack,
  opDeleteOrRestoreInApp,
  opEmptyMoment,
  opHighlightAndComment,
  opMoveDocFolder,
  opMoveToSubfolder,
  opMoveWholeFolder,
  opRenameFile,
  opRenameSubfolder,
  opReplaceWithOtherKind,
  opSaveFile,
  opSwapTwoFiles,
  opToggleDontCite,
  opToggleLockFile,
  opTwoFolders,
  opUnlinkAndLinkAgain,
  opUnreadableMoment,
  type RuntimeHandle,
} from "./linkedFolderDayOps";
import { connectToMind } from "./mindClient";
import { random } from "./random";

export interface LinkedFolderDayResult {
  seed: number;
  steps: string[];
  faults: string[];
  extractingEvents: number;
  realContentReads: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Snapshot of Library state for comparing watcher-settled vs reconcile or open vs closed. */
interface LibrarySnap {
  docs: {
    relOrPath: string;
    contentHash: string;
    fileStatus: string;
    status: string;
    notCited: boolean;
  }[];
}

function makeRoot(label: "A" | "B", path: string): RootState {
  return {
    label,
    path,
    movedAwayPath: null,
    linkedId: null,
    files: new Map(),
    lockFiles: new Map(),
    missingByKey: new Map(),
  };
}

function docRelForSnap(doc: Document, roots: readonly RootState[]): string {
  if (!doc.path) return `id:${doc.id}`;
  for (const r of roots) {
    const prefix = fsPathKey(r.path);
    const key = fsPathKey(doc.path);
    if (key.startsWith(`${prefix}/`)) return `${r.label}:${key.slice(prefix.length + 1)}`;
  }
  return fsPathKey(doc.path);
}

async function snapshotLibrary(core: Core, roots: readonly RootState[]): Promise<LibrarySnap> {
  const docs = await core.listDocuments();
  return {
    docs: docs
      .map((d) => ({
        relOrPath: docRelForSnap(d, roots),
        contentHash: d.contentHash,
        fileStatus: d.fileStatus,
        status: d.status,
        notCited: d.notCited,
      }))
      .sort(
        (a, b) =>
          a.relOrPath.localeCompare(b.relOrPath) || a.contentHash.localeCompare(b.contentHash),
      ),
  };
}

/**
 * Waits until the real watcher has settled and no Document or LinkedFolder is busy.
 * If `checkDiskMatch` is provided, waits until the Library reflects expected available files
 * (up to `timeoutMs`) so the OS watcher gets a fair chance before we verify invariants.
 */
async function waitUntilQuiet(core: Core, model: DayModel, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastBusyAt = Date.now();
  let nudged = false;
  while (Date.now() < deadline) {
    const [docs, folders] = await Promise.all([core.listDocuments(), core.listLinkedFolders()]);
    const busyDoc = docs.some(
      (d) => d.status === "queued" || d.status === "extracting" || d.status === "embedding",
    );
    const busyFolder = folders.some((f) => f.status === "scanning");
    if (busyDoc || busyFolder) {
      lastBusyAt = Date.now();
      await sleep(50);
      continue;
    }
    // Check whether the watcher has already caught up to the expected disk state.
    if (matchesDiskQuick(model, docs) && Date.now() - lastBusyAt >= 180) {
      return;
    }
    if (!nudged && Date.now() - lastBusyAt >= 2_500) {
      // Exercise the watcher's own focus/wake safety net (not reconcileDocuments) for delayed OS events.
      nudged = true;
      core.checkWatchedFolders();
      lastBusyAt = Date.now();
      await sleep(100);
      continue;
    }
    if (nudged && Date.now() - lastBusyAt >= 3_500) {
      return;
    }
    await sleep(60);
  }
}

function matchesDiskQuick(model: DayModel, docs: readonly Document[]): boolean {
  const byPath = new Map<string, Document[]>();
  for (const d of docs) {
    if (!d.path) continue;
    const key = fsPathKey(d.path);
    const list = byPath.get(key) ?? [];
    list.push(d);
    byPath.set(key, list);
  }
  for (const root of [model.roots.A, model.roots.B]) {
    if (!root.linkedId) continue;
    if (root.movedAwayPath !== null) {
      const rootDocs = docs.filter((d) => d.linkedFolderId === root.linkedId);
      if (rootDocs.some((d) => d.fileStatus !== "unavailable")) return false;
      continue;
    }
    const expectedKeys = new Set<string>();
    for (const file of root.files.values()) {
      if (file.deletedInApp) continue;
      const full = join(root.path, ...file.relPath.split("/"));
      const key = fsPathKey(full);
      expectedKeys.add(key);
      const matches = (byPath.get(key) ?? []).filter(
        (d) => d.linkedFolderId === root.linkedId && d.fileStatus !== "missing",
      );
      if (file.unreadable) {
        if (matches.length !== 1 || matches[0]?.fileStatus !== "unavailable") return false;
        continue;
      }
      const doc = matches[0];
      if (!doc || matches.length !== 1) return false;
      if (doc.fileStatus !== "available") return false;
      if (file.empty) {
        if (doc.status !== "no-text" && doc.status !== "failed") return false;
      } else if (doc.status !== "ready" || doc.contentHash !== file.sha256) {
        return false;
      }
    }
    // No stale available Document whose file is no longer on disk.
    for (const d of docs) {
      if (d.linkedFolderId !== root.linkedId) continue;
      if (d.fileStatus === "available" && (!d.path || !expectedKeys.has(fsPathKey(d.path)))) {
        return false;
      }
    }
  }
  return true;
}

/** Verifies Invariants 1, 2, 3, and 4 after a quiet step, recording any violation into `model.faults`. */
async function verifyInvariants(model: DayModel, core: Core, stepLabel: string): Promise<void> {
  const fail = (rule: string, detail: string) => {
    model.faults.push(`[${stepLabel}] ${rule}: ${detail}`);
  };

  // --- Rule 1: No User file was ever changed, renamed, or deleted by the app ---
  for (const root of [model.roots.A, model.roots.B]) {
    if (root.movedAwayPath !== null) continue;
    const actual = await walkRealDisk(root.path);
    const actualByKey = new Map<string, { rel: string; bytes: Buffer | null }>();
    for (const [rel, bytes] of actual) {
      if (basename(rel) === ".DS_Store") continue;
      actualByKey.set(fsPathKey(rel), { rel, bytes });
    }
    const expectedKeys = new Set<string>();
    for (const file of root.files.values()) {
      const key = fsPathKey(file.relPath);
      expectedKeys.add(key);
      const seen = actualByKey.get(key);
      if (!seen) {
        fail("R1-disk-missing", `${root.label}:${file.relPath} vanished from disk`);
        continue;
      }
      if (!file.unreadable) {
        if (seen.bytes === null || !seen.bytes.equals(file.bytes)) {
          fail("R1-disk-altered", `${root.label}:${file.relPath} bytes altered on disk`);
        }
      }
    }
    for (const [lockRel, lockBytes] of root.lockFiles) {
      const key = fsPathKey(lockRel);
      expectedKeys.add(key);
      const seen = actualByKey.get(key);
      if (!seen?.bytes?.equals(lockBytes)) {
        fail("R1-lock-altered", `${root.label}:${lockRel} missing or altered`);
      }
    }
    for (const [key, seen] of actualByKey) {
      if (!expectedKeys.has(key)) {
        fail("R1-extra-file", `unexpected file on disk: ${root.label}:${seen.rel}`);
      }
    }
  }

  // --- Rule 2: Every readable file stands in the Library once; no phantom/lock/deleted files ---
  const docs = await core.listDocuments();
  const docsById = new Map<string, Document>(docs.map((d) => [d.id, d]));
  const library = await core.getLibrary();
  const groupByDoc = new Map<string, string | null>(
    library.assignments.map((a) => [a.documentId, a.groupId]),
  );

  const fileByDocId = new Map<string, { root: RootState; file: DiskFile }>();

  for (const root of [model.roots.A, model.roots.B]) {
    const rootDocs = root.linkedId ? docs.filter((d) => d.linkedFolderId === root.linkedId) : [];
    if (!root.linkedId) continue;
    if (root.movedAwayPath !== null) {
      for (const d of rootDocs) {
        if (d.fileStatus !== "unavailable") {
          fail("R2-moved-away", `${d.name} has fileStatus=${d.fileStatus} while folder is away`);
        }
      }
      continue;
    }

    const availableByPath = new Map<string, Document[]>();
    for (const d of rootDocs) {
      if (d.path && basename(d.path).startsWith("~$")) {
        fail("R2-lock-indexed", `Office lock file indexed: ${d.path}`);
      }
      if (d.fileStatus === "available") {
        if (!d.path) {
          fail("R2-no-path", `available doc ${d.id} has no path`);
          continue;
        }
        const key = fsPathKey(d.path);
        const list = availableByPath.get(key) ?? [];
        list.push(d);
        availableByPath.set(key, list);
      }
    }

    const expectedLiveKeys = new Set<string>();
    for (const file of root.files.values()) {
      const full = join(root.path, ...file.relPath.split("/"));
      const key = fsPathKey(full);
      if (file.deletedInApp) {
        if ((availableByPath.get(key)?.length ?? 0) > 0) {
          fail("R2-deleted-reappeared", `deleted doc at ${root.label}:${file.relPath} reappeared`);
        }
        continue;
      }
      expectedLiveKeys.add(key);
      if (file.unreadable) {
        const unavail = rootDocs.filter((d) => d.path && fsPathKey(d.path) === key);
        if (unavail.length !== 1 || unavail[0]?.fileStatus !== "unavailable") {
          fail(
            "R2-unreadable-status",
            `${root.label}:${file.relPath} expected 1 unavailable doc, got ${unavail.map((d) => d.fileStatus).join(",")}`,
          );
        }
        continue;
      }

      const matches = availableByPath.get(key) ?? [];
      const doc = matches[0];
      if (!doc || matches.length !== 1) {
        fail(
          "R2-count",
          `${root.label}:${file.relPath} expected 1 available doc, got ${matches.length}`,
        );
        continue;
      }
      if (file.empty) {
        if (doc.status !== "no-text" && doc.status !== "failed") {
          fail(
            "R2-empty-status",
            `${root.label}:${file.relPath} empty file has status=${doc.status}`,
          );
        }
      } else {
        if (doc.status !== "ready") {
          fail("R2-not-ready", `${root.label}:${file.relPath} has status=${doc.status}`);
        }
        if (doc.contentHash !== file.sha256) {
          fail(
            "R2-hash-mismatch",
            `${root.label}:${file.relPath} hash=${doc.contentHash.slice(0, 8)} disk=${file.sha256.slice(0, 8)}`,
          );
        }
      }
      // Track and check identity preservation across saves/renames/moves/unlink-relink.
      if (file.docId !== null && doc.id !== file.docId) {
        fail(
          "R3-id-lost",
          `${root.label}:${file.relPath} doc id changed ${file.docId.slice(0, 8)} -> ${doc.id.slice(0, 8)}`,
        );
      }
      file.docId = doc.id;
      fileByDocId.set(doc.id, { root, file });

      if (doc.notCited !== file.notCited) {
        fail(
          "R3-notCited-lost",
          `${root.label}:${file.relPath} notCited=${doc.notCited} expected=${file.notCited}`,
        );
      }
      if (file.movedFolderId !== null && groupByDoc.get(doc.id) !== file.movedFolderId) {
        fail(
          "R3-folder-lost",
          `${root.label}:${file.relPath} folder=${groupByDoc.get(doc.id)} expected=${file.movedFolderId}`,
        );
      }
    }

    // No available Document that isn't on disk.
    for (const [key, list] of availableByPath) {
      if (!expectedLiveKeys.has(key)) {
        fail(
          "R2-phantom-available",
          `available doc(s) not on disk: ${list.map((d) => d.path).join(",")}`,
        );
      }
    }
  }

  // --- Rule 3a: Highlights & comments stay with their file and accurately reflect changed words ---
  const annsByDoc = new Map<string, Awaited<ReturnType<Core["listAnnotations"]>>>();
  for (const h of model.highlights) {
    const doc = docsById.get(h.docId);
    if (!doc) continue; // unlinked or deleted in app
    let anns = annsByDoc.get(h.docId);
    if (!anns) {
      anns = await core.listAnnotations(h.docId);
      annsByDoc.set(h.docId, anns);
    }
    const found = anns.find((a) => a.id === h.id);
    if (!found) {
      fail("R3-highlight-lost", `highlight ${h.id} disappeared from doc ${doc.name}`);
      continue;
    }
    if (found.note !== h.note || found.colour !== h.colour || found.quote !== h.quote) {
      fail("R3-highlight-mutated", `highlight ${h.id} note/colour/quote changed on ${doc.name}`);
    }
    const entry = fileByDocId.get(h.docId);
    if (entry && !entry.file.empty && !entry.file.unreadable && doc.status === "ready") {
      const wordsPresent = entry.file.stableLine === h.quote || entry.file.volatileLine === h.quote;
      if (wordsPresent && found.missing) {
        fail(
          "R3-highlight-false-missing",
          `highlight on "${h.quote.slice(0, 30)}" marked missing though words are in ${doc.name}`,
        );
      }
      if (!wordsPresent && !found.missing) {
        fail(
          "R3-highlight-false-found",
          `highlight on "${h.quote.slice(0, 30)}" still marked found though words changed in ${doc.name}`,
        );
      }
    }
  }

  // --- Rule 3b & Rule 4: Citations open quoted words, or say changed / gone ---
  for (const c of model.citations) {
    const doc = docsById.get(c.docId);
    const res = await core.recheckCitation({
      mindId: model.mindId,
      documentId: c.docId,
      pageFrom: c.pageFrom,
      pageTo: c.pageTo,
      quote: c.quote,
      location: c.location,
      contentHash: c.contentHash,
    });
    if ("keptInside" in res) continue;
    const entry = fileByDocId.get(c.docId);
    if (doc && entry && !entry.file.empty && !entry.file.unreadable && doc.status === "ready") {
      const wordsPresent = entry.file.stableLine === c.quote || entry.file.volatileLine === c.quote;
      if (wordsPresent && res.check !== "found") {
        fail(
          "R4-citation-lost",
          `citation on "${c.quote.slice(0, 30)}" returned ${res.check} (${res.checkReason}) though words are in ${doc.name}`,
        );
      }
      if (!wordsPresent && res.check === "found") {
        fail(
          "R3-citation-false-found",
          `citation on "${c.quote.slice(0, 30)}" returned found though words changed in ${doc.name}`,
        );
      }
    }
  }

  // --- Rule 3c: File checks stay with their file and go outdated/partly when file or cited source changed ---
  for (const fc of model.fileChecks) {
    const doc = docsById.get(fc.docId);
    if (doc?.fileStatus !== "available" || doc.status !== "ready") continue;
    const [state] = await core.checkStates([{ kind: "file", documentId: fc.docId }]);
    if (!state) continue;
    if (doc.contentHash !== fc.checkedHash) {
      if (state.kind === "checked" && !state.partly && (state.outdated ?? 0) === 0) {
        fail(
          "R3-filecheck-stale-valid",
          `file check on changed ${doc.name} still reports checked whole with outdated=0`,
        );
      }
      if (state.kind === "checked") {
        const entry = fileByDocId.get(fc.docId);
        // A file saved as another kind with the same words keeps its verdicts.
        if (entry && entry.file.volatileLine !== fc.checkedLine) {
          const checkDoc = await connectToFileCheck(core, fc.docId);
          for (const { sentence, check } of resultsIn(checkDoc)) {
            if (sentence.includes(entry.file.volatileLine) && check.state === "supported") {
              fail(
                "R3-filecheck-changed-sentence-supported",
                `changed sentence in ${doc.name} still marked supported`,
              );
            }
          }
        }
      }
    } else if (state.kind === "not-checked") {
      fail("R3-filecheck-lost", `file check on unchanged ${doc.name} disappeared (not-checked)`);
    }
  }

  // --- Rule 3d: Note check reflects changed/deleted/Don't-cite sources ---
  if (model.noteCheck) {
    const client = await connectToMind(core, model.noteCheck.mindId);
    const checked = resultsIn(client);
    const [state] = await core.checkStates([{ kind: "note", mindId: model.noteCheck.mindId }]);
    let anyCitedChanged = false;
    for (const { check } of checked) {
      if (check.state !== "supported") continue;
      const docIds = [
        ...(check.evidence?.documentId ? [check.evidence.documentId] : []),
        ...check.versions.map((v) => v.documentId),
      ];
      for (const documentId of docIds) {
        const doc = docsById.get(documentId);
        const snap = model.noteCheck.sourceSnapshot.get(documentId);
        if (!snap) continue;
        if (!doc || doc.contentHash !== snap.hash || doc.notCited) anyCitedChanged = true;
      }
    }
    if (anyCitedChanged && state?.kind === "checked" && (state.outdated ?? 0) === 0) {
      fail(
        "R3-notecheck-stale-valid",
        `note check still reports checked with outdated=0 after a cited source changed/deleted/notCited`,
      );
    }
  }
}

/**
 * Rule 5b: Runs the exact same sequence of disk mutations on two identical linked folders —
 * one while the app is open (OS watcher), one while closed (reconcile on start) — and asserts
 * they reach the exact same normalized Library and annotation state.
 */
async function verifyOpenVsClosedParity(seed: number): Promise<string[]> {
  const rng = random(seed ^ 0x5f3759df);
  const faults: string[] = [];
  const openDir = await createSourceFolder();
  const closedDir = await createSourceFolder();
  const openData = await createTempDataFolder();
  const closedData = await createTempDataFolder();
  const scratch = await createTempDataFolder();

  const firstFile = {
    rel: "Harbour report.md",
    stable: `OpenClosed ${seed} harbour has 42 berths.`,
    vol: `OpenClosed ${seed} fee is 100.`,
  };
  const secondFile = {
    rel: "档案/港口记录.txt",
    stable: `OpenClosed ${seed} 港口水深12米。`,
    vol: `OpenClosed ${seed} 费率200。`,
  };
  const thirdFile = {
    rel: `${"Café résumé".normalize("NFC")}.md`,
    stable: `OpenClosed ${seed} café serves coffee.`,
    vol: `OpenClosed ${seed} price is 5.`,
  };
  const initialFiles = [firstFile, secondFile, thirdFile];

  const writeBoth = async (rel: string, bytes: Buffer) => {
    for (const root of [openDir, closedDir]) {
      const full = join(root, ...rel.split("/"));
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, bytes);
    }
  };
  for (const f of initialFiles) {
    const kind = f.rel.endsWith(".txt") ? "txt" : "md";
    await writeBoth(f.rel, buildFileBytes(kind, basename(f.rel), f.stable, f.vol));
  }

  const openRun = await checkingCore(() => "supported", openData);
  const closedRun = await checkingCore(() => "supported", closedData);
  let closedReopened: Core | null = null;
  try {
    await linkAndProcess(openRun.core, openDir);
    await linkAndProcess(closedRun.core, closedDir);

    // Put the same highlight on Harbour report.md in both before the burst.
    const openDocs0 = await openRun.core.listDocuments();
    const closedDocs0 = await closedRun.core.listDocuments();
    const openH = openDocs0.find((d) => d.name === "Harbour report");
    const closedH = closedDocs0.find((d) => d.name === "Harbour report");
    if (openH && closedH) {
      await openRun.core.createAnnotation({
        documentId: openH.id,
        parts: [{ unit: null, text: firstFile.stable }],
        colour: "yellow",
        note: "parity note",
      });
      await closedRun.core.createAnnotation({
        documentId: closedH.id,
        parts: [{ unit: null, text: firstFile.stable }],
        colour: "yellow",
        note: "parity note",
      });
    }

    // Close the second app while keeping the first app open with its live OS watcher.
    await closedRun.core.close();

    // Apply the exact same disk mutations to both folders.
    // 1. Edit Harbour report.md in place (volatile changed, stable kept) and move it into a subfolder.
    const edited = buildFileBytes(
      "md",
      "Harbour report",
      firstFile.stable,
      `OpenClosed ${seed} fee is 999.`,
    );
    await writeBoth("Harbour report.md", edited);
    for (const root of [openDir, closedDir]) {
      await mkdir(join(root, "moved"), { recursive: true });
      await rename(join(root, "Harbour report.md"), join(root, "moved", "Harbour report.md"));
    }
    // 2. Atomic edit (Word-style temp + rename) of Café résumé.md in place.
    const editedCafe = buildFileBytes(
      "md",
      "Café résumé",
      `OpenClosed ${seed} cafe ledger.`,
      `OpenClosed ${seed} updated cups 24.`,
    );
    const editedCafeHash = bytesHash(editedCafe);
    for (const root of [openDir, closedDir]) {
      const tmp = join(root, ".~parity.tmp");
      await writeFile(tmp, editedCafe);
      await rename(tmp, join(root, "Café résumé.md"));
    }
    // 3. Delete 档案/港口记录.txt (50% chance) or edit it
    const deletedSecond = rng.next() < 0.5;
    let editedSecondHash: string | null = null;
    if (deletedSecond) {
      for (const root of [openDir, closedDir]) {
        await rm(join(root, "档案", "港口记录.txt"), { force: true });
      }
    } else {
      const editedZh = buildFileBytes(
        "txt",
        "港口记录",
        secondFile.stable,
        `OpenClosed ${seed} 费率555。`,
      );
      editedSecondHash = bytesHash(editedZh);
      await writeBoth("档案/港口记录.txt", editedZh);
    }
    // 4. Add a new file with emoji
    await writeBoth(
      "🚢 Cargo parity.md",
      buildFileBytes(
        "md",
        "Cargo parity",
        `OpenClosed ${seed} cargo manifest.`,
        `OpenClosed ${seed} weight 80t.`,
      ),
    );

    // Reopen the closed app and wait for both to finish processing.
    const nextClosed = await checkingCore(() => "supported", closedData);
    closedReopened = nextClosed.core;
    await closedReopened.reconcileDocuments();
    await waitForProcessing(
      closedReopened,
      (await closedReopened.listDocuments()).map((d) => d.id),
    );

    // Wait for open app's watcher to settle, then reconcile.
    const movedTarget = fsPathKey("moved/Harbour report.md");
    const cafeTarget = fsPathKey("Café résumé.md");
    const secondTarget = fsPathKey("档案/港口记录.txt");
    const deadline = Date.now() + 8_000;
    let nudged = false;
    const waitStarted = Date.now();
    while (Date.now() < deadline) {
      const d = await openRun.core.listDocuments();
      const movedDoc = d.find(
        (each) =>
          each.path &&
          fsPathKey(each.path).endsWith(movedTarget) &&
          each.fileStatus === "available" &&
          each.status === "ready" &&
          each.contentHash === bytesHash(edited),
      );
      const cafeDoc = d.find(
        (each) =>
          each.path &&
          fsPathKey(each.path).endsWith(cafeTarget) &&
          each.fileStatus === "available" &&
          each.status === "ready" &&
          each.contentHash === editedCafeHash,
      );
      const secondDoc = d.find((each) => each.path && fsPathKey(each.path).endsWith(secondTarget));
      const secondReady = deletedSecond
        ? secondDoc?.fileStatus === "missing"
        : secondDoc?.fileStatus === "available" &&
          secondDoc.status === "ready" &&
          secondDoc.contentHash === editedSecondHash;
      const addedDoc = d.find((each) => each.name === "🚢 Cargo parity" && each.status === "ready");
      if (
        movedDoc &&
        cafeDoc &&
        secondReady &&
        addedDoc &&
        !d.some((x) => x.status === "queued" || x.status === "extracting")
      ) {
        break;
      }
      if (!nudged && Date.now() - waitStarted >= 2_500) {
        nudged = true;
        openRun.core.checkWatchedFolders();
      }
      await sleep(60);
    }
    await sleep(150);

    const openSnap = await snapshotLibrary(openRun.core, [makeRoot("A", openDir)]);
    const closedSnap = await snapshotLibrary(closedReopened, [makeRoot("A", closedDir)]);
    if (JSON.stringify(openSnap) !== JSON.stringify(closedSnap)) {
      faults.push(
        `R5-open-vs-closed: open=${JSON.stringify(openSnap.docs)} closed=${JSON.stringify(closedSnap.docs)}`,
      );
    }

    // Compare highlight state on the moved Harbour report.md.
    const openMoved = (await openRun.core.listDocuments()).find(
      (d) => d.path && fsPathKey(d.path).endsWith(movedTarget),
    );
    const closedMoved = (await closedReopened.listDocuments()).find(
      (d) => d.path && fsPathKey(d.path).endsWith(movedTarget),
    );
    if (!openMoved || !closedMoved) {
      faults.push(
        `R5-open-vs-closed-moved-missing: open=${Boolean(openMoved)} closed=${Boolean(closedMoved)}`,
      );
    } else {
      const oa = (await openRun.core.listAnnotations(openMoved.id)).map((a) => ({
        quote: a.quote,
        note: a.note,
        missing: a.missing,
      }));
      const ca = (await closedReopened.listAnnotations(closedMoved.id)).map((a) => ({
        quote: a.quote,
        note: a.note,
        missing: a.missing,
      }));
      if (JSON.stringify(oa) !== JSON.stringify(ca) || oa.length !== 1 || oa[0]?.missing) {
        faults.push(
          `R5-open-vs-closed-annotations: open=${JSON.stringify(oa)} closed=${JSON.stringify(ca)}`,
        );
      }
    }
  } finally {
    await openRun.core.close();
    if (closedReopened) await closedReopened.close();
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
  return faults;
}

export async function walkLinkedFolderDay(
  seed: number,
  options: { stepCount?: number } = {},
): Promise<LinkedFolderDayResult> {
  const stepCount = options.stepCount ?? 14;
  const rng = random(seed);
  const clock = manualClock();
  const rootAPath = await createSourceFolder();
  const rootBPath = join(await createSourceFolder(), "FolderB");
  const scratchDir = await createTempDataFolder();
  await mkdir(scratchDir, { recursive: true });

  const started = await checkingCore(() => "supported", undefined, { now: clock.now });
  const dataDir = started.dataDir;
  let core = started.core;
  let ownCheckEnds = 0;

  const wireCore = (target: Core) => {
    target.on("document.status", ({ status }) => {
      if (status === "extracting") model.extractingEvents += 1;
    });
    target.on("agents.ownCheck", () => {
      ownCheckEnds += 1;
    });
  };

  const tryPress = async (item: CheckItem, again = false): Promise<boolean> => {
    const before = ownCheckEnds;
    const start = await core.checkItem({ item, ...(again && { again }) });
    if (start.kind !== "own-ai" || start.start.kind !== "started") return false;
    const deadline = Date.now() + 25_000;
    while (ownCheckEnds === before && Date.now() < deadline) await sleep(40);
    if (ownCheckEnds === before) {
      throw new Error(
        `checkItem(${JSON.stringify(item)}) started but never emitted agents.ownCheck`,
      );
    }
    return true;
  };

  const model: DayModel = {
    seed,
    rng,
    roots: { A: makeRoot("A", rootAPath), B: makeRoot("B", rootBPath) },
    otherFolderId: "",
    mindId: "",
    nextFileNum: 1,
    nextVerNum: 1,
    highlights: [],
    citations: [],
    fileChecks: [],
    noteCheck: null,
    deletedDocIds: new Set(),
    realContentReads: 0,
    extractingEvents: 0,
    steps: [],
    faults: [],
  };

  wireCore(core);

  const waitQuiet = async (label: string) => {
    clock.advance(1_000);
    await waitUntilQuiet(core, model);
    if (label.startsWith("unlinked")) await sleep(60);
  };

  const rt: RuntimeHandle = {
    get core() {
      return core;
    },
    dataDir,
    press: tryPress,
    async reopen() {
      const next = await checkingCore(() => "supported", dataDir, { now: clock.now });
      core = next.core;
      wireCore(core);
      await ensureAgentConnected(core);
      await core.reconcileDocuments();
      await waitUntilQuiet(core, model);
    },
    waitQuiet,
    scratchDir,
  };

  try {
    await ensureAgentConnected(core);
    const otherGroup = await core.createLibraryGroup({
      name: "Other folder",
      description: "Filed elsewhere by hand.",
    });
    model.otherFolderId = otherGroup.id;
    const mind = await core.createMind({ title: `Day ${seed} Note` });
    model.mindId = mind.id;

    // Seed 2 initial files in rootA before linking (1 English .md, 1 Chinese or .docx).
    const first = makeFileFacts(model);
    await opAddFile(model, model.roots.A, { kind: "md", refSentence: first.stableLine });
    await opAddFile(model, model.roots.A, { kind: rng.pick(["txt", "docx"]) });

    const added = await core.addLinkedFolder(rootAPath);
    model.roots.A.linkedId = added.id;
    await waitUntilQuiet(core, model);
    await verifyInvariants(model, core, "init");

    // Guarantee highlights, citation, and check happen early so subsequent disk mutations stress them.
    const warmup: readonly [string, () => Promise<string | null>][] = [
      ["highlight", () => opHighlightAndComment(model, rt)],
      ["cite", () => opCiteInNote(model, rt)],
      ["checkFile", () => opCheckFile(model, rt)],
    ];
    for (const [name, fn] of warmup) {
      const label = await fn();
      if (!label) {
        model.faults.push(`warmup-failed:${name}`);
        break;
      }
      model.steps.push(label);
      await waitUntilQuiet(core, model);
      await verifyInvariants(model, core, label);
    }

    const diskOps: (() => Promise<string | null>)[] = [
      () => opAddFile(model, model.roots.A),
      () => opSaveFile(model, model.roots.A, "plain"),
      () => opSaveFile(model, model.roots.A, "atomic"),
      () => opSaveFile(model, model.roots.A, "delete-create"),
      () => opSaveFile(model, model.roots.A, "double"),
      () => opToggleLockFile(model, model.roots.A),
      () => opRenameFile(model, model.roots.A, false),
      () => opRenameFile(model, model.roots.A, true),
      () => opMoveToSubfolder(model, model.roots.A),
      () => opCopyFile(model, model.roots.A),
      () => opSwapTwoFiles(model, model.roots.A, scratchDir),
      () => opDeleteAndPutBack(model, model.roots.A, rt),
      () => opReplaceWithOtherKind(model, model.roots.A),
      () => opUnreadableMoment(model, model.roots.A, rt),
      () => opEmptyMoment(model, model.roots.A, rt),
      () => opRenameSubfolder(model, model.roots.A),
      () => opMoveWholeFolder(model, model.roots.A, rt),
      () => opUnlinkAndLinkAgain(model, model.roots.A, rt),
      () => opTwoFolders(model, rt),
      () => opClosedAppChanges(model, rt),
    ];

    const appOps: (() => Promise<string | null>)[] = [
      () => opHighlightAndComment(model, rt),
      () => opCiteInNote(model, rt),
      () => opCheckFile(model, rt),
      () => opCheckNote(model, rt),
      () => opToggleDontCite(model, rt),
      () => opMoveDocFolder(model, rt),
      () => opDeleteOrRestoreInApp(model, rt),
    ];

    for (let i = 0; i < stepCount; i++) {
      clock.advance(1_000);
      let label: string | null = null;
      const useApp = rng.next() < 0.35;
      for (let tries = 0; tries < 5 && !label; tries++) {
        const pool = useApp ? appOps : diskOps;
        label = await rng.pick(pool)();
      }
      if (!label) continue;
      model.steps.push(label);

      // Wait for real watcher to settle (without calling reconcileDocuments first!).
      await waitUntilQuiet(core, model);

      // Rule 5a: check whether reconcileDocuments() discovers anything the watcher missed.
      const beforeReconcile = await snapshotLibrary(core, [model.roots.A, model.roots.B]);
      const extractsBefore = model.extractingEvents;
      await core.reconcileDocuments();
      await waitUntilQuiet(core, model);
      const afterReconcile = await snapshotLibrary(core, [model.roots.A, model.roots.B]);
      if (JSON.stringify(beforeReconcile) !== JSON.stringify(afterReconcile)) {
        model.faults.push(
          `[${label}] R5-watcher-missed: before=${JSON.stringify(beforeReconcile.docs)} after=${JSON.stringify(afterReconcile.docs)}`,
        );
      } else if (model.extractingEvents > extractsBefore) {
        model.faults.push(
          `[${label}] R6-reconcile-reread: reconcile triggered ${model.extractingEvents - extractsBefore} extra extraction(s)`,
        );
      }

      await verifyInvariants(model, core, label);
    }

    // Rule 6: total extractions stay near real content changes (never re-reading again and again).
    const maxAllowedExtracts = Math.max(4, Math.ceil(model.realContentReads * 1.6) + 3);
    if (model.extractingEvents > maxAllowedExtracts) {
      model.faults.push(
        `[end] R6-too-many-reads: extractingEvents=${model.extractingEvents} vs realContentReads=${model.realContentReads} (limit ${maxAllowedExtracts})`,
      );
    }

    // Rule 5b: open-vs-closed parity check on every 3rd seed (or seed 1) to stay within budget.
    if (seed % 3 === 1) {
      model.faults.push(...(await verifyOpenVsClosedParity(seed)));
    }
  } finally {
    await core.close();
    await rm(scratchDir, { recursive: true, force: true }).catch(() => {});
  }

  return {
    seed,
    steps: model.steps,
    faults: model.faults,
    extractingEvents: model.extractingEvents,
    realContentReads: model.realContentReads,
  };
}
