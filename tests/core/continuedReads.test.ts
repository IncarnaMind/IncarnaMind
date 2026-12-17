/**
 * Reading on after a program cuts one of IncarnaMind's results (#4132): a continuation of a Folder
 * read gives only what is still in that Folder and in reach, as the read it continues does, and a
 * cut part can be read again whole.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { NoteTurnEvent } from "../../src/core/api";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { type Agent, type RunRequest, runner } from "../helpers/ownRunShared";

interface PartOut {
  part: number;
  parts: number;
  plan: string;
  documents: { documentId: string; document: string; text?: string; next?: string }[];
  gone?: string;
  sinceIds?: string[];
  morePlan?: string;
  moreParts?: number;
}

interface Harbour {
  core: Core;
  sources: string;
  pairingId: string;
  folders: Record<"harbour" | "docks" | "elsewhere" | "legal", string>;
  docs: { id: string; name: string }[];
  turns: NoteTurnEvent[];
}

const SENTENCE =
  "Berth readings, tide gauges and vessel movements recorded for the seasonal audit. ";

const log = (at: number, repeat = 26) => ({
  name: `Harbour log ${String(at).padStart(3, "0")}.md`,
  body: `# Harbour log ${at}\n\nMARKER-${at}: ${SENTENCE.repeat(repeat)}`,
});

const outOf = (result: unknown) => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  return {
    refused: isError ? (content?.[0]?.text ?? "") : null,
    out: structuredContent as PartOut,
  };
};

/**
 * A Note in "Harbour" whose conversation runs on the User's own Codex, given Harbour and Docks; its
 * Folders "Elsewhere", not given, and "Legal", walled inside Harbour; `logs` filed in Harbour; and
 * a request whose run `act` plays.
 */
async function harbourRun(
  logs: { name: string; body: string }[],
  act: (agent: Agent, request: RunRequest, harbour: Harbour) => Promise<void>,
) {
  let harbour: Harbour | undefined;
  let failed: unknown;
  const run = runner(async (agent, request) => {
    try {
      if (!harbour) throw new Error("The harbour isn't ready.");
      await act(agent, request, harbour);
    } catch (error) {
      failed = error;
    }
    return { kind: "finished", reply: "Done." };
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: run.adapter, conversationFiles: false },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const folder = (name: string, parentId: string | null = null, keepInside = false) =>
    core.createLibraryGroup({ name, description: "", parentId, keepInside });
  const folders = {
    harbour: (await folder("Harbour")).id,
    docks: (await folder("Docks")).id,
    elsewhere: (await folder("Elsewhere")).id,
    legal: "",
  };
  folders.legal = (await folder("Legal", folders.harbour, true)).id;
  const docs = await addAndProcess(
    core,
    await Promise.all(logs.map((each) => writeSourceFile(sources, each.name, each.body))),
  );
  for (const doc of docs) await core.assignDocumentGroup(doc.id, folders.harbour);
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: "Codex",
    client: "codex",
    folderIds: [folders.harbour, folders.docks],
    propose: true,
  });
  core.on("consent.requested", (request) => void core.respondToConsent(request.requestId, true));
  const mind = await core.createMind({ title: "Harbour notes", folderId: folders.harbour });
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (turn) => turns.push(turn));
  harbour = { core, sources, pairingId: pairing.id, folders, docs, turns };
  const asked = await core.askInNote({ mindId: mind.id, words: "Read every Harbour log" });
  if (asked.kind !== "started") throw new Error("The request didn't start.");
  await expect
    .poll(() => turns.some((turn) => turn.state !== "working"), { timeout: 20_000 })
    .toBe(true);
  if (failed) throw failed;
  return turns;
}

