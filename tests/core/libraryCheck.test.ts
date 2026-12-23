/**
 * A sentence about the Library itself is checked by counting the Library's own lists (#2525): the
 * check's model runs code over them on this computer, and its verdict rests on that count.
 * Through the core's public interface, with a scripted model and a stand-in for Python.
 */
import { expect, onTestFinished, test } from "vitest";
import { createFakeAnalysisRuntime, type FakeAnswer } from "../../src/core/analysis/fake";
import { listsFor } from "../../src/core/answers/checks/checkSetup";
import type { ClaimCheckAttributes, LibrarySource } from "../../src/core/api";
import { libraryLists, libraryVersion } from "../../src/core/library/lists";
import { ANALYSIS_TOOLS } from "../../src/core/tools";
import { claimCheckShown, isUserLibraryCheck } from "../../src/shared/claimChecks";
import { pendingPart } from "../../src/shared/claimParts";
import { GRANT_LIBRARY_FACTS, LIBRARY_FACTS } from "../../src/shared/libraryFacts";
import { addedCouldChange } from "../../src/shared/outOfDate";
import { isCheckRun } from "../helpers/checks";
import { sortReply } from "../helpers/claimSentences";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";

const CODE = 'result("documents", len(inputs["files"]))';
const CLAIM = "Your Library holds two Documents.";
const SUPPORTED =
  "Verdict: supported\nExplanation: The Library's list of Documents has two rows.\nEvidence: []\nWorking: Counted the rows of the Documents list, giving 2.";
const figure = (name: string, value: number) =>
  ({ kind: "figure", name, label: name, unit: null, value }) as const;
/** The count the code names, then one whose name the code worked out from a row, and what it printed. */
const counted = (value: number): FakeAnswer => ({
  output: {
    results: [figure("documents", value), figure("Harbour office", 1)],
    printed: "Tides\nHarbour office\n",
  },
});

/** A core with two Documents, one of them in the Folder "Client A", and a model that counts the Documents list once. */
async function setUp(python: FakeAnswer | "none", { walled = false } = {}) {
  const calls: ModelCall[] = [];
  let reply = SUPPORTED;
  const model = scriptedModel(
    (call) => {
      if (!isCheckRun(call)) return { text: "" };
      calls.push(call);
      const offered = call.tools.includes(ANALYSIS_TOOLS.run);
      const ran = call.results.some((result) => result.tool === ANALYSIS_TOOLS.run);
      const searched = call.results.some((result) => result.tool === "search_documents");
      if (offered && !ran) {
        const inputs = [{ name: "files", library: "documents" }];
        return {
          calls: [{ tool: ANALYSIS_TOOLS.run, input: { title: "Documents", inputs, code: CODE } }],
        };
      }
      if (!offered && !searched)
        return { calls: [{ tool: "search_documents", input: { query: "Library Documents" } }] };
      return { text: reply };
    },
    { generate: () => ({ text: "{}" }) },
  );
  const runtime =
    python === "none" ? undefined : createFakeAnalysisRuntime({ answer: () => python });
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
    ...(runtime && { analysisRuntime: runtime }),
  });
  onTestFinished(() => core.close());
  const saved = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-test",
    modelId: "claude-haiku-5-5",
  });
  if (saved.service) await core.allowDataFlow("checks", saved.service.id);
  const sources = await createTempDataFolder();
  const [tides, office] = await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", "# Tides\n\nSpring tides come at new moon.\n"),
    await writeSourceFile(sources, "Harbour office.md", "# Office\n\nThe office opens at nine.\n"),
  ]);
  const client = await core.createLibraryGroup({ name: "Client A", description: "" });
  if (office) await core.assignDocumentGroup(office.id, client.id);
  if (walled)
    await core.updateLibraryGroup(client.id, {
      name: "Client A",
      description: "",
      keepInside: true,
    });
  const outside = await core.createMind({ title: "Rundown", folderId: null });
  const inside = await core.createMind({ title: "Client rundown", folderId: client.id });
  return {
    core,
    sources,
    outside,
    inside,
    tides,
    calls,
    jobs: () => runtime?.jobs ?? [],
    /** What the model was told of its run. */
    told: () =>
      calls.at(-1)?.results.find((result) => result.tool === ANALYSIS_TOOLS.run)?.text ?? "",
    repliesWith(next: string) {
      reply = next;
    },
  };
}

// protects=a sentence about the Library is Supported on a finished count of the Library's own lists, with no search and no quote: its evidence is the Library's row, and its working keeps which lists were counted; fails_when=it reads Not checked for want of a search or a quote, or the card has nothing to show for what was counted.
test("a sentence about the Library is supported on the count of its lists", async () => {
  const { core, outside, jobs } = await setUp(counted(2));

  const result = await core.checkClaim({ claim: CLAIM, mindId: outside.id });

  expect(result.verdict).toBe("supported");
  if (result.verdict !== "supported") return;
  expect(result.evidence).toMatchObject({
    documentId: LIBRARY_FACTS,
    location: {
      kind: "library",
      source: { kind: "library" },
      fact: { kind: "documents", count: 2 },
    },
    check: "found",
  });
  expect(result.parts?.[0]?.working).toMatchObject({
    code: CODE,
    rows: [],
    library: { source: { kind: "library" }, lists: [{ list: "documents", count: 2 }] },
  });
  expect(jobs()[0]?.inputs[0]).toMatchObject({
    kind: "table",
    name: "files",
    columns: ["name", "kind", "folder", "folder_path"],
    rows: expect.arrayContaining([
      ["Tides", "markdown", "", ""],
      ["Harbour office", "markdown", "Client A", "Client A"],
    ]),
  });
});

