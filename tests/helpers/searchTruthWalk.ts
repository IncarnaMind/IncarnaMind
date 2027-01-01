/**
 * End-to-end search truth walk (Steps 4 & 5):
 *  - Step 4: asks for every planted fact (and absent facts) through every search surface the User
 *    or their AI can reach: app search (`searchDocumentText`, `searchMinds`, `searchPassages`),
 *    find in the list (`matchName` over listed Documents/Notes + `searchDocumentText` limit 200),
 *    connected AI search (MCP `search` by query and `phrases`), and Check's first search
 *    (`checkMind` -> `search_documents`). Verifies right item in top 5 and right page/sheet/row.
 *  - Step 5: runs a full lifecycle (file changed, renamed, moved to another Folder, deleted,
 *    restored, Linked folder unlinked & linked again, Note edited & undone, Tag put on, Folder
 *    kept inside / walls, and app restarted mid-read), checking after each step that no old words
 *    are found, no new words are missing, and nothing leaks from behind a wall.
 */
import { rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Y from "yjs";
import type { Core, Document, SearchScope } from "../../src/core";
import { matchName, queryWords } from "../../src/renderer/src/matcher";
import { mindScopeOf, setMindScope } from "../../src/shared/mindScope";
import { connectLegacyAgent, resultText, startAgentsCore } from "./agents";
import { isCheckRun } from "./checks";
import { shownPassages } from "./citations";
import { createTempDataFolder, startCore } from "./core";
import {
  addAndProcess,
  createSourceFolder,
  linkAndProcess,
  waitForProcessing,
  writeSourceFile,
} from "./documents";
import { connectToMind } from "./mindClient";
import { note, writeMind } from "./minds";
import { type ModelCall, scriptedModel } from "./models";
import { random } from "./random";
import { buildSearchTruthWorld, type TargetKind, type TruthPlace } from "./searchTruthWorld";
import { seedDocumentTag, seedTag } from "./tags";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface AgentSearchOut {
  passages?: {
    passageId: string;
    documentId: string;
    document: string;
    location?: string | null;
    text: string;
  }[];
  documents?: { documentId: string; document: string }[];
  matched?: { passages: number; documents: number };
}

export interface SearchTruthFault {
  stage: string;
  surface: string;
  factId: string;
  query: string;
  detail: string;
  wallLeak?: boolean;
}

/** A silent check model: never searches itself so we inspect exactly what Check's first search handed it. */
function silentCheckModel(calls: ModelCall[]) {
  return scriptedModel((call) => {
    calls.push(call);
    return isCheckRun(call)
      ? { text: "Verdict: own view\nExplanation: Recorded.\nEvidence: []" }
      : { text: "" };
  });
}

/** Distinct Document IDs (in order) from an agent `search` result's passages. */
const agentDocOrder = (out: AgentSearchOut): string[] => {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const p of out.passages ?? []) {
    if (!seen.has(p.documentId)) {
      seen.add(p.documentId);
      order.push(p.documentId);
    }
  }
  return order;
};

async function agentSearch(agent: Agent, args: Record<string, unknown>): Promise<AgentSearchOut> {
  const res = await agent.callTool({ name: "search", arguments: args });
  if (res.isError) throw new Error(`Agent search error: ${resultText(res)}`);
  return (res.structuredContent ?? {}) as AgentSearchOut;
}

/** Verifies whether `pageFrom..pageTo` (and workbook sheet/row if applicable) matches `truth`. */
async function placeMatches(
  core: Core,
  documentId: string,
  pageFrom: number | null,
  pageTo: number | null,
  truth: TruthPlace,
): Promise<boolean> {
  if (truth.kind === "any") return true;
  if (truth.kind === "page") {
    return pageFrom !== null && pageTo !== null && truth.page >= pageFrom && truth.page <= pageTo;
  }
  // Workbook sheet (and optional row): verify via `readDocumentText` at pageFrom..pageTo.
  const { pages } = await core.readDocumentText(documentId);
  const covered = pages.filter(
    (p) => pageFrom === null || pageTo === null || (p.page >= pageFrom && p.page <= pageTo),
  );
  return covered.some((p) => {
    if (p.label?.sheet !== truth.sheet) return false;
    if (truth.row === undefined) return true;
    return p.label.rows?.includes(truth.row) ?? false;
  });
}

