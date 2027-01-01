/**
 * Outside-agent file checks attach excluded same-text copies (such as a PDF printed from the checked
 * Word file, #2216) to `unsupported` verdicts so the claim card names the left-out copy just as
 * built-in checks do.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { ALL_SHARED_ID } from "../../src/core";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder } from "../helpers/documents";
import { exportMind, linkWithExports } from "../helpers/evidence";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { agreement } from "../helpers/sameTextAgreements";
import { printedPdf, wordOf } from "../helpers/sameTextFiles";
import { wordFile, paragraph as wordParagraph } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

interface Task {
  mindId: string;
  task: string;
  sentences: { n: number; text: string }[];
}

async function callJson<T>(
  agent: Awaited<ReturnType<typeof connectLegacyAgent>>,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = await agent.callTool({ name, arguments: args });
  const content = (result.content as { type: string; text?: string }[] | undefined) ?? [];
  const text = content.find((item) => item.type === "text")?.text ?? "";
  if (result.isError) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text) as T;
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

// protects=an outside-agent file check attaches same-text copies to unsupported marks so the claim card shows "Also in …: not counted" (#2216, #4256); fails_when=outside-agent unsupported results leave excluded empty when a PDF copy of the checked Word file is in the Library
test("an outside-agent check of a Word file names its PDF copy as same-text excluded on unsupported marks", async () => {
  const { core, models } = await startAgentsCore(checkingModel({}), {}, { modelSetUp: false });
  const folder = await createSourceFolder();
  const text = agreement("en");
  const wordPath = join(folder, "Services Agreement.docx");
  const pdfPath = join(folder, "Services Agreement.pdf");
  const otherPath = join(folder, "Side note.md");
  await writeFile(wordPath, wordOf(text, "en"));
  await writeFile(pdfPath, printedPdf([text], "en", "Services Agreement").bytes);
  await writeFile(otherPath, "# Side note\n\nNo clause of the agreement appears here.\n");

  const docs = await addAndProcess(core, [wordPath, pdfPath, otherPath], 60_000);
  const word = docs.find((each) => each.path === wordPath);
  const pdf = docs.find((each) => each.path === pdfPath);
  if (!word || !pdf) throw new Error("Expected Word and PDF documents to be added.");

  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);

  await core.checkItem({ item: { kind: "file", documentId: word.id }, pairingId: "none" });
  const client = await connectToFileCheck(core, word.id);
  await core.askAgent({ pairingId: pairing.id, mindId: client.targetId, ask: { kind: "check" } });
  const task = await callJson<Task>(agent, "check_mind_yourself", {
    mindId: client.targetId,
    from: 0,
    count: 1,
  });
  const first = task.sentences[0];
  if (!first) throw new Error("Expected at least one sentence in the file check task.");

  await callJson(agent, "report_check", {
    mindId: client.targetId,
    task: task.task,
    results: [
      {
        n: first.n,
        verdict: "not found",
        explanation: "No other Document backs this clause.",
      },
    ],
  });

  await client.settled();
  const spans = claimSpans(readMind(client), null);
  const mark = spans.find((each) => each.check.state === "unsupported");
  expect(mark).toBeDefined();
  expect(mark?.check.excluded).toEqual([
    { documentId: pdf.id, documentName: pdf.name, reason: "same-text" },
  ]);
  expect(models.specs).toHaveLength(0);
}, 60_000);

// protects=an outside-agent Note check attaches its own snapshot (own-note) and marked workings (own-workings) to unsupported marks, and preserves yourNoteAt on support from another Note's snapshot (#335, #897, #4256); fails_when=outside-agent checks drop yourNoteAt or leave excluded empty for own-note and own-workings
test("outside-agent Note checks attach own-note and own-workings exclusions and preserve yourNoteAt", async () => {
  const { core, models } = await startAgentsCore(checkingModel({}), {}, { modelSetUp: false });
  const folder = await createSourceFolder();
  const controlPath = join(folder, "Tides.txt");
  const workingsPath = join(folder, "Workings.txt");
  const claimFromOtherNote = "Harbours publish the times of high water every week.";
  const claimOnlyInSelf = "Penguins nest on the harbour cliffs every spring.";
  const claimOnlyInWorkings = "The eastern breakwater was rebuilt in 1994.";
  await writeFile(controlPath, "Spring tides come at new moon and full moon.\n");
  await writeFile(workingsPath, `${claimOnlyInWorkings}\n`);

  const docs = await addAndProcess(core, [controlPath, workingsPath], 60_000);
  const workings = docs.find((each) => each.path === workingsPath);
  if (!workings) throw new Error("Expected Workings document to be added.");
  await core.setNotCited(workings.id, true);

  // Another Note saved as a source.
  const otherNote = await core.createMind({ title: "Field visit" });
  const otherClient = await connectToMind(core, otherNote.id);
  writeMind(otherClient, [note(claimFromOtherNote)]);
  await otherClient.settled();
  const otherSnapshot = await core.saveMindAsSource(otherNote.id);
  await expect
    .poll(async () => (await core.listDocuments()).find((d) => d.id === otherSnapshot.id)?.status, {
      timeout: 30_000,
    })
    .toBe("ready");
  const readyOtherSnapshot = (await core.listDocuments()).find((d) => d.id === otherSnapshot.id);
  if (!readyOtherSnapshot?.yourNote?.snapshotAt) {
    throw new Error("Expected snapshotAt on Field visit snapshot.");
  }

  // The Note being checked, saved as its own source before adding the workings-only and unrelated lines.
  const claimNowhere = "Volcanic ash closed the northern runway in October.";
  const draft = await core.createMind({ title: "Draft" });
  const draftClient = await connectToMind(core, draft.id);
  writeMind(draftClient, [note(claimFromOtherNote), note(claimOnlyInSelf)]);
  await draftClient.settled();
  const ownSnapshot = await core.saveMindAsSource(draft.id);
  await expect
    .poll(async () => (await core.listDocuments()).find((d) => d.id === ownSnapshot.id)?.status, {
      timeout: 30_000,
    })
    .toBe("ready");
  writeMind(draftClient, [
    note(claimFromOtherNote),
    note(claimOnlyInSelf),
    note(claimOnlyInWorkings),
    note(claimNowhere),
  ]);
  await draftClient.settled();

  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  try {
    const read = await callJson<{ passages: { text: string }[] }>(agent, "read_passages", {
      documentId: otherSnapshot.id,
      cited: true,
    });
    const allText = read.passages.map((each) => each.text).join("\n");
    const otherHandle = allText.match(/\[:\d+\.\d+[a-z]{2}\]/)?.[0];
    if (!otherHandle) throw new Error("Expected handle for Field visit snapshot.");

    await core.askAgent({ pairingId: pairing.id, mindId: draft.id, ask: { kind: "check" } });
    const task = await callJson<Task>(agent, "check_mind_yourself", {
      mindId: draft.id,
      from: 0,
      count: 10,
    });
    const byText = (wanted: string) => {
      const hit = task.sentences.find((each) => each.text.includes(wanted));
      if (!hit) throw new Error(`Missing sentence in check task: ${wanted}`);
      return hit;
    };

    await callJson(agent, "report_check", {
      mindId: draft.id,
      task: task.task,
      results: [
        {
          n: byText(claimFromOtherNote).n,
          verdict: "supported",
          cites: [otherHandle],
          explanation: "Supported by Field visit snapshot.",
        },
        {
          n: byText(claimOnlyInSelf).n,
          verdict: "not found",
          explanation: "Only stated in this Note's own snapshot.",
        },
        {
          n: byText(claimOnlyInWorkings).n,
          verdict: "not found",
          explanation: "Only stated in marked workings.",
        },
        {
          n: byText(claimNowhere).n,
          verdict: "not found",
          explanation: "Not stated anywhere.",
        },
      ],
    });

    await draftClient.settled();
    const spans = claimSpans(readMind(draftClient), null);

    const supported = spans.find((each) => each.check.text.includes(claimFromOtherNote));
    expect(supported?.check.state).toBe("supported");
    expect(supported?.check.evidence?.yourNoteAt).toBeTruthy();
    expect(
      Math.abs(
        Date.parse(supported?.check.evidence?.yourNoteAt ?? "") -
          Date.parse(readyOtherSnapshot.yourNote.snapshotAt),
      ),
    ).toBeLessThan(5_000);

    const selfExcluded = spans.find((each) => each.check.text.includes(claimOnlyInSelf));
    expect(selfExcluded?.check.state).toBe("unsupported");
    expect(selfExcluded?.check.excluded).toEqual([
      { documentId: ownSnapshot.id, documentName: ownSnapshot.name, reason: "own-note" },
    ]);

    const workingsExcluded = spans.find((each) => each.check.text.includes(claimOnlyInWorkings));
    expect(workingsExcluded?.check.state).toBe("unsupported");
    expect(workingsExcluded?.check.excluded).toEqual([
      { documentId: workings.id, documentName: workings.name, reason: "own-workings" },
    ]);

    const unrelated = spans.find((each) => each.check.text.includes(claimNowhere));
    expect(unrelated?.check.state).toBe("unsupported");
    expect(unrelated?.check.excluded).toEqual([]);

    expect(models.specs).toHaveLength(0);
  } finally {
    await agent.close();
  }
}, 60_000);

// protects=an outside-agent check of a Note imported from a Word file attaches checked-document exclusions to unsupported sentences from the imported file and not to unrelated sentences (#4670); fails_when=outside-agent checks drop checked-document exclusions when a Note was imported from a Word file
test("an outside-agent check of a Word-imported Note names its source file as checked-document excluded", async () => {
  const { core, models } = await startAgentsCore(checkingModel({}), {}, { modelSetUp: false });
  const folder = await createSourceFolder();
  const importedClaim = "Harbours publish the times of high water every week.";
  const unrelatedClaim = "Volcanic ash closed the northern runway in October.";
  const otherPath = join(folder, "Seabirds.txt");
  await writeFile(otherPath, "Penguins nest on the harbour cliffs every spring.\n");
  await addAndProcess(core, [otherPath], 60_000);

  const { mindId, client } = await importWordBytes(
    core,
    folder,
    wordFile({ body: wordParagraph(importedClaim) }),
    { name: "Draft memo.docx", origin: "own", folderId: null, addOriginal: true },
  );
  await expect
    .poll(
      async () => (await core.listDocuments()).find((each) => each.name === "Draft memo")?.status,
      { timeout: 30_000 },
    )
    .toBe("ready");
  const memo = (await core.listDocuments()).find((each) => each.name === "Draft memo");
  if (!memo) throw new Error("Expected Draft memo document to be added.");

  writeMind(client, [note(importedClaim), note(unrelatedClaim)]);
  await client.settled();

  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  try {
    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
    const task = await callJson<Task>(agent, "check_mind_yourself", {
      mindId,
      from: 0,
      count: 10,
    });
    const byText = (wanted: string) => {
      const hit = task.sentences.find((each) => each.text.includes(wanted));
      if (!hit) throw new Error(`Missing sentence in check task: ${wanted}`);
      return hit;
    };

    await callJson(agent, "report_check", {
      mindId,
      task: task.task,
      results: [
        {
          n: byText(importedClaim).n,
          verdict: "not found",
          explanation: "Only stated in the imported Word file itself.",
        },
        {
          n: byText(unrelatedClaim).n,
          verdict: "not found",
          explanation: "Not stated in any Document.",
        },
      ],
    });

    await client.settled();
    const spans = claimSpans(readMind(client), null);
    const imported = spans.find((each) => each.check.text.includes(importedClaim));
    expect(imported?.check.state).toBe("unsupported");
    expect(imported?.check.excluded).toEqual([
      { documentId: memo.id, documentName: memo.name, reason: "checked-document" },
    ]);

    const unrelated = spans.find((each) => each.check.text.includes(unrelatedClaim));
    expect(unrelated?.check.state).toBe("unsupported");
    expect(unrelated?.check.excluded).toEqual([]);
    expect(models.specs).toHaveLength(0);
  } finally {
    await agent.close();
  }
}, 60_000);

// protects=an outside-agent check says which sentence only a file IncarnaMind wrote holds, so its card can offer Count it (#332); fails_when=the sentence reads as not found with no word on the file, or an unrelated sentence names it
test("an outside-agent check names the exported Note's file that says an unsupported sentence", async () => {
  const { core } = await startAgentsCore(checkingModel({}), {}, { modelSetUp: false });
  const exportedClaim = "Harbours publish the times of high water every week.";
  const unrelatedClaim = "Volcanic ash closed the northern runway in October.";
  await linkWithExports(core, [
    { name: "Seabirds.txt", contents: "Penguins nest on the harbour cliffs every spring.\n" },
  ]);
  const exported = await exportMind(core, "Harbour times", exportedClaim);
  const draft = await core.createMind({ title: "Harbour memo" });
  const client = await connectToMind(core, draft.id);
  writeMind(client, [note(exportedClaim), note(unrelatedClaim)]);
  await client.settled();

  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  try {
    await core.askAgent({ pairingId: pairing.id, mindId: draft.id, ask: { kind: "check" } });
    const task = await callJson<Task>(agent, "check_mind_yourself", {
      mindId: draft.id,
      from: 0,
      count: 10,
    });
    await callJson(agent, "report_check", {
      mindId: draft.id,
      task: task.task,
      results: task.sentences.map(({ n }) => ({
        n,
        verdict: "not found",
        explanation: "Not stated in any Document.",
      })),
    });
    await client.settled();
    const excludedOf = (claim: string) =>
      claimSpans(readMind(client), null).find((each) => each.check.text.includes(claim))?.check
        .excluded;
    expect(excludedOf(exportedClaim)).toEqual([
      { documentId: exported.id, documentName: exported.name, reason: "own-file" },
    ]);
    expect(excludedOf(unrelatedClaim)).toEqual([]);
  } finally {
    await agent.close();
  }
}, 60_000);