// protects=the lists stay on this computer: the model is told the numbers its code gave, each under a name only where the code writes that name out, and nothing else: not what the code printed, not a name it worked out from a row, not how many rows a list has, and no word of an error's message, which could quote a Document's name; fails_when=a run over the lists sends names, Folders, Tags or the size of a list to the model's provider.
test("the model is told only the numbers a run over the lists gave", async () => {
  const done = await setUp(counted(2));
  await done.core.checkClaim({ claim: CLAIM, mindId: done.outside.id });
  expect(done.told()).toContain("- documents: 2");
  expect(done.told()).toContain("- result 2: 1");
  expect(done.told()).not.toContain("Tides");
  expect(done.told()).not.toContain("Harbour office");
  expect(done.told()).not.toMatch(/\d+ rows/);

  const failed = await setUp({
    end: { kind: "error", message: "KeyError: 'Harbour office'\nHarbour office", line: 1 },
  });
  const result = await failed.core.checkClaim({ claim: CLAIM, mindId: failed.outside.id });
  expect(failed.told()).toContain("did not finish (error on line 1)");
  expect(failed.told()).not.toContain("KeyError");
  expect(failed.told()).not.toContain("Harbour");
  expect(result).toMatchObject({ verdict: "not-checked", reason: "rows-run-failed" });
});

// protects=a verdict rests on the Library only where the code gave a number: a run that read the lists and gave none told the model nothing, so a Supported with no quote is not accepted on it; fails_when=a ✓ rests on a count nobody made.
test("a run that gave no number is no evidence", async () => {
  const { core, outside } = await setUp({ output: { printed: "2\n" } });

  const result = await core.checkClaim({ claim: CLAIM, mindId: outside.id });

  expect(result).toMatchObject({ verdict: "not-checked", reason: "no-evidence" });
});

// protects=a count the lists don't give reads Contradicted, resting on the Library's row; fails_when=a wrong count of the Library reads Supported or stays Not found.
test("a count the lists don't give is contradicted", async () => {
  const { core, outside, repliesWith } = await setUp(counted(2));
  repliesWith(
    "Verdict: contradicted\nExplanation: The Library's list of Documents has two rows, not five.\nEvidence: []\nWorking: Counted the rows of the Documents list, giving 2.\nChange 1: five\nTo 1: two",
  );

  const result = await core.checkClaim({
    claim: "Your Library holds five Documents.",
    mindId: outside.id,
  });

  expect(result.verdict).toBe("contradicted");
  if (result.verdict !== "contradicted") return;
  expect(result.evidence?.location).toMatchObject({ kind: "library" });
});

// protects=a Folder that keeps its work inside it is listed only for a Note in that Folder, and the row says whose lists were counted; fails_when=a Note outside a walled Folder counts that Folder's Documents, or a Note inside it counts the rest of the Library.
test("a walled Folder's Documents are counted only for a Note inside it", async () => {
  const { core, outside, inside, jobs } = await setUp(counted(1), { walled: true });

  const from = await core.checkClaim({ claim: CLAIM, mindId: outside.id });
  const within = await core.checkClaim({ claim: CLAIM, mindId: inside.id });

  expect(jobs().map((job) => job.inputs[0])).toMatchObject([
    { rows: [["Tides", "markdown", "", ""]] },
    { rows: [["Harbour office", "markdown", "Client A", "Client A"]] },
  ]);
  expect(from.verdict === "supported" && from.evidence?.location).toMatchObject({
    source: { kind: "left-out", folders: 1 },
  });
  expect(within.verdict === "supported" && within.evidence?.location).toMatchObject({
    source: { kind: "scope", name: "Client A" },
  });
});

// protects=a check that counted the Library keeps the version of its lists, which the window compares with the Library as it is now: adding a Document changes it; fails_when=a ✓ counted from the Library stays after the Library changed.
test("the check keeps the version of the lists it counted, which a new Document changes", async () => {
  const { core, sources, outside } = await setUp(counted(2));

  const result = await core.checkClaim({ claim: CLAIM, mindId: outside.id });
  const before = await core.libraryListsVersion(outside.id);

  expect(result.versions).toContainEqual({ documentId: LIBRARY_FACTS, contentHash: before });
  await addAndProcess(core, [await writeSourceFile(sources, "Ferry.md", "# Ferry\n\nAt seven.\n")]);
  expect(await core.libraryListsVersion(outside.id)).not.toBe(before);
});

// protects=the Library's lists are offered only where Python can run; without it the sentence is judged from the Passages as before; fails_when=a check offers a count it can't run.
test("with no Python on this computer, the lists aren't offered", async () => {
  const { core, outside, calls, repliesWith } = await setUp("none");
  repliesWith(
    "Verdict: not found\nExplanation: No Passage says what the Library holds.\nEvidence: []",
  );

  const result = await core.checkClaim({ claim: CLAIM, mindId: outside.id });

  expect(calls.some((call) => call.tools.includes(ANALYSIS_TOOLS.run))).toBe(false);
  expect(result).toMatchObject({ verdict: "unsupported", unsupported: { word: "not-found" } });
});