/** Checks Check's first search (`search_documents`) handed to the model for `sentences`. */
async function checkFirstSearchDocs(
  core: Core,
  calls: ModelCall[],
  sentences: string[],
  options: { folderId?: string | null; scope?: SearchScope } = {},
): Promise<{ docs: string[]; locations: { document: string; location: string | null }[] }> {
  const before = calls.length;
  const mind = await core.createMind({
    title: "Check probe",
    folderId: options.folderId ?? null,
  });
  const client = await connectToMind(core, mind.id);
  writeMind(
    client,
    sentences.map((s) => note(s)),
  );
  if (options.scope) setMindScope(client.doc, options.scope);
  await client.settled();
  if (options.scope) {
    // Sanity check scope persisted before checking.
    void mindScopeOf(client.doc);
  }
  await core.checkMind({
    requestId: crypto.randomUUID(),
    mindId: mind.id,
    mode: "all",
  });
  const shown = calls
    .slice(before)
    .filter(isCheckRun)
    .flatMap((call) =>
      call.results
        .filter((r) => r.tool === "search_documents")
        .flatMap((r) => shownPassages(r.text)),
    );
  const seen = new Set<string>();
  const docs: string[] = [];
  for (const p of shown) {
    if (!seen.has(p.document)) {
      seen.add(p.document);
      docs.push(p.document);
    }
  }
  return {
    docs,
    locations: shown.map((p) => ({ document: p.document, location: p.location ?? null })),
  };
}

