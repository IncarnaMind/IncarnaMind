/**
 * What a program can still read from a conversation's copies (#4392) when the Library changes
 * while its request runs: a Document deleted or changed, a Folder no longer shared, consent taken
 * back, Local mode turned on. Each case holds a run open, makes the change, and records whether
 * the old text is still on disk right after, 1 s after, when the request ends, and at the start of
 * the next request. The table is printed; the tests pin what is true today.
 */
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import {
  askOrRefused,
  connectProgram,
  filesUnder,
  startWorld,
  turnEnd,
  type World,
} from "../helpers/conversationFilesWorld";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const OLD = "qd0v1q";

async function holdsOld(world: World, conversationId: string): Promise<boolean> {
  const folder = join(world.conversationsDir, conversationId);
  const files = await filesUnder(folder, folder);
  return [...files.values()].some((text) => text.includes(OLD));
}

async function setUp() {
  await buildAgentShim();
  const world = await startWorld();
  const alpha = await world.core.createLibraryGroup({ name: "Alpha", description: "" });
  const src = await createSourceFolder();
  const path = await writeSourceFile(src, "Harbour.md", `# Harbour\n\nThe fact ${OLD} holds.\n`);
  const [doc] = await addAndProcess(world.core, [path]);
  if (!doc) throw new Error("Could not add the Document");
  await world.core.assignDocumentGroup(doc.id, alpha.id);
  const pairingId = await connectProgram(world, "claude-code", [alpha.id]);
  const mind = await world.core.createMind({ title: "Brief", folderId: alpha.id });
  return { world, doc, path, alpha, pairingId, mindId: mind.id };
}

type Change = (setup: Awaited<ReturnType<typeof setUp>>) => Promise<void>;

interface Row {
  change: string;
  right: boolean;
  after1s: boolean;
  atEnd: boolean;
  ended: string;
  nextStart: boolean | "refused";
}

async function measure(change: string, apply: Change): Promise<Row> {
  const setup = await setUp();
  const { world, pairingId, mindId } = setup;
  try {
    const gate = world.gateNext();
    const start = await world.core.askInNote({ mindId, pairingId, words: "Summarise it." });
    if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
    await gate.entered;
    expect(await holdsOld(world, start.conversationId)).toBe(true);
    await apply(setup);
    const right = await holdsOld(world, start.conversationId);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const after1s = await holdsOld(world, start.conversationId);
    gate.release();
    const end = await turnEnd(world, start);
    const atEnd = await holdsOld(world, start.conversationId);
    const seenBefore = world.seen.length;
    const next = await askOrRefused(world, {
      mindId,
      pairingId,
      words: "And now?",
      conversationId: start.conversationId,
    });
    let nextStart: boolean | "refused" = "refused";
    if (next.kind === "started" || next.kind === "sent") {
      await turnEnd(world, next);
      const seen = world.seen[seenBefore];
      nextStart = seen ? [...seen.files.values()].some((text) => text.includes(OLD)) : "refused";
    }
    return { change, right, after1s, atEnd, ended: end?.state ?? "none", nextStart };
  } finally {
    await world.close();
  }
}

describe("a change while a request runs (#4392)", () => {
  it("records how long the old text stays readable", async () => {
    const rows: Row[] = [];
    rows.push(
      await measure("Document deleted", async ({ world, doc }) => {
        await world.core.deleteDocument(doc.id);
      }),
    );
    rows.push(
      await measure("Document deleted permanently", async ({ world, doc }) => {
        await world.core.deleteDocument(doc.id);
        await world.core.deletePermanently([{ kind: "document", id: doc.id }]);
      }),
    );
    rows.push(
      await measure("Document changed", async ({ world, doc, path }) => {
        await writeSourceFile(
          join(path, ".."),
          "Harbour.md",
          "# Harbour\n\nThe fact qd0v2q holds.\n",
        );
        await world.core.reconcileDocuments();
        await expect
          .poll(async () =>
            (await world.core.readDocumentText(doc.id)).pages.map((p) => p.text).join(),
          )
          .toContain("qd0v2q");
      }),
    );
    rows.push(
      await measure("Folder no longer shared", async ({ world, pairingId }) => {
        await world.core.updateAgent(pairingId, { folderIds: [] });
      }),
    );
    rows.push(
      await measure("Consent taken back", async ({ world, pairingId }) => {
        world.declined.add(pairingId);
        await world.core.revokeConsent("hosted-agents", `agent:${pairingId}`);
      }),
    );
    rows.push(
      await measure("Local mode on", async ({ world }) => {
        await world.core.setLocalOnly(true);
      }),
    );
    console.info(
      [
        "| Change while the request runs | Old text on disk right after | 1 s after | When the request ended | Request ended as | At the next request's start |",
        "|---|---|---|---|---|---|",
        ...rows.map(
          (r) =>
            `| ${r.change} | ${r.right ? "yes" : "no"} | ${r.after1s ? "yes" : "no"} | ${r.atEnd ? "yes" : "no"} | ${r.ended} | ${r.nextStart === "refused" ? "not sent" : r.nextStart ? "yes" : "no"} |`,
        ),
      ].join("\n"),
    );
    for (const row of rows) expect(row.nextStart, row.change).not.toBe(true);
    const immediate = rows.filter(
      (r) => r.change === "Consent taken back" || r.change === "Local mode on",
    );
    for (const row of immediate) {
      expect(row.after1s, row.change).toBe(false);
      expect(row.ended, row.change).not.toBe("landed");
    }
    const takenAway = rows.filter((r) =>
      ["Document deleted", "Document deleted permanently", "Folder no longer shared"].includes(
        r.change,
      ),
    );
    for (const row of takenAway) expect(row.after1s, row.change).toBe(false);
    for (const row of takenAway.filter((r) => r.change.startsWith("Document"))) {
      expect(row.ended, row.change).toBe("landed");
    }
  }, 120_000);
});

describe("copies that cannot be taken away (#4392)", () => {
  it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)(
    "tells the User the folder they stay in",
    async () => {
      const { world, pairingId, mindId } = await setUp();
      const told: string[] = [];
      world.core.on("agents.filesClearLeftBehind", ({ path }) => told.push(path));
      const start = await world.core.askInNote({ mindId, pairingId, words: "Summarise it." });
      if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
      await turnEnd(world, start);
      const folder = join(world.conversationsDir, start.conversationId);
      const locked = [join(folder, "library"), join(folder, "library", "Alpha")];
      for (const dir of locked) await chmod(dir, 0o500);
      try {
        await world.core.updateAgent(pairingId, { folderIds: [] });
        await expect.poll(() => told, { timeout: 5_000 }).toEqual([folder]);
        expect(await holdsOld(world, start.conversationId)).toBe(true);
      } finally {
        for (const dir of locked.reverse()) await chmod(dir, 0o700);
        await world.close();
      }
    },
  );
});