// protects=two Folders of one name under different parents are told apart by their paths, in the Folders' rows and in each Document's; fails_when=a count of one such Folder takes in the other's Documents, or moving a Document between them leaves the lists' version as it was.
test("Folders of one name are told apart by their paths", () => {
  const folder = (id: string, name: string, parentId: string | null) => ({ id, name, parentId });
  const seen = (inNorth: boolean) =>
    libraryLists({
      source: { kind: "library" },
      documents: [{ id: "d1", name: "Lease", kind: "pdf" }],
      folders: [
        folder("north", "North", null),
        folder("south", "South", null),
        folder("na", "Archive", "north"),
        folder("sa", "Archive", "south"),
      ],
      folderOf: new Map([["d1", inNorth ? "na" : "sa"]]),
      notes: [{ name: "Rundown", folderId: "sa" }],
    });

  const lists = seen(true);

  expect(lists.documents.rows).toEqual([["Lease", "pdf", "Archive", "North / Archive"]]);
  expect(lists.folders.rows).toEqual([
    ["North", "", "North", 1],
    ["South", "", "South", 0],
    ["Archive", "North", "North / Archive", 1],
    ["Archive", "South", "South / Archive", 0],
  ]);
  expect(lists.notes.rows).toEqual([["Rundown", "Archive", "South / Archive"]]);
  expect(libraryVersion(seen(false))).not.toBe(libraryVersion(lists));
});

// protects=a result on the Library's own lists that v0.1.0-alpha.9 made still stands after the update, while the lists say the same (#5046); fails_when=the version of the same lists is worked out another way, so every such result asks to be checked again.
test("lists that say the same keep the version an earlier IncarnaMind gave them", () => {
  const lists = libraryLists({
    source: { kind: "library" },
    documents: [
      { id: "d1", name: "Lease", kind: "pdf" },
      { id: "d2", name: "Plan", kind: "docx" },
    ],
    folders: [{ id: "f", name: "North", parentId: null }],
    folderOf: new Map([["d1", "f"]]),
    notes: [{ name: "Rundown", folderId: "f" }],
  });

  expect(libraryVersion(lists)).toBe("KLKOz7PXL3F_C486vIyvh9");
});

// protects=an outside check with no grant is offered no Library lists, while one with a grant gets only its own scoped lists and never the full Library; fails_when=listsFor falls back to the User's libraryLists for an outside check without outsideLists.
test("an outside check with no grant gets no Library lists", () => {
  const full = libraryLists({
    source: { kind: "library" },
    documents: [{ id: "d1", name: "Secret", kind: "pdf" }],
    folders: [],
    folderOf: new Map(),
    notes: [],
  });
  const granted = libraryLists({
    source: { kind: "scope", name: "Coast", more: 0 },
    documents: [{ id: "d2", name: "Tides", kind: "markdown" }],
    folders: [{ id: "f1", name: "Coast", parentId: null }],
    folderOf: new Map([["d2", "f1"]]),
    notes: [],
  });
  const deps = { libraryLists: () => full };

  expect(listsFor(deps, { outside: true })).toBeUndefined();
  expect(listsFor(deps, { outside: true, outsideLists: granted })?.(null)).toBe(granted);
  expect(listsFor(deps, {})?.(null)).toBe(full);
});