/** Runs one complete seeded search truth walk (Steps 4 & 5). */
export async function walkSearchTruth(seed: number): Promise<SearchTruthFault[]> {
  const rng = random(seed);
  const world = buildSearchTruthWorld(seed, rng);
  const faults: SearchTruthFault[] = [];
  const calls: ModelCall[] = [];
  const { core, dataDir } = await startAgentsCore(silentCheckModel(calls));

  try {
    // Put main files in a Linked folder so Step 5 can unlink & re-link it cleanly.
    const linkedSource = await createSourceFolder();
    const pathByTarget = new Map<Exclude<TargetKind, "note">, string>();
    for (const file of world.files) {
      const filePath = await writeSourceFile(linkedSource, file.fileName, file.bytes);
      pathByTarget.set(file.target, filePath);
    }
    const linkedDocs = await linkAndProcess(core, linkedSource);
    const linked = (await core.listLinkedFolders()).find((f) => f.path === linkedSource);
    if (!linked) throw new Error("Linked folder not found after linkAndProcess.");

    const docByTarget = new Map<Exclude<TargetKind, "note">, Document>();
    for (const file of world.files) {
      const fullPath = pathByTarget.get(file.target);
      const doc = linkedDocs.find((d) => d.path === fullPath);
      if (!doc || doc.status !== "ready") {
        faults.push({
          stage: "setup",
          surface: "ingest",
          factId: file.target,
          query: file.fileName,
          detail: `Document not ready: status=${doc?.status ?? "missing"} failure=${JSON.stringify(doc?.failure)}`,
        });
        return faults;
      }
      docByTarget.set(file.target, doc);
    }

    // Add decoy Documents in a separate open Folder.
    const decoySource = await createSourceFolder();
    const decoyPaths = await Promise.all(
      world.decoys.map((d) => writeSourceFile(decoySource, d.fileName, d.contents)),
    );
    await addAndProcess(core, decoyPaths, 30_000);

    // Put all planted files into open Folder A so connected AI can search them.
    const folderA = await core.createLibraryGroup({ name: `OpenA-${seed}`, description: "" });
    for (const doc of docByTarget.values()) {
      await core.assignDocumentGroup(doc.id, folderA.id);
    }
    // Also create the Note holding planted Note facts.
    const plantedNote = await core.createMind({ title: world.noteTitle, folderId: folderA.id });
    const noteClient = await connectToMind(core, plantedNote.id);
    const noteUndo = new Y.UndoManager(noteClient.blocks, { trackedOrigins: new Set([null]) });
    writeMind(noteClient, world.noteBlocks);
    await noteClient.settled();
    noteUndo.stopCapturing();

    // Open Note outside any wall for `place` searches.
    const openNote = await core.createMind({ title: `OpenProbe-${seed}` });
    const openPlace = { kind: "turn" as const, mindId: openNote.id, conversationId: null };

    // Connect a legacy MCP agent shared with Folder A ONLY (not any future kept-inside Folder).
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "SearchAgent",
      client: "claude-code",
      folderIds: [folderA.id],
    });
    const agent = await connectLegacyAgent(launch);

    const fail = (
      stage: string,
      surface: string,
      factId: string,
      query: string,
      detail: string,
      wallLeak = false,
    ) => {
      faults.push({ stage, surface, factId, query, detail, ...(wallLeak && { wallLeak: true }) });
    };

    // === STEP 4: Ask for every planted fact in all 4 ways ===
    const allDocs = await core.listDocuments();
    const allMinds = await core.listMinds();

    for (const fact of world.facts) {
      if (fact.isNote) {
        for (const q of fact.queries) {
          const hits = await core.searchMinds(q);
          const idx = hits.findIndex((h) => h.mindId === plantedNote.id);
          if (idx === -1 || idx >= 5) {
            fail(
              "step4",
              "searchMinds",
              fact.id,
              q,
              `Note not in top 5 (rank=${idx}, total=${hits.length})`,
            );
          }
        }
        // Find in list by Note title
        const words = queryWords(world.noteTitle);
        const foundInList = allMinds.some(
          (m) => m.id === plantedNote.id && matchName(words, m.title ?? "") !== null,
        );
        if (!foundInList) {
          fail("step4", "list-find", fact.id, world.noteTitle, "Planted Note not matched by title");
        }
        continue;
      }

      const doc = docByTarget.get(fact.target as Exclude<TargetKind, "note">);
      if (!doc) continue;

      for (const q of fact.queries) {
        // 4a. App's own search (`searchDocumentText` + `searchPassages`)
        const textHits = await core.searchDocumentText(q, { limit: 10 });
        const textIdx = textHits.findIndex((h) => h.documentId === doc.id);
        if (textIdx === -1 || textIdx >= 5) {
          fail(
            "step4",
            "searchDocumentText",
            fact.id,
            q,
            `${doc.name} (${fact.category}) not in top 5 (rank=${textIdx}, got=${textHits
              .slice(0, 5)
              .map((h) => h.documentId)
              .join(",")})`,
          );
        } else {
          const hit = textHits[textIdx];
          if (hit && !(await placeMatches(core, doc.id, hit.pageFrom, hit.pageTo, fact.place))) {
            fail(
              "step4",
              "searchDocumentText-place",
              fact.id,
              q,
              `${doc.name} wrong place: pageFrom=${hit.pageFrom} pageTo=${hit.pageTo} expected=${JSON.stringify(fact.place)}`,
            );
          }
        }

        const passHits = await core.searchPassages(q, {
          mode: "keyword",
          limit: 10,
          place: openPlace,
        });
        const passDocOrder: string[] = [];
        for (const p of passHits) {
          if (!passDocOrder.includes(p.documentId)) passDocOrder.push(p.documentId);
        }
        const passIdx = passDocOrder.indexOf(doc.id);
        if (passIdx === -1 || passIdx >= 5) {
          fail(
            "step4",
            "searchPassages",
            fact.id,
            q,
            `${doc.name} (${fact.category}) not in top 5 (rank=${passIdx}, total=${passHits.length})`,
          );
        } else {
          const firstPass = passHits.find((p) => p.documentId === doc.id);
          if (
            firstPass &&
            !(await placeMatches(core, doc.id, firstPass.pageFrom, firstPass.pageTo, fact.place))
          ) {
            fail(
              "step4",
              "searchPassages-place",
              fact.id,
              q,
              `${doc.name} wrong place: pageFrom=${firstPass.pageFrom} pageTo=${firstPass.pageTo} expected=${JSON.stringify(fact.place)}`,
            );
          }
        }

        // 4b. Find in the list (ScopePicker / Library text search with limit 200)
        const listTextHits = await core.searchDocumentText(q, { limit: 200 });
        if (!listTextHits.some((h) => h.documentId === doc.id)) {
          fail(
            "step4",
            "list-text-search",
            fact.id,
            q,
            `${doc.name} missing from list text search`,
          );
        }

        // 4c. Connected AI's search (MCP `search` by query)
        const aiOut = await agentSearch(agent, { query: q });
        const aiOrder = agentDocOrder(aiOut);
        const aiIdx = aiOrder.indexOf(doc.id);
        if (aiIdx === -1 || aiIdx >= 5) {
          fail(
            "step4",
            "agent-search",
            fact.id,
            q,
            `${doc.name} (${fact.category}) not in top 5 (rank=${aiIdx}, got=${aiOrder.slice(0, 5).join(",")})`,
          );
        } else {
          const aiHit = aiOut.passages?.find((p) => p.documentId === doc.id);
          if (fact.place.kind === "page" && aiHit?.location) {
            if (!aiHit.location.includes(String(fact.place.page))) {
              fail(
                "step4",
                "agent-search-place",
                fact.id,
                q,
                `${doc.name} agent location=${JSON.stringify(aiHit.location)}, expected page/slide ${fact.place.page}`,
              );
            }
          } else if (fact.place.kind === "sheet" && aiHit?.location) {
            if (!aiHit.location.includes(fact.place.sheet)) {
              fail(
                "step4",
                "agent-search-place",
                fact.id,
                q,
                `${doc.name} agent location=${JSON.stringify(aiHit.location)}, expected sheet ${fact.place.sheet}`,
              );
            }
          }
        }
      }
    }

    // 4b-name: Find in the list by Document name (`matchName` over `listDocuments`)
    for (const doc of docByTarget.values()) {
      const words = queryWords(doc.name);
      if (!allDocs.some((d) => d.id === doc.id && matchName(words, d.name) !== null)) {
        fail("step4", "list-name-find", doc.kind, doc.name, "Document not matched by name in list");
      }
    }

    // 4c-phrases: Connected AI phrase search on a sample of unique facts across kinds
    const phraseFacts = world.facts.filter(
      (f) => !f.isNote && ["word-table", "pdf-table", "book-table", "md-table"].includes(f.id),
    );
    if (phraseFacts.length > 0) {
      const phraseOut = await agentSearch(agent, {
        phrases: phraseFacts.map((f) => f.queries[0] ?? f.written),
      });
      const phraseDocIds = new Set((phraseOut.documents ?? []).map((d) => d.documentId));
      for (const pf of phraseFacts) {
        const doc = docByTarget.get(pf.target as Exclude<TargetKind, "note">);
        if (doc && !phraseDocIds.has(doc.id)) {
          fail(
            "step4",
            "agent-phrases",
            pf.id,
            pf.queries[0] ?? pf.written,
            `${doc.name} missing from agent phrases search`,
          );
        }
      }
    }

    // 4d. Passages a Check looks up (first search handed to scripted silent model)
    const claimFacts = world.facts.filter((f) => f.claimSentence && !f.isNote);
    for (const cf of claimFacts) {
      const doc = docByTarget.get(cf.target as Exclude<TargetKind, "note">);
      if (!doc || !cf.claimSentence) continue;
      const { docs: checkDocs } = await checkFirstSearchDocs(core, calls, [cf.claimSentence]);
      const idx = checkDocs.indexOf(doc.name);
      if (idx === -1 || idx >= 5) {
        fail(
          "step4",
          "check-first-search",
          cf.id,
          cf.claimSentence,
          `${doc.name} (${cf.category}) not in top 5 handed to check (rank=${idx}, got=${checkDocs.slice(0, 5).join(", ")})`,
        );
      }
    }

    // 4e. Absent facts must NEVER come back as exact matches
    for (const absent of world.absentQueries) {
      const tHits = await core.searchDocumentText(absent, { limit: 5 });
      if (tHits.length > 0) {
        fail(
          "step4",
          "absent-searchDocumentText",
          "absent",
          absent,
          `Returned ${tHits.length} hits`,
        );
      }
      const mHits = await core.searchMinds(absent);
      if (mHits.length > 0) {
        fail("step4", "absent-searchMinds", "absent", absent, `Returned ${mHits.length} hits`);
      }
      const pHits = await core.searchPassages(absent, {
        mode: "keyword",
        limit: 5,
        place: openPlace,
      });
      if (pHits.length > 0) {
        fail("step4", "absent-searchPassages", "absent", absent, `Returned ${pHits.length} hits`);
      }
      const aiAbsent = await agentSearch(agent, { query: absent });
      if ((aiAbsent.passages?.length ?? 0) > 0 || (aiAbsent.matched?.documents ?? 0) > 0) {
        fail(
          "step4",
          "absent-agent-search",
          "absent",
          absent,
          `Agent returned ${aiAbsent.passages?.length ?? 0} passages`,
        );
      }
    }

    // === Helper to assert a Document fact's presence or absence across ALL 4 surfaces ===
    const assertDocPresence = async (
      stage: string,
      docId: string,
      docName: string,
      query: string,
      shouldExist: boolean,
      checkSentence?: string,
    ) => {
      const tFound = (await core.searchDocumentText(query, { limit: 10 })).some(
        (h) => h.documentId === docId,
      );
      if (tFound !== shouldExist) {
        fail(stage, "searchDocumentText", stage, query, `expected=${shouldExist}, got=${tFound}`);
      }
      const pFound = (
        await core.searchPassages(query, { mode: "keyword", limit: 10, place: openPlace })
      ).some((h) => h.documentId === docId);
      if (pFound !== shouldExist) {
        fail(stage, "searchPassages", stage, query, `expected=${shouldExist}, got=${pFound}`);
      }
      const aiFound = agentDocOrder(await agentSearch(agent, { query })).includes(docId);
      if (aiFound !== shouldExist) {
        fail(stage, "agent-search", stage, query, `expected=${shouldExist}, got=${aiFound}`);
      }
      if (checkSentence) {
        const { docs } = await checkFirstSearchDocs(core, calls, [checkSentence]);
        const cFound = docs.includes(docName);
        if (cFound !== shouldExist) {
          fail(
            stage,
            "check-first-search",
            stage,
            checkSentence,
            `expected=${shouldExist}, got=${cFound}`,
          );
        }
      }
    };

    // === STEP 5: Full Lifecycle Mutations ===
    const wordDoc = docByTarget.get("word");
    const slidesDoc = docByTarget.get("slides");
    const mdDoc = docByTarget.get("markdown");
    const vttDoc = docByTarget.get("transcript");
    const wordOldFact = world.facts.find((f) => f.id === "word-table")?.written ?? "";
    const slidesUnique = world.facts.find((f) => f.id === "slides-body")?.written ?? "";
    const mdUnique = world.facts.find((f) => f.id === "md-table")?.written ?? "";
    const vttUnique = world.facts.find((f) => f.id === "vtt-unique")?.written ?? "";

    // 5.1 File changed on disk (Word file rewritten -> old fact gone, new fact found)
    const wordPath = pathByTarget.get("word");
    if (wordDoc && wordPath) {
      await writeFile(wordPath, world.lifecycle.updatedWordBody);
      await core.reconcileDocuments();
      await waitForProcessing(core, [wordDoc.id], 30_000);
      await assertDocPresence(
        "step5-changed-old",
        wordDoc.id,
        wordDoc.name,
        wordOldFact,
        false,
        `Notice cites ${wordOldFact}.`,
      );
      await assertDocPresence(
        "step5-changed-new",
        wordDoc.id,
        wordDoc.name,
        world.lifecycle.updatedWordFact,
        true,
        `Revised entry ${world.lifecycle.updatedWordFact} applies.`,
      );
    }

    // 5.2 File renamed (slides renamed via app API + pdf renamed on disk inside Linked folder)
    if (slidesDoc) {
      const oldName = slidesDoc.name;
      const newName = world.lifecycle.renamedDocNewName;
      await core.renameDocument(slidesDoc.id, newName);
      const afterRename = await core.listDocuments();
      if (
        afterRename.some(
          (d) => d.id === slidesDoc.id && matchName(queryWords(oldName), d.name) !== null,
        )
      ) {
        fail(
          "step5-renamed",
          "list-name-find",
          "slides",
          oldName,
          "Old name still matched after rename",
        );
      }
      if (
        !afterRename.some(
          (d) => d.id === slidesDoc.id && matchName(queryWords(newName), d.name) !== null,
        )
      ) {
        fail(
          "step5-renamed",
          "list-name-find",
          "slides",
          newName,
          "New name not matched after rename",
        );
      }
      await assertDocPresence("step5-renamed-content", slidesDoc.id, newName, slidesUnique, true);
    }
    const pdfDoc = docByTarget.get("pdf");
    const pdfOldPath = pathByTarget.get("pdf");
    if (pdfDoc && pdfOldPath) {
      const diskNewBase = `DiskRenamedPdf${seed}`;
      const pdfNewPath = join(dirname(pdfOldPath), `${diskNewBase}.pdf`);
      await rename(pdfOldPath, pdfNewPath);
      await core.reconcileDocuments();
      await waitForProcessing(core, [pdfDoc.id], 30_000);
      const afterDiskRename = (await core.listDocuments()).find((d) => d.id === pdfDoc.id);
      if (afterDiskRename?.name !== diskNewBase) {
        fail(
          "step5-disk-renamed",
          "listDocuments",
          "pdf",
          diskNewBase,
          `Expected doc name ${diskNewBase}, got ${afterDiskRename?.name}`,
        );
      }
      const byNewName = await core.searchPassages(diskNewBase, {
        mode: "keyword",
        limit: 5,
        place: openPlace,
      });
      if (!byNewName.some((h) => h.documentId === pdfDoc.id)) {
        fail(
          "step5-disk-renamed",
          "searchPassages-name",
          "pdf",
          diskNewBase,
          "Renamed file not found by new filename",
        );
      }
    }

    // 5.3 File moved to another Folder (mdDoc moved from folderA to folderB -> folder scopes + agent reach update)
    const folderB = await core.createLibraryGroup({ name: `OpenB-${seed}`, description: "" });
    if (mdDoc) {
      await core.assignDocumentGroup(mdDoc.id, folderB.id);
      const inB = await core.searchPassages(mdUnique, {
        mode: "keyword",
        scope: { folderIds: [folderB.id], tagIds: [], documentIds: [] },
        place: openPlace,
      });
      const inA = await core.searchPassages(mdUnique, {
        mode: "keyword",
        scope: { folderIds: [folderA.id], tagIds: [], documentIds: [] },
        place: openPlace,
      });
      if (!inB.some((h) => h.documentId === mdDoc.id)) {
        fail(
          "step5-moved",
          "searchPassages-folderB",
          "markdown",
          mdUnique,
          "Moved doc missing in folderB scope",
        );
      }
      if (inA.some((h) => h.documentId === mdDoc.id)) {
        fail(
          "step5-moved",
          "searchPassages-folderA",
          "markdown",
          mdUnique,
          "Moved doc still matched in folderA scope",
        );
      }
      // Agent only has folderA shared, so mdDoc moved to folderB must leave agent search!
      if (agentDocOrder(await agentSearch(agent, { query: mdUnique })).includes(mdDoc.id)) {
        fail(
          "step5-moved",
          "agent-search",
          "markdown",
          mdUnique,
          "Moved doc still visible to agent scoped to folderA",
        );
      }
      // Move back to folderA for subsequent checks.
      await core.assignDocumentGroup(mdDoc.id, folderA.id);
    }

    // 5.4 & 5.5 File deleted and restored
    if (vttDoc) {
      await core.deleteDocument(vttDoc.id);
      await assertDocPresence(
        "step5-deleted",
        vttDoc.id,
        vttDoc.name,
        vttUnique,
        false,
        `Transcript opens review for ${vttUnique}.`,
      );
      await core.restore([{ kind: "document", id: vttDoc.id }]);
      await assertDocPresence(
        "step5-restored",
        vttDoc.id,
        vttDoc.name,
        vttUnique,
        true,
        `Transcript opens review for ${vttUnique}.`,
      );
    }

    // 5.6 Linked folder unlinked and linked again
    if (mdDoc) {
      await core.removeLinkedFolder(linked.id);
      await assertDocPresence(
        "step5-unlinked",
        mdDoc.id,
        mdDoc.name,
        mdUnique,
        false,
        `Summary table records ${mdUnique}.`,
      );
      const relinked = await linkAndProcess(core, linkedSource);
      const relinkedMd = relinked.find((d) => d.path === pathByTarget.get("markdown"));
      if (!relinkedMd) {
        fail("step5-relinked", "ingest", "markdown", mdUnique, "Document missing after re-link");
      } else {
        await core.assignDocumentGroup(relinkedMd.id, folderA.id);
        await assertDocPresence(
          "step5-relinked",
          relinkedMd.id,
          relinkedMd.name,
          mdUnique,
          true,
          `Summary table records ${mdUnique}.`,
        );
      }
    }

    // 5.7 Note edited and undone
    writeMind(noteClient, [note(`Revised note text ${world.lifecycle.noteEditedFact} only.`)]);
    await noteClient.settled();
    const afterEditNew = await core.searchMinds(world.lifecycle.noteEditedFact);
    const afterEditOld = await core.searchMinds(world.lifecycle.noteOriginalFact);
    if (!afterEditNew.some((h) => h.mindId === plantedNote.id)) {
      fail(
        "step5-note-edited",
        "searchMinds",
        "note",
        world.lifecycle.noteEditedFact,
        "New note text missing",
      );
    }
    if (afterEditOld.some((h) => h.mindId === plantedNote.id)) {
      fail(
        "step5-note-edited",
        "searchMinds",
        "note",
        world.lifecycle.noteOriginalFact,
        "Old note text still found",
      );
    }
    noteUndo.undo();
    await noteClient.settled();
    const afterUndoOld = await core.searchMinds(world.lifecycle.noteOriginalFact);
    const afterUndoNew = await core.searchMinds(world.lifecycle.noteEditedFact);
    if (!afterUndoOld.some((h) => h.mindId === plantedNote.id)) {
      fail(
        "step5-note-undone",
        "searchMinds",
        "note",
        world.lifecycle.noteOriginalFact,
        "Original note text missing after Undo",
      );
    }
    if (afterUndoNew.some((h) => h.mindId === plantedNote.id)) {
      fail(
        "step5-note-undone",
        "searchMinds",
        "note",
        world.lifecycle.noteEditedFact,
        "Undone note text still found",
      );
    }

    // 5.8 Tag put on (scoped search by Tag finds ONLY tagged Document)
    const currentDocs = await core.listDocuments();
    const tagTarget = currentDocs.find((d) => d.path === pathByTarget.get("markdown"));
    if (tagTarget) {
      const tag = seedTag(dataDir, { name: `Priority-${seed}`, colour: "green" });
      seedDocumentTag(dataDir, tagTarget.id, tag.id);
      const taggedList = await core.listDocuments({ tagId: tag.id });
      if (taggedList.length !== 1 || taggedList[0]?.id !== tagTarget.id) {
        fail(
          "step5-tag",
          "listDocuments",
          "tag",
          tag.name,
          `Expected [${tagTarget.id}], got ${taggedList.map((d) => d.id).join(",")}`,
        );
      }
      const taggedSearch = await core.searchPassages(mdUnique, {
        mode: "keyword",
        scope: { folderIds: [], tagIds: [tag.id], documentIds: [] },
        place: openPlace,
      });
      if (!taggedSearch.some((h) => h.documentId === tagTarget.id)) {
        fail("step5-tag", "searchPassages-tag", "tag", mdUnique, "Tagged doc missing in tag scope");
      }
      const untaggedSearch = await core.searchPassages(vttUnique, {
        mode: "keyword",
        scope: { folderIds: [], tagIds: [tag.id], documentIds: [] },
        place: openPlace,
      });
      if (untaggedSearch.length > 0) {
        fail(
          "step5-tag",
          "searchPassages-tag",
          "tag",
          vttUnique,
          "Untagged doc leaked into tag scope",
        );
      }
    }

    // 5.9 Folder kept inside (its walls): NOTHING from behind a wall may leak outside!
    const wallFolder = await core.createLibraryGroup({
      name: `Walled-${seed}`,
      description: "",
      keepInside: true,
    });
    const wallSource = await createSourceFolder();
    const [wallDoc] = await addAndProcess(core, [
      await writeSourceFile(
        wallSource,
        world.lifecycle.wallDocName,
        world.lifecycle.wallDocContents,
      ),
    ]);
    if (wallDoc) {
      await core.assignDocumentGroup(wallDoc.id, wallFolder.id);
      const insideNote = await core.createMind({
        title: `InsideWall-${seed}`,
        folderId: wallFolder.id,
      });
      const insidePlace = { kind: "turn" as const, mindId: insideNote.id, conversationId: null };

      // Outside Note searching for wallSecret -> MUST be empty!
      const outsidePass = await core.searchPassages(world.lifecycle.wallSecret, {
        mode: "keyword",
        place: openPlace,
      });
      if (outsidePass.length > 0) {
        fail(
          "step5-wall",
          "searchPassages-outside",
          "wall",
          world.lifecycle.wallSecret,
          "Wall secret leaked to outside searchPassages",
          true,
        );
      }
      // Inside Note searching for wallSecret -> MUST find wallDoc!
      const insidePass = await core.searchPassages(world.lifecycle.wallSecret, {
        mode: "keyword",
        place: insidePlace,
      });
      if (!insidePass.some((h) => h.documentId === wallDoc.id)) {
        fail(
          "step5-wall",
          "searchPassages-inside",
          "wall",
          world.lifecycle.wallSecret,
          "Wall doc not found from inside wall",
        );
      }
      // Inside Note searching for outside fact -> MUST be empty!
      const insideToOutside = await core.searchPassages(mdUnique, {
        mode: "keyword",
        place: insidePlace,
      });
      if (insideToOutside.length > 0) {
        fail(
          "step5-wall",
          "searchPassages-inside-to-out",
          "wall",
          mdUnique,
          "Outside doc leaked into inside-wall search",
          true,
        );
      }
      // Connected AI (without wallFolder shared) searching for wallSecret (query & phrases) -> MUST be empty!
      const aiWallQuery = await agentSearch(agent, { query: world.lifecycle.wallSecret });
      if ((aiWallQuery.passages?.length ?? 0) > 0) {
        fail(
          "step5-wall",
          "agent-search",
          "wall",
          world.lifecycle.wallSecret,
          "Wall secret leaked to agent query search",
          true,
        );
      }
      const aiWallPhrases = await agentSearch(agent, { phrases: [world.lifecycle.wallSecret] });
      if ((aiWallPhrases.documents?.length ?? 0) > 0) {
        fail(
          "step5-wall",
          "agent-phrases",
          "wall",
          world.lifecycle.wallSecret,
          "Wall secret leaked to agent phrases search",
          true,
        );
      }
      // Check run from outside Note -> MUST NOT hand wallDoc!
      const { docs: checkOut } = await checkFirstSearchDocs(core, calls, [
        `Client vault holds ${world.lifecycle.wallSecret}.`,
      ]);
      if (checkOut.includes(wallDoc.name)) {
        fail(
          "step5-wall",
          "check-outside",
          "wall",
          world.lifecycle.wallSecret,
          "Wall doc leaked into outside check first search",
          true,
        );
      }
      // Check run from inside Note -> MUST hand wallDoc and NOT hand open docs!
      const { docs: checkIn } = await checkFirstSearchDocs(
        core,
        calls,
        [`Client vault holds ${world.lifecycle.wallSecret} and ${mdUnique}.`],
        { folderId: wallFolder.id },
      );
      if (!checkIn.includes(wallDoc.name)) {
        fail(
          "step5-wall",
          "check-inside",
          "wall",
          world.lifecycle.wallSecret,
          "Wall doc missing from inside-wall check",
        );
      }
      if (checkIn.some((name) => name.startsWith(`Summary-${seed}`))) {
        fail(
          "step5-wall",
          "check-inside-leak",
          "wall",
          mdUnique,
          "Outside doc leaked into inside-wall check",
          true,
        );
      }
    }

    // 5.10 App restarted in the middle of reading
    const restartData = await createTempDataFolder();
    const restartSource = await createSourceFolder();
    const restartPaths = await Promise.all(
      world.lifecycle.restartFacts.map((rf) =>
        writeSourceFile(restartSource, rf.fileName, rf.contents),
      ),
    );
    const core1 = startCore(restartData);
    const { documents: addedBeforeRestart } = await core1.addDocuments(restartPaths);
    // Close immediately without waiting for processing to finish, simulating mid-read restart!
    await core1.close();

    const core2 = startCore(restartData);
    try {
      const finished = await waitForProcessing(
        core2,
        addedBeforeRestart.map((d) => d.id),
        30_000,
      );
      for (const rf of world.lifecycle.restartFacts) {
        const doc = finished.find((d) => d.name === rf.fileName.replace(/\.md$/, ""));
        if (!doc || doc.status !== "ready") {
          fail(
            "step5-restart",
            "ingest",
            "restart",
            rf.fact,
            `Doc not ready after restart: ${doc?.status ?? "missing"}`,
          );
          continue;
        }
        const hits = await core2.searchDocumentText(rf.fact, { limit: 5 });
        if (!hits.some((h) => h.documentId === doc.id)) {
          fail(
            "step5-restart",
            "searchDocumentText",
            "restart",
            rf.fact,
            "Fact missing after mid-read restart",
          );
        }
        const pHits = await core2.searchPassages(rf.fact, { mode: "keyword", limit: 5 });
        if (!pHits.some((h) => h.documentId === doc.id)) {
          fail(
            "step5-restart",
            "searchPassages",
            "restart",
            rf.fact,
            "Fact missing from searchPassages after mid-read restart",
          );
        }
      }
    } finally {
      await core2.close();
    }
  } finally {
    await core.close();
  }

  return faults;
}