describe("a continuation of a Folder read, read after the Folder changed (#4132)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  /**
   * Reads the Folder whole, has the program cut it, reads the plan's parts again at the smaller
   * bound until one leaves a continuation, lets
   * `change` change the Library, then reads every part of the continuation: what each part gives.
   */
  const continuedAfter = async (change: (harbour: Harbour, unread: string[]) => Promise<void>) => {
    const outer: PartOut[] = [];
    const continued: ReturnType<typeof outOf>[] = [];
    await harbourRun(
      Array.from({ length: 40 }, (_, at) => log(at + 1)),
      async (agent, request, harbour) => {
        const read = async (args: Record<string, unknown>) =>
          outOf(
            await agent.callTool({
              name: "read_passages",
              arguments: { folderId: harbour.folders.harbour, cited: true, ...args },
            }),
          );
        request.onPartDelivery?.(true);
        const whole = await read({ part: 1 });
        expect(whole.refused).toBeNull();
        expect(whole.out.morePlan).toBeUndefined();
        request.onOutputTruncated?.();
        const { plan, parts } = whole.out;
        for (let part = 1; part <= parts && !outer.at(-1)?.morePlan; part++) {
          const { refused, out } = await read({ plan, part });
          expect(refused).toBeNull();
          outer.push(out);
        }
        const more = outer.at(-1);
        if (!more?.morePlan || !more.moreParts) throw new Error("No part left a continuation.");
        const seen = new Set(outer.flatMap((out) => out.documents.map((doc) => doc.documentId)));
        await change(
          harbour,
          harbour.docs.map((doc) => doc.id).filter((id) => !seen.has(id)),
        );
        for (let part = 1; part <= more.moreParts; part++) {
          continued.push(await read({ plan: more.morePlan, part }));
        }
      },
    );
    return { outer, continued };
  };

  // protects=a continuation of a Folder read gives the stored Documents still in that Folder and in reach and names the others as gone, as the read it continues does, never returning one moved to another Folder the AI reads nor refusing the part for one moved out of reach or behind a wall, and a Document filed in the Folder since is said to be new, not read into it; fails_when=the continuation returns the moved Document, refuses its part, or leaves the new Document unsaid or reads it
  it("gives only what is still in the Folder and in reach, and says what is new", async () => {
    let moved: string[] = [];
    let names: string[] = [];
    let added = "";
    const { continued } = await continuedAfter(async (harbour, unread) => {
      const [toDocks, toElsewhere, walled] = unread;
      if (!toDocks || !toElsewhere || !walled) throw new Error("Too little was left to read.");
      moved = [toDocks, toElsewhere, walled];
      names = moved.map((id) => harbour.docs.find((doc) => doc.id === id)?.name ?? id);
      await harbour.core.assignDocumentGroup(toDocks, harbour.folders.docks);
      await harbour.core.assignDocumentGroup(toElsewhere, harbour.folders.elsewhere);
      await harbour.core.assignDocumentGroup(walled, harbour.folders.legal);
      const [doc] = await addAndProcess(harbour.core, [
        await writeSourceFile(harbour.sources, "Harbour log new.md", log(99).body),
      ]);
      if (!doc) throw new Error("The new log wasn't added.");
      await harbour.core.assignDocumentGroup(doc.id, harbour.folders.harbour);
      added = doc.id;
    });
    expect(continued.map((each) => each.refused)).toEqual(continued.map(() => null));
    const given = continued.flatMap(({ out }) => out.documents.map((doc) => doc.documentId));
    for (const id of [...moved, added]) expect(given).not.toContain(id);
    const gone = continued.map(({ out }) => out.gone ?? "").join("\n");
    for (const name of names) expect(gone).toContain(`“${name}”`);
    expect(continued.flatMap(({ out }) => out.sinceIds ?? [])).toContain(added);
  });

  // protects=a continuation read after its Folder was taken out of the AI's reach gives none of its Documents and refuses nothing, as each of them had left; fails_when=it returns a Document of the Folder or refuses the part
  it("gives nothing of a Folder taken out of reach, and refuses nothing", async () => {
    const { continued } = await continuedAfter(async (harbour) => {
      await harbour.core.updateAgent(harbour.pairingId, { folderIds: [harbour.folders.docks] });
    });
    expect(continued.map((each) => each.refused)).toEqual(continued.map(() => null));
    expect(continued.flatMap(({ out }) => out.documents)).toEqual([]);
    expect(continued.map(({ out }) => out.gone ?? "").join("\n")).toMatch(/Harbour log/);
  });
});