// protects=a Library-backed check stands for an outside reader only when its version matches the reader's grant and never when it carries a left-out wall count from outside the grant (#2525); fails_when=an outside reader accepts a Library mark without a grant, after a grant change, or from a User check that names walled Folders.
test("a Library-backed mark stands for an outside reader only at its grant version and never on a left-out wall count", () => {
  const scoped = libraryLists({
    source: { kind: "scope", name: "Coast", more: 0 },
    documents: [{ id: "d1", name: "Tides", kind: "markdown" }],
    folders: [{ id: "f1", name: "Coast", parentId: null }],
    folderOf: new Map([["d1", "f1"]]),
    notes: [],
  });
  const version = libraryVersion(scoped);
  const markOf = (source: LibrarySource, outside = true): ClaimCheckAttributes => {
    const citation = {
      passageId: version,
      documentId: LIBRARY_FACTS,
      documentName: LIBRARY_FACTS,
      contentHash: version,
      pageFrom: null,
      pageTo: null,
      location: {
        kind: "library" as const,
        source,
        fact: { kind: "documents" as const, count: 1 },
      },
      quote: "documents: 1",
      check: "found" as const,
      checkReason: null,
    };
    return {
      id: "lib-mark",
      request: "req-1",
      action: "find-support",
      state: "supported",
      reason: null,
      detail: null,
      providerId: null,
      modelId: null,
      text: CLAIM,
      evidence: citation,
      says: "The list has 1 Document.",
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: "f1", widened: false },
      versions: [{ documentId: LIBRARY_FACTS, contentHash: version }],
      excluded: [],
      checkedAt: "2026-11-26T09:00:00.000Z",
      ...(outside && { outside: true as const }),
    };
  };
  const nowBase = {
    footing: "not-yet-known" as const,
    text: CLAIM,
    folderId: "f1",
    scope: null,
    reach: new Set(["d1"]),
  };

  expect(
    claimCheckShown(markOf({ kind: "scope", name: "Coast", more: 0 }), {
      ...nowBase,
      versions: new Map([[LIBRARY_FACTS, version]]),
    }),
  ).toEqual({ state: "supported" });

  // No grant (no LIBRARY_FACTS version) -> does not stand.
  expect(
    claimCheckShown(markOf({ kind: "scope", name: "Coast", more: 0 }), {
      ...nowBase,
      versions: new Map(),
    }),
  ).toEqual({ state: "needs-recheck", why: "reach" });

  // Changed grant version -> stale library.
  expect(
    claimCheckShown(markOf({ kind: "scope", name: "Coast", more: 0 }), {
      ...nowBase,
      versions: new Map([[LIBRARY_FACTS, "different-version"]]),
    }),
  ).toEqual({ state: "needs-recheck", why: "library" });

  // User-made mark inside a walled Folder carries source.kind "scope" without `outside: true`: never stands for an outside reader.
  expect(
    claimCheckShown(markOf({ kind: "scope", name: "Coast", more: 0 }, false), {
      ...nowBase,
      versions: new Map([[LIBRARY_FACTS, version]]),
    }),
  ).toEqual({ state: "needs-recheck", why: "reach" });

  // Same rows, but mark carries User's whole-Library or left-out wall source -> never stands for an outside reader.
  expect(
    claimCheckShown(markOf({ kind: "library" }), {
      ...nowBase,
      versions: new Map([[LIBRARY_FACTS, version]]),
    }),
  ).toEqual({ state: "needs-recheck", why: "reach" });
  expect(
    claimCheckShown(markOf({ kind: "left-out", folders: 1 }), {
      ...nowBase,
      versions: new Map([[LIBRARY_FACTS, version]]),
    }),
  ).toEqual({ state: "needs-recheck", why: "reach" });

  // Document-quote evidence combined with a User-side Library working/version -> still rejected on reach.
  const mixedMark: ClaimCheckAttributes = {
    ...markOf({ kind: "library" }),
    evidence: {
      passageId: "p1",
      documentId: "d1",
      documentName: "Tides",
      contentHash: "h1",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Spring tides.",
      check: "found",
      checkReason: null,
    },
    versions: [
      { documentId: "d1", contentHash: "h1" },
      { documentId: LIBRARY_FACTS, contentHash: version },
    ],
    parts: [
      {
        ...pendingPart({ span: { start: 0, end: CLAIM.length }, kind: "fact" }),
        verdict: "supported",
        versions: [
          { documentId: "d1", contentHash: "h1" },
          { documentId: LIBRARY_FACTS, contentHash: version },
        ],
        working: {
          title: "Count",
          code: CODE,
          rows: [],
          ranAt: "2026-11-26T09:00:00.000Z",
          library: {
            source: { kind: "left-out", folders: 1 },
            lists: [{ list: "documents", count: 1 }],
          },
        },
      },
    ],
  };
  expect(
    claimCheckShown(mixedMark, {
      ...nowBase,
      versions: new Map([
        ["d1", "h1"],
        [LIBRARY_FACTS, version],
      ]),
    }),
  ).toEqual({ state: "needs-recheck", why: "reach" });
});

// protects=User's Check this Note in "changed" mode compares stored Library marks against the User's current Library lists version (`userVersions` in mindCheck.ts), so adding a Document re-checks stale Library marks while unchanged Libraries send nothing (#2525); fails_when=userVersions omits LIBRARY_FACTS and checkMind({ mode: "changed" }) skips stale Library checks.
test("User checkMind in changed mode re-checks a Library claim once a Document is added", async () => {
  const runtime = createFakeAnalysisRuntime({
    answer: (job) => {
      const table = job.inputs.find((each) => each.kind === "table" && each.name === "files");
      const count = table && table.kind === "table" ? table.rows.length : 0;
      return {
        output: {
          results: [figure("documents", count)],
          printed: "",
        },
      };
    },
  });
  const model = scriptedModel(
    (call) => {
      if (!isCheckRun(call)) return { text: JSON.stringify({ claims: [CLAIM] }) };
      const ran = call.results.find((result) => result.tool === ANALYSIS_TOOLS.run);
      if (!ran && call.tools.includes(ANALYSIS_TOOLS.run)) {
        return {
          calls: [
            {
              tool: ANALYSIS_TOOLS.run,
              input: {
                title: "Documents",
                inputs: [{ name: "files", library: "documents" }],
                code: CODE,
              },
            },
          ],
        };
      }
      const docs = Number(/- documents:\s*(\d+)/.exec(ran?.text ?? "")?.[1] ?? 0);
      return {
        text:
          docs === 2
            ? SUPPORTED
            : `Verdict: contradicted\nExplanation: The Library now holds ${docs} Documents.\nEvidence: []\nWorking: Counted ${docs} rows.`,
      };
    },
    { generate: (call) => ({ text: sortReply(call.prompt) }) },
  );
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
    analysisRuntime: runtime,
  });
  onTestFinished(() => core.close());
  const saved = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-test",
    modelId: "claude-haiku-5-5",
  });
  if (saved.service) await core.allowDataFlow("checks", saved.service.id);

  const sources = await createTempDataFolder();
  await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", "# Tides\n\nSpring tides.\n"),
    await writeSourceFile(sources, "Office.md", "# Office\n\nOpens at nine.\n"),
  ]);
  const mind = await core.createMind({ title: "Library check", folderId: null });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(CLAIM)]);
  await client.settled();

  const first = await core.checkMind({ requestId: "lib-r1", mindId: mind.id, mode: "changed" });
  expect(first.kind).toBe("checked");
  expect(runtime.jobs).toHaveLength(1);

  // Unchanged Library: plan says unchanged and changed mode sends nothing.
  expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({ kind: "unchanged" });
  const second = await core.checkMind({ requestId: "lib-r2", mindId: mind.id, mode: "changed" });
  expect(second).toEqual({ kind: "nothing" });
  expect(runtime.jobs).toHaveLength(1);

  // Adding a third Document changes the Library version: changed mode must re-check it.
  await addAndProcess(core, [
    await writeSourceFile(sources, "Quays.md", "# Quays\n\nTwo stone quays.\n"),
  ]);
  expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({
    kind: "ready",
    sentences: 1,
  });
  const third = await core.checkMind({ requestId: "lib-r3", mindId: mind.id, mode: "changed" });
  expect(third.kind).toBe("checked");
  expect(runtime.jobs).toHaveLength(2);
});

