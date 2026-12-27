import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { queryDatabase } from "../helpers/core";
import { addAndProcess } from "../helpers/documents";
import { started, structured } from "../helpers/handedFiles";
import { plainDeck } from "../helpers/pptx";

beforeAll(buildAgentShim, 60_000);

test.each(["confirm", "reject"] as const)(
  "a waiting Deck suggestion survives restart and can be %sed",
  async (decision) => {
    const world = await started();
    const agent = await connectLegacyAgent(world.writer.launch);
    const path = join(world.files, "Harbour.pptx");
    const original = plainDeck([{ title: "Review", lines: ["The harbour has 17 boats."] }]);
    await writeFile(path, original);
    const [deck] = await addAndProcess(world.core, [path]);
    if (!deck) throw new Error("Deck was not added");
    await world.core.assignDocumentGroup(deck.id, world.coast.id);
    const read = structured<{ version: string }>(
      await agent.callTool({ name: "read_deck", arguments: { documentId: deck.id } }),
    );
    const proposal = structured<{ proposalId: string }>(
      await agent.callTool({
        name: "propose_deck_changes",
        arguments: {
          documentId: deck.id,
          version: read.version,
          summary: "Correct the count",
          changes: [
            { kind: "text", slide: 1, shape: "3", paragraphs: ["The harbour has 19 boats."] },
          ],
        },
      }),
    );
    const waiting = await world.core.deckProposals(deck.id);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.id).toBe(proposal.proposalId);
    await agent.close();
    const reopened = await world.restart();
    try {
      expect(await reopened.deckProposals(deck.id)).toEqual(waiting);
      if (decision === "confirm") await reopened.acceptDeckProposal(proposal.proposalId);
      else expect(await reopened.rejectDeckProposal(proposal.proposalId)).toBe(true);
      expect(await reopened.deckProposals(deck.id)).toEqual([]);
      expect(
        queryDatabase<{ proposal: string | null; deleted_at: string | null }>(
          world.dataDir,
          "SELECT proposal, deleted_at FROM deck_proposals WHERE id = ?",
          [proposal.proposalId],
        ),
      ).toEqual([{ proposal: null, deleted_at: expect.any(String) }]);
      if (decision === "reject") expect(await readFile(path)).toEqual(original);
      const again = await world.restart();
      try {
        expect(await again.deckProposals(deck.id)).toEqual([]);
      } finally {
        await again.close();
      }
    } finally {
      await reopened.close();
    }
  },
  60_000,
);

async function waitingDeck() {
  const world = await started();
  const agent = await connectLegacyAgent(world.writer.launch);
  const path = join(world.files, "Waiting.pptx");
  const bytes = plainDeck([{ title: "Review", lines: ["The harbour has 17 boats."] }]);
  await writeFile(path, bytes);
  const [deck] = await addAndProcess(world.core, [path]);
  if (!deck) throw new Error("Deck was not added");
  await world.core.assignDocumentGroup(deck.id, world.coast.id);
  const read = structured<{ version: string }>(
    await agent.callTool({ name: "read_deck", arguments: { documentId: deck.id } }),
  );
  const input = {
    documentId: deck.id,
    version: read.version,
    summary: "Correct the count",
    changes: [{ kind: "text", slide: 1, shape: "3", paragraphs: ["The harbour has 19 boats."] }],
  };
  return { ...world, agent, path, bytes, deck, input };
}

test("a changed Deck removes a stale suggestion after Confirm and restart", async () => {
  const world = await waitingDeck();
  const proposal = structured<{ proposalId: string }>(
    await world.agent.callTool({ name: "propose_deck_changes", arguments: world.input }),
  );
  await world.agent.close();
  const reopened = await world.restart();
  try {
    expect((await reopened.deckProposals(world.deck.id)).map((each) => each.id)).toEqual([
      proposal.proposalId,
    ]);
    const changed = plainDeck([
      { title: "Changed elsewhere", lines: ["The harbour has 17 boats."] },
    ]);
    await writeFile(world.path, changed);
    await expect(reopened.acceptDeckProposal(proposal.proposalId)).rejects.toMatchObject({
      wording: { key: "error.deck.proposalStale" },
    });
    expect(await reopened.deckProposals(world.deck.id)).toEqual([]);
    expect(await readFile(world.path)).toEqual(changed);
    const again = await world.restart();
    try {
      expect(await again.deckProposals(world.deck.id)).toEqual([]);
    } finally {
      await again.close();
    }
  } finally {
    await reopened.close();
  }
}, 60_000);

test("a refused removal after Confirm keeps its receipt and never applies the suggestion twice", async () => {
  const world = await waitingDeck();
  const proposal = structured<{ proposalId: string }>(
    await world.agent.callTool({ name: "propose_deck_changes", arguments: world.input }),
  );
  const waiting = await world.core.deckProposals(world.deck.id);
  const db = openDatabase(join(world.dataDir, DATABASE_FILE));
  db.exec(`CREATE TRIGGER refuse_removal BEFORE UPDATE OF deleted_at ON deck_proposals
    BEGIN SELECT RAISE(FAIL, 'disk full'); END`);
  db.close();
  await world.agent.close();
  try {
    const receipt = await world.core.acceptDeckProposal(proposal.proposalId);
    expect(receipt.undoId).toBeTruthy();
    expect(await readFile(world.path)).not.toEqual(world.bytes);
    expect(await world.core.deckProposals(world.deck.id)).toEqual(waiting);
    expect(world.log.lines.some((line) => line.includes("deck.proposal.removeFailed"))).toBe(true);
    await expect(world.core.acceptDeckProposal(proposal.proposalId)).rejects.toBeDefined();
    expect(await readFile(world.path)).toEqual(Buffer.from(receipt.bytes));
    await world.core.undoDeckProposal(receipt.undoId);
    expect(await readFile(world.path)).toEqual(world.bytes);
    await expect(world.core.acceptDeckProposal(proposal.proposalId)).rejects.toBeDefined();
    expect(await readFile(world.path)).toEqual(world.bytes);
    const reopened = await world.restart();
    try {
      await expect(reopened.acceptDeckProposal(proposal.proposalId)).rejects.toBeDefined();
      expect(await readFile(world.path)).toEqual(world.bytes);
      const recovered = openDatabase(join(world.dataDir, DATABASE_FILE));
      recovered.exec("DROP TRIGGER refuse_removal");
      recovered.close();
      await expect(reopened.acceptDeckProposal(proposal.proposalId)).rejects.toMatchObject({
        wording: { key: "error.deck.proposalStale" },
      });
      expect(await reopened.deckProposals(world.deck.id)).toEqual([]);
    } finally {
      await reopened.close();
    }
  } finally {
    await world.core.close();
  }
}, 60_000);