describe("a part read the program cut, read again (#4132)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  const alpha = {
    name: "Alpha log.md",
    body: Array.from(
      { length: 120 },
      (_, at) => `## Section ${at + 1}\n\nMARKER-ALPHA-${at + 1}: ${SENTENCE.repeat(5)}`,
    ).join("\n\n"),
  };
  const bravo = { name: "Bravo log.md", body: `# Bravo log\n\nMARKER-BRAVO: ${SENTENCE}` };

  // protects=a part the program cut records its plan and part number as the step's replay target, never a next cursor past the cut, whether it held several Documents, the first Passages of one in a Folder, or one Document's alone, and reading that part again gives it as before, while a part that arrived whole records no replay target and reads on from its Document's own next cursor; fails_when=a cut step keeps a cursor instead of the plan and part, or a whole part's step gets a replay target
  it("records the plan and part of a cut part, and reads on from a whole part's cursor", async () => {
    const parts: PartOut[] = [];
    let onward = "";
    const turns = await harbourRun([alpha, bravo], async (agent, request, harbour) => {
      const read = async (args: Record<string, unknown>) => {
        const { refused, out } = outOf(
          await agent.callTool({ name: "read_passages", arguments: { cited: true, ...args } }),
        );
        expect(refused).toBeNull();
        parts.push(out);
        return out;
      };
      const folderId = harbour.folders.harbour;
      const documentIds = [harbour.docs[0]?.id];
      request.onPartDelivery?.(true);
      const { plan } = await read({ folderId, part: 1 });
      request.onDeliverySettled?.();
      const alone = await read({ documentIds, part: 1 });
      request.onOutputTruncated?.();
      await read({ documentIds, plan: alone.plan, part: 1 });
      request.onOutputTruncated?.();
      await read({ folderId, plan, part: 1 });
      request.onOutputTruncated?.();
      const whole = await read({ folderId, plan, part: 1 });
      request.onDeliverySettled?.();
      const from = whole.documents[0]?.next;
      if (from === undefined) throw new Error("The whole part left no cursor.");
      const { passages } = outOf(
        await agent.callTool({ name: "read_passages", arguments: { from, cited: true } }),
      ).out as unknown as { passages: { text: string }[] };
      onward = passages.map((each) => each.text).join("\n");
    });
    const [both, alone, aloneCut, first, again] = parts;
    if (!alone || !both || !first || !again || !aloneCut) throw new Error("A part wasn't read.");
    expect(both.documents.map((doc) => doc.document)).toEqual(["Alpha log", "Bravo log"]);
    expect(first.documents.map((doc) => doc.document)).toEqual(["Alpha log"]);
    expect(first.documents[0]?.next).toBeDefined();
    expect(again.documents).toEqual(first.documents);
    expect(aloneCut.documents[0]?.next).toBeDefined();
    const steps = (turns.filter((turn) => turn.steps).at(-1)?.steps ?? []).filter(
      (step) => step.kind === "call" && step.tool === "read_passages",
    );
    expect(steps).toHaveLength(6);
    const [bothStep, aloneStep, aloneCutStep, firstStep, againStep] = steps;
    for (const [cut, plan] of [
      [aloneStep, alone.plan],
      [aloneCutStep, alone.plan],
      [firstStep, both.plan],
    ] as const) {
      expect(cut).toMatchObject({ replay: { plan, part: 1 } });
      expect(cut).not.toHaveProperty("next");
    }
    for (const whole of [bothStep, againStep]) expect(whole).not.toHaveProperty("replay");
    const markers = (text: string) =>
      [...text.matchAll(/MARKER-ALPHA-(\d+)/g)].map(([, at]) => Number(at));
    const last = Math.max(...markers(again.documents[0]?.text ?? ""));
    expect(markers(onward)[0]).toBe(last + 1);
  });

  // protects=a cut part read the call narrowed to one Document of the part, by its id or its exact name, records that Document's id and every other argument of the call that narrows a part read in its replay target, so reading it again gives that Document alone, even after it was renamed and another took its old name; fails_when=the replay target keeps only the plan and part, or the name, reading the cut call again gives the part's other Documents too or the one now holding the name, or an argument of read_passages is neither recorded nor refused in a part read
  it("keeps a narrowed part read narrowed when it is read again", async () => {
    const replays: Record<string, unknown>[] = [];
    const replayed: string[][] = [];
    let argumentsOf: string[] = [];
    let delta = "";
    const small = (name: string) => ({
      name: `${name}.md`,
      body: `# ${name}\n\nMARKER-${name}: ${SENTENCE}`,
    });
    await harbourRun(
      [small("Charlie log"), small("Delta log")],
      async (agent, request, harbour) => {
        const read = async (args: Record<string, unknown>) => {
          const { refused, out } = outOf(
            await agent.callTool({ name: "read_passages", arguments: args }),
          );
          expect(refused).toBeNull();
          return out;
        };
        const tools = await agent.listTools();
        const schema = tools.tools.find((tool) => tool.name === "read_passages")?.inputSchema;
        argumentsOf = Object.keys(schema?.properties ?? {});
        const [charlie, deltaDoc] = harbour.docs;
        if (!charlie || !deltaDoc) throw new Error("The logs weren't added.");
        delta = deltaDoc.id;
        request.onPartDelivery?.(true);
        const { plan, documents } = await read({
          folderId: harbour.folders.harbour,
          part: 1,
          cited: true,
        });
        expect(documents.map((doc) => doc.document)).toEqual(["Charlie log", "Delta log"]);
        request.onDeliverySettled?.();
        for (const narrowed of [
          { documentId: delta },
          { documentId: "Delta log" },
          { documentIds: ["Delta log"] },
        ]) {
          const before = harbour.turns.filter((turn) => turn.steps).at(-1)?.steps?.length ?? 0;
          await read({ plan, part: 1, ...narrowed, cited: true });
          request.onOutputTruncated?.();
          let replay: Record<string, unknown> | undefined;
          await expect
            .poll(() => {
              const steps = harbour.turns.filter((turn) => turn.steps).at(-1)?.steps ?? [];
              const last = steps
                .slice(before)
                .filter((step) => step.kind === "call")
                .at(-1);
              replay = last?.kind === "call" ? { ...last.replay } : undefined;
              return replay?.plan;
            })
            .toBeDefined();
          if (!replay) throw new Error("The cut read left no replay target.");
          replays.push(replay);
          await harbour.core.renameDocument(delta, "Delta log (old)");
          await harbour.core.renameDocument(charlie.id, "Delta log");
          replayed.push((await read({ ...replay })).documents.map((doc) => doc.documentId));
          await harbour.core.renameDocument(charlie.id, "Charlie log");
          await harbour.core.renameDocument(delta, "Delta log");
        }
      },
    );
    for (const replay of replays) expect(replay).toMatchObject({ part: 1, cited: true });
    expect(replayed).toEqual([[delta], [delta], [delta]]);
    const refusedInParts = ["passageId", "passageIds", "from"];
    const aroundOnePassage = ["before", "after"];
    const recorded = ["plan", "part", "folderId", "documentIds", "documentId", "cited"];
    expect(argumentsOf.sort()).toEqual(
      [...recorded, ...refusedInParts, ...aroundOnePassage].sort(),
    );
  });

  // protects=a cut part read given both a Folder and the one Document it held records only that Document in its replay target, so it reads the same after the Folder gains another Document; fails_when=the replay keeps the Folder and is refused once the Folder holds more than that Document
  it("reads a Folder part narrowed to its one Document again after the Folder grows", async () => {
    let replayed: ReturnType<typeof outOf> | undefined;
    let charlie = "";
    const small = (name: string) => ({
      name: `${name}.md`,
      body: `# ${name}\n\nMARKER-${name}: ${SENTENCE}`,
    });
    await harbourRun(
      [small("Charlie log"), small("Delta log")],
      async (agent, request, harbour) => {
        const [first, second] = harbour.docs;
        if (!first || !second) throw new Error("The logs weren't added.");
        charlie = first.id;
        await harbour.core.assignDocumentGroup(second.id, harbour.folders.docks);
        const before = harbour.turns.filter((turn) => turn.steps).at(-1)?.steps?.length ?? 0;
        request.onPartDelivery?.(true);
        const alone = outOf(
          await agent.callTool({
            name: "read_passages",
            arguments: { folderId: harbour.folders.harbour, documentId: charlie, part: 1 },
          }),
        );
        expect(alone.refused).toBeNull();
        request.onOutputTruncated?.();
        let replay: Record<string, unknown> | undefined;
        await expect
          .poll(() => {
            const steps = harbour.turns.filter((turn) => turn.steps).at(-1)?.steps ?? [];
            const last = steps
              .slice(before)
              .filter((step) => step.kind === "call")
              .at(-1);
            replay = last?.kind === "call" ? { ...last.replay } : undefined;
            return replay?.plan;
          })
          .toBeDefined();
        await harbour.core.assignDocumentGroup(second.id, harbour.folders.harbour);
        replayed = outOf(await agent.callTool({ name: "read_passages", arguments: { ...replay } }));
      },
    );
    expect(replayed?.refused).toBeNull();
    expect(replayed?.out.documents.map((doc) => doc.documentId)).toEqual([charlie]);
  });

  // protects=a Document named by its own id in a part read is given while it is in the conversation's reach, also after it moved to another shared Folder, and refused once it is out of reach or behind a wall; fails_when=a Document out of reach or walled is read through the plan that once counted it, or one moved to another shared Folder is refused
  it("reads a Document named by its id while it is in reach, and refuses it once it isn't", async () => {
    const outcomes: Record<string, { refused: boolean; given: string[] }> = {};
    const small = (name: string) => ({
      name: `${name}.md`,
      body: `# ${name}\n\nMARKER-${name}: ${SENTENCE}`,
    });
    await harbourRun(
      [small("Charlie log"), small("Delta log")],
      async (agent, _request, harbour) => {
        const read = async (args: Record<string, unknown>) =>
          outOf(
            await agent.callTool({ name: "read_passages", arguments: { cited: true, ...args } }),
          );
        const delta = harbour.docs[1]?.id ?? "";
        const { plan } = (await read({ folderId: harbour.folders.harbour, part: 1 })).out;
        for (const [where, folder] of [
          ["docks", harbour.folders.docks],
          ["elsewhere", harbour.folders.elsewhere],
          ["legal", harbour.folders.legal],
        ] as const) {
          await harbour.core.assignDocumentGroup(delta, folder);
          const { refused, out } = await read({ plan, part: 1, documentId: delta });
          outcomes[where] = {
            refused: refused !== null,
            given: refused === null ? out.documents.map((doc) => doc.document) : [],
          };
        }
      },
    );
    expect(outcomes).toEqual({
      docks: { refused: false, given: ["Delta log"] },
      elsewhere: { refused: true, given: [] },
      legal: { refused: true, given: [] },
    });
  });
});