// protects=a sentence the check model marks Library: unsettled reads Not checked (library-unsettled) across all non-contradicted verdicts (and uncounted/unquoted contradicted), withholds a wrong Supported tick, and skips search-again / cite-first retries; fails_when=an unsettled Library sentence is marked Not found with Cut, Supported, or triggers extra requests.
test("Library: unsettled returns Not checked (library-unsettled) across non-contradicted verdicts and uncounted contradicted, and skips extra retries", async () => {
  for (const verdict of ["not found", "partly supported", "overstated", "own view", "supported"]) {
    const { core, outside, calls, repliesWith } = await setUp(counted(2));
    repliesWith(
      `Verdict: ${verdict}\nUnits: none\nLibrary: unsettled\nExplanation: The lists do not hold what the files cover.\nEvidence: []\nWorking: none`,
    );

    const result = await core.checkClaim({
      claim: "Your Library holds two Documents, mostly about the harbour.",
      mindId: outside.id,
    });

    expect(result, verdict).toMatchObject({ verdict: "not-checked", reason: "library-unsettled" });
    // One turn to call run_analysis and one turn to reply: never a search-again or cite-first retry.
    expect(calls, verdict).toHaveLength(2);
  }

  // Without a verified Document quote or a finished count of the lists, contradicted + Library: unsettled still reads library-unsettled.
  const searchOnlyCalls: ModelCall[] = [];
  const searchOnlyModel = scriptedModel(
    (call) => {
      if (!isCheckRun(call)) return { text: "" };
      searchOnlyCalls.push(call);
      if (!call.results.some((result) => result.tool === "search_documents")) {
        return { calls: [{ tool: "search_documents", input: { query: "harbour" } }] };
      }
      return {
        text: "Verdict: contradicted\nUnits: none\nLibrary: unsettled\nExplanation: The lists do not settle what the files cover.\nEvidence: []",
      };
    },
    { generate: () => ({ text: "{}" }) },
  );
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(searchOnlyModel).createChatModel,
    analysisRuntime: createFakeAnalysisRuntime({ answer: () => counted(2) }),
  });
  onTestFinished(() => core.close());
  const saved = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-test",
    modelId: "claude-haiku-5-5",
  });
  if (saved.service) await core.allowDataFlow("checks", saved.service.id);
  const sources = await createTempDataFolder();
  await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", "# Tides\n\nSpring tides.\n"),
  ]);
  const mind = await core.createMind({ title: "Uncounted", folderId: null });
  const uncounted = await core.checkClaim({
    claim: "Your Library holds two Documents, mostly about the harbour.",
    mindId: mind.id,
  });
  expect(uncounted).toMatchObject({ verdict: "not-checked", reason: "library-unsettled" });
  expect(searchOnlyCalls).toHaveLength(1);
});

// protects=a Contradicted verdict backed by a finished count of the Library's lists is never softened to library-unsettled even when the model also writes Library: unsettled on a mixed claim; fails_when=a real Library count contradiction is hidden behind Not checked.
test("finished Library list count keeps Contradicted even when the model also writes Library: unsettled", async () => {
  const { core, outside, repliesWith } = await setUp(counted(6));
  repliesWith(
    "Verdict: contradicted\nUnits: none\nLibrary: unsettled\nExplanation: Your Library holds 6 Documents, not 11.\nEvidence: []\nWorking: Counted 6 Documents.",
  );

  const result = await core.checkClaim({
    claim: "Your Library holds 11 Documents, mostly property and legal material.",
    mindId: outside.id,
  });

  expect(result.verdict).toBe("contradicted");
  if (result.verdict !== "contradicted") return;
  expect(result.evidence).toMatchObject({
    documentId: LIBRARY_FACTS,
    location: { kind: "library", fact: { kind: "documents", count: 2 } },
  });
});