test("several suggestions survive in order and deciding one leaves the others", async () => {
  const world = await waitingDeck();
  const first = structured<{ proposalId: string }>(
    await world.agent.callTool({ name: "propose_deck_changes", arguments: world.input }),
  );
  const second = structured<{ proposalId: string }>(
    await world.agent.callTool({
      name: "propose_deck_changes",
      arguments: { ...world.input, summary: "Another correction" },
    }),
  );
  await world.agent.close();
  const reopened = await world.restart();
  try {
    expect((await reopened.deckProposals(world.deck.id)).map((each) => each.id)).toEqual([
      first.proposalId,
      second.proposalId,
    ]);
    expect(await reopened.rejectDeckProposal(first.proposalId)).toBe(true);
    expect((await reopened.deckProposals(world.deck.id)).map((each) => each.id)).toEqual([
      second.proposalId,
    ]);
    await reopened.acceptDeckProposal(second.proposalId);
    expect(await reopened.deckProposals(world.deck.id)).toEqual([]);
  } finally {
    await reopened.close();
  }
}, 60_000);

test("deleting and restoring the Document keeps its suggestion, deleting it for good removes it", async () => {
  const world = await waitingDeck();
  const proposal = structured<{ proposalId: string }>(
    await world.agent.callTool({ name: "propose_deck_changes", arguments: world.input }),
  );
  await world.agent.close();
  await world.core.deleteDocument(world.deck.id);
  expect(await world.core.deckProposals(world.deck.id)).toEqual([]);
  const reopened = await world.restart();
  try {
    await reopened.restore([{ kind: "document", id: world.deck.id }]);
    expect((await reopened.deckProposals(world.deck.id)).map((each) => each.id)).toEqual([
      proposal.proposalId,
    ]);
    await reopened.deleteDocument(world.deck.id);
    await reopened.deletePermanently([{ kind: "document", id: world.deck.id }]);
    expect(
      queryDatabase(world.dataDir, "SELECT id FROM deck_proposals WHERE document_id = ?", [
        world.deck.id,
      ]),
    ).toEqual([]);
    expect(await reopened.deckProposals(world.deck.id)).toEqual([]);
    expect(await readFile(world.path)).toEqual(world.bytes);
  } finally {
    await reopened.close();
  }
}, 60_000);

test("a refused database write does not announce a suggestion", async () => {
  const world = await waitingDeck();
  const db = openDatabase(join(world.dataDir, DATABASE_FILE));
  try {
    db.exec(`CREATE TRIGGER refuse_deck_proposal BEFORE INSERT ON deck_proposals
      BEGIN SELECT RAISE(FAIL, 'disk full'); END`);
  } finally {
    db.close();
  }
  const events: unknown[] = [];
  const off = world.core.on("deck.proposals", (event) => events.push(event));
  try {
    const result = await world.agent.callTool({
      name: "propose_deck_changes",
      arguments: world.input,
    });
    expect(result.isError).toBe(true);
    expect(await world.core.deckProposals(world.deck.id)).toEqual([]);
    expect(events).toEqual([]);
    expect(await readFile(world.path)).toEqual(world.bytes);
  } finally {
    off();
    await world.agent.close();
    await world.core.close();
  }
}, 60_000);

test.each([
  "outside the shared Folder",
  "inside a kept-inside Folder",
  "after access is withdrawn",
])(
  "a loaded suggestion does not give the agent access to a Deck %s",
  async (place) => {
    const world = await waitingDeck();
    const proposal = structured<{ proposalId: string }>(
      await world.agent.callTool({ name: "propose_deck_changes", arguments: world.input }),
    );
    await world.agent.close();
    const reopened = await world.restart();
    const agent = await connectLegacyAgent(world.writer.launch);
    try {
      if (place === "after access is withdrawn") {
        await reopened.updateAgent(world.writer.pairing.id, { folderIds: [] });
      } else {
        const folder = await reopened.createLibraryGroup({
          name: "Private",
          description: "",
          ...(place === "inside a kept-inside Folder" && {
            parentId: world.coast.id,
            keepInside: true,
          }),
        });
        await reopened.assignDocumentGroup(world.deck.id, folder.id);
      }
      expect(
        (await agent.callTool({ name: "read_deck", arguments: { documentId: world.deck.id } }))
          .isError,
      ).toBe(true);
      expect(
        (await agent.callTool({ name: "propose_deck_changes", arguments: world.input })).isError,
      ).toBe(true);
      expect((await reopened.deckProposals(world.deck.id)).map((each) => each.id)).toEqual([
        proposal.proposalId,
      ]);
      expect(await reopened.rejectDeckProposal(proposal.proposalId)).toBe(true);
    } finally {
      await agent.close();
      await reopened.close();
    }
  },
  60_000,
);