// protects=a sentence that says Library: unsettled after a failed missing-column run still reads library-unsettled, while a settleable count whose run failed keeps rows-run-failed; fails_when=a missing-column Library failure hides library-unsettled or masks a real count error.
test("Library: unsettled after a failed Library run returns library-unsettled, while settled keeps rows-run-failed", async () => {
  const unsettled = await setUp({
    end: { kind: "error", message: "KeyError: 'added_at'", line: 1 },
  });
  unsettled.repliesWith(
    "Verdict: not found\nUnits: none\nLibrary: unsettled\nExplanation: The lists do not hold dates added.\nEvidence: []",
  );
  expect(
    await unsettled.core.checkClaim({
      claim: "Two Documents were added in October.",
      mindId: unsettled.outside.id,
    }),
  ).toMatchObject({ verdict: "not-checked", reason: "library-unsettled" });

  const settled = await setUp({
    end: { kind: "error", message: "KeyError: 'bad'", line: 1 },
  });
  settled.repliesWith(
    "Verdict: supported\nUnits: none\nLibrary: settled\nExplanation: Counted.\nEvidence: []",
  );
  expect(await settled.core.checkClaim({ claim: CLAIM, mindId: settled.outside.id })).toMatchObject(
    { verdict: "not-checked", reason: "rows-run-failed" },
  );
});

// protects=a Contradicted verdict backed by a verified Document quote is never softened by Library: unsettled, while cite carrying library: unsettled on non-contradicted verdicts returns library-unsettled; fails_when=a real Document contradiction is hidden or cite's library field is dropped.
test("verified Document quote keeps Contradicted even with Library: unsettled, while cite library: unsettled withholds Supported", async () => {
  const runWithCite = async (verdict: "supported" | "contradicted") => {
    const model = scriptedModel(
      (call) => {
        if (!isCheckRun(call)) return { text: "" };
        const search = call.results.find((result) => result.tool === "search_documents");
        if (!search)
          return { calls: [{ tool: "search_documents", input: { query: "spring tides" } }] };
        return {
          calls: [
            {
              tool: "cite",
              input: {
                citations: [
                  {
                    marker: 1,
                    passage: "P1",
                    location: "§ Tides",
                    quote: "Spring tides come at new moon.",
                  },
                ],
                verdict,
                units: "none",
                library: "unsettled",
                explanation: "Checked against the Document.",
              },
            },
          ],
        };
      },
      { generate: () => ({ text: "{}" }) },
    );
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
      analysisRuntime: createFakeAnalysisRuntime({ answer: () => counted(2) }),
    });
    onTestFinished(() => core.close());
    const saved = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-test",
      modelId: "claude-haiku-5-5",
    });
    if (saved.service) await core.allowDataFlow("checks", saved.service.id);
    const sources = await createTempDataFolder();
    await addAndProcess(core, [
      await writeSourceFile(sources, "Tides.md", "# Tides\n\nSpring tides come at new moon.\n"),
    ]);
    const mind = await core.createMind({ title: "Note", folderId: null });
    return core.checkClaim({
      claim: "Your Library holds two Documents and spring tides come at quarter moon.",
      mindId: mind.id,
    });
  };

  expect(await runWithCite("contradicted")).toMatchObject({ verdict: "contradicted" });
  expect(await runWithCite("supported")).toMatchObject({
    verdict: "not-checked",
    reason: "library-unsettled",
  });
});

// protects=when Python is unavailable and Library lists are not offered, Library: unsettled is ignored so non-Library checks stay unchanged; fails_when=Library: unsettled fires without countsLibrary.
test("with no Python on this computer, Library: unsettled is ignored", async () => {
  const { core, outside, repliesWith } = await setUp("none");
  repliesWith(
    "Verdict: not found\nUnits: none\nLibrary: unsettled\nExplanation: No Passage states this.\nEvidence: []",
  );

  const result = await core.checkClaim({
    claim: "Your Library holds two Documents, mostly about tides.",
    mindId: outside.id,
  });

  expect(result).toMatchObject({ verdict: "unsupported", unsupported: { word: "not-found" } });
});

// protects=an unchanged library-unsettled sentence is treated as settled by checkMind in changed mode and addedCouldChange, and re-checked once the sentence is edited or the Library changes (#2525); fails_when=changed mode loops on library-unsettled or misses edits and Library updates.
test("checkMind in changed mode holds library-unsettled until edited or the Library changes", async () => {
  const sentence = "Your Library holds two Documents, mostly about the harbour.";
  let checkCalls = 0;
  const runtime = createFakeAnalysisRuntime({ answer: () => counted(2) });
  const model = scriptedModel(
    (call) => {
      if (!isCheckRun(call)) return { text: "" };
      const ran = call.results.some((result) => result.tool === ANALYSIS_TOOLS.run);
      if (!ran && call.tools.includes(ANALYSIS_TOOLS.run)) {
        checkCalls++;
        return {
          calls: [
            {
              tool: ANALYSIS_TOOLS.run,
              input: {
                title: "Documents",
                inputs: [{ name: "files", library: "documents" }],
                code: CODE,
              },
            },
          ],
        };
      }
      return {
        text: "Verdict: not found\nUnits: none\nLibrary: unsettled\nExplanation: Lists do not hold what files cover.\nEvidence: []",
      };
    },
    { generate: (call) => ({ text: sortReply(call.prompt) }) },
  );
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
    analysisRuntime: runtime,
  });
  onTestFinished(() => core.close());
  const saved = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-test",
    modelId: "claude-haiku-5-5",
  });
  if (saved.service) await core.allowDataFlow("checks", saved.service.id);
  const sources = await createTempDataFolder();
  await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", "# Tides\n\nSpring tides.\n"),
    await writeSourceFile(sources, "Office.md", "# Office\n\nOpens at nine.\n"),
  ]);
  const mind = await core.createMind({ title: "Unsettled", folderId: null });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(sentence)]);
  await client.settled();

  const first = await core.checkMind({ requestId: "u-r1", mindId: mind.id, mode: "changed" });
  expect(first.kind).toBe("checked");
  expect(checkCalls).toBe(1);

  // Unchanged Note and Library: changed mode holds library-unsettled and sends nothing.
  expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({ kind: "unchanged" });
  expect(await core.checkMind({ requestId: "u-r2", mindId: mind.id, mode: "changed" })).toEqual({
    kind: "nothing",
  });
  expect(checkCalls).toBe(1);

  expect(
    addedCouldChange(
      {
        id: "m1",
        request: "u-r1",
        action: "find-support",
        state: "not-checked",
        reason: "library-unsettled",
        detail: null,
        providerId: null,
        modelId: null,
        text: sentence,
        evidence: null,
        says: null,
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        scope: { folderId: null, widened: false },
        versions: [],
        excluded: [],
        checkedAt: "2026-11-28T00:00:00.000Z",
      },
      { state: "not-checked", reason: "library-unsettled" },
    ),
  ).toBe(false);

  // Adding a Document changes LIBRARY_FACTS version, so changed mode re-checks it.
  await addAndProcess(core, [
    await writeSourceFile(sources, "Quays.md", "# Quays\n\nTwo stone quays.\n"),
  ]);
  expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({
    kind: "ready",
    sentences: 1,
  });
  await core.checkMind({ requestId: "u-r3", mindId: mind.id, mode: "changed" });
  expect(checkCalls).toBe(2);

  // Editing the sentence also makes changed mode re-check it.
  writeMind(client, [note("Your Library holds three Documents, mostly about the harbour.")]);
  await client.settled();
  expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({
    kind: "ready",
    sentences: 1,
  });
  await core.checkMind({ requestId: "u-r4", mindId: mind.id, mode: "changed" });
  expect(checkCalls).toBe(3);
});

// protects=Library: unsettled returned after search_documents alone (without run_analysis) still records LIBRARY_FACTS in versions so adding a Document flips planMindCheck(changed) to ready rather than permanently wedging the mark (#2525); fails_when=LIBRARY_FACTS is missing from versions on search-only library-unsettled checks.
test("Library: unsettled after search_documents without run_analysis records LIBRARY_FACTS and re-checks when Library changes", async () => {
  const sentence = "Two of your Documents were added in October.";
  let checkCalls = 0;
  const runtime = createFakeAnalysisRuntime({ answer: () => counted(2) });
  const model = scriptedModel(
    (call) => {
      if (!isCheckRun(call)) return { text: "" };
      checkCalls++;
      if (!call.results.some((result) => result.tool === "search_documents")) {
        return { calls: [{ tool: "search_documents", input: { query: "October" } }] };
      }
      return {
        text: "Verdict: not found\nUnits: none\nLibrary: unsettled\nExplanation: The lists do not hold dates added.\nEvidence: []",
      };
    },
    { generate: (call) => ({ text: sortReply(call.prompt) }) },
  );
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
    analysisRuntime: runtime,
  });
  onTestFinished(() => core.close());
  const saved = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-test",
    modelId: "claude-haiku-5-5",
  });
  if (saved.service) await core.allowDataFlow("checks", saved.service.id);
  const sources = await createTempDataFolder();
  await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", "# Tides\n\nSpring tides.\n"),
    await writeSourceFile(sources, "Office.md", "# Office\n\nOpens at nine.\n"),
  ]);
  const mind = await core.createMind({ title: "Search-only unsettled", folderId: null });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(sentence)]);
  await client.settled();

  const direct = await core.checkClaim({ claim: sentence, mindId: mind.id });
  expect(direct).toMatchObject({ verdict: "not-checked", reason: "library-unsettled" });
  expect(direct.versions.some((version) => version.documentId === LIBRARY_FACTS)).toBe(true);
  expect(runtime.jobs).toHaveLength(0);

  checkCalls = 0;
  const first = await core.checkMind({ requestId: "su-r1", mindId: mind.id, mode: "changed" });
  expect(first.kind).toBe("checked");
  expect(checkCalls).toBe(1);
  expect(runtime.jobs).toHaveLength(0);

  expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({ kind: "unchanged" });

  await addAndProcess(core, [
    await writeSourceFile(sources, "Quays.md", "# Quays\n\nTwo stone quays.\n"),
  ]);
  expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({
    kind: "ready",
    sentences: 1,
  });
  await core.checkMind({ requestId: "su-r2", mindId: mind.id, mode: "changed" });
  expect(checkCalls).toBe(2);
});

// protects=User-made library-unsettled marks (outside !== true) are owned by the User and never exposed or overwritten by outside agents, while an outside agent's own library-unsettled mark (outside: true) stands on its matching grant version and goes stale when the grant changes or disappears (#2525); fails_when=isUserLibraryCheck or libraryInReach misses library-unsettled marks.
test("User library-unsettled marks fail closed for outside readers while outside agent marks follow grant reach", () => {
  const sentence = "Two of your Documents were added in October.";
  const version = "grant-v1";
  const markOf = (outside: boolean, withVersion = true): ClaimCheckAttributes => ({
    id: "u-mark",
    request: "r1",
    action: "find-support",
    state: "not-checked",
    reason: "library-unsettled",
    detail: null,
    providerId: null,
    modelId: null,
    text: sentence,
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: withVersion ? [{ documentId: LIBRARY_FACTS, contentHash: version }] : [],
    excluded: [],
    checkedAt: "2026-11-28T00:00:00.000Z",
    ...(outside && { outside: true as const }),
    parts: [
      {
        ...pendingPart({ span: { start: 0, end: sentence.length }, kind: "fact" }),
        verdict: "not-checked",
        reason: "library-unsettled",
        versions: withVersion ? [{ documentId: LIBRARY_FACTS, contentHash: version }] : [],
      },
    ],
  });
  const nowBase = {
    footing: "not-yet-known" as const,
    text: sentence,
    folderId: null,
    scope: null,
    reach: new Set(["d1"]),
  };

  // User-made library-unsettled (with or without LIBRARY_FACTS version): User-owned, fails closed on reach even on matching hash.
  const userMark = markOf(false, true);
  expect(isUserLibraryCheck(userMark)).toBe(true);
  expect(
    claimCheckShown(userMark, { ...nowBase, versions: new Map([[LIBRARY_FACTS, version]]) }),
  ).toEqual({ state: "needs-recheck", why: "reach" });

  const legacyUserMark = markOf(false, false);
  expect(isUserLibraryCheck(legacyUserMark)).toBe(true);
  expect(
    claimCheckShown(legacyUserMark, { ...nowBase, versions: new Map([[LIBRARY_FACTS, version]]) }),
  ).toEqual({ state: "needs-recheck", why: "reach" });

  // Outside agent's own library-unsettled mark (outside: true): stands on matching grant, stale on changed grant, fails closed without grant.
  const agentMark = markOf(true, true);
  expect(isUserLibraryCheck(agentMark)).toBe(false);
  expect(
    claimCheckShown(agentMark, { ...nowBase, versions: new Map([[LIBRARY_FACTS, version]]) }),
  ).toEqual({ state: "not-checked", reason: "library-unsettled" });
  expect(
    claimCheckShown(agentMark, { ...nowBase, versions: new Map([[LIBRARY_FACTS, "grant-v2"]]) }),
  ).toEqual({ state: "needs-recheck", why: "library" });
  expect(claimCheckShown(agentMark, { ...nowBase, versions: new Map() })).toEqual({
    state: "needs-recheck",
    why: "reach",
  });

  // Own-AI report_check mark carrying both User LIBRARY_FACTS and agent GRANT_LIBRARY_FACTS:
  // User compares against LIBRARY_FACTS, agent compares against GRANT_LIBRARY_FACTS with no mismatch or privacy leak.
  const dualVersions = [
    { documentId: LIBRARY_FACTS, contentHash: "user-v1" },
    { documentId: GRANT_LIBRARY_FACTS, contentHash: version },
  ];
  const ownAiMark: ClaimCheckAttributes = {
    ...agentMark,
    versions: dualVersions,
    parts: agentMark.parts?.map((part) => ({ ...part, versions: dualVersions })),
  };
  expect(isUserLibraryCheck(ownAiMark)).toBe(false);
  expect(
    claimCheckShown(ownAiMark, {
      ...nowBase,
      reach: null,
      versions: new Map([[LIBRARY_FACTS, "user-v1"]]),
    }),
  ).toEqual({ state: "not-checked", reason: "library-unsettled" });
  expect(
    claimCheckShown(ownAiMark, {
      ...nowBase,
      reach: null,
      versions: new Map([[LIBRARY_FACTS, "user-v2"]]),
    }),
  ).toEqual({ state: "needs-recheck", why: "library" });
  expect(
    claimCheckShown(ownAiMark, {
      ...nowBase,
      versions: new Map([[LIBRARY_FACTS, version]]),
    }),
  ).toEqual({ state: "not-checked", reason: "library-unsettled" });
  expect(
    claimCheckShown(ownAiMark, {
      ...nowBase,
      versions: new Map([[LIBRARY_FACTS, "grant-v2"]]),
    }),
  ).toEqual({ state: "needs-recheck", why: "library" });
  expect(claimCheckShown(ownAiMark, { ...nowBase, versions: new Map() })).toEqual({
    state: "needs-recheck",
    why: "reach",
  });

  // A non-outside mark carrying GRANT_LIBRARY_FACTS still fails closed as User-owned even on matching hashes.
  const matchingDualVersions = [
    { documentId: LIBRARY_FACTS, contentHash: version },
    { documentId: GRANT_LIBRARY_FACTS, contentHash: version },
  ];
  const tamperedUserMark: ClaimCheckAttributes = {
    ...userMark,
    versions: matchingDualVersions,
    parts: userMark.parts?.map((part) => ({ ...part, versions: matchingDualVersions })),
  };
  expect(isUserLibraryCheck(tamperedUserMark)).toBe(true);
  expect(
    claimCheckShown(tamperedUserMark, {
      ...nowBase,
      versions: new Map([[LIBRARY_FACTS, version]]),
    }),
  ).toEqual({ state: "needs-recheck", why: "reach" });
});
