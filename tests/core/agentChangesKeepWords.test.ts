import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { OpenNoteEditor } from "../../src/core/adapters";
import { type AgentNoteChange, GENERATED_MARK } from "../../src/core/api";
import { pendingProposals } from "../../src/shared/proposals";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

const linesOf = (client: MindClient) => {
  const lines: string[] = [];
  readMind(client).forEach((block) => {
    if (block.textContent !== "") lines.push(block.textContent);
  });
  return lines;
};

function typeAtEndOf(client: MindClient, needle: string, typed: string): void {
  for (const block of client.blocks.toArray()) {
    const content = block instanceof Y.XmlElement ? block.get(0) : null;
    if (!(content instanceof Y.XmlText)) continue;
    const plain = (content.toDelta() as { insert: unknown }[])
      .map((run) => (typeof run.insert === "string" ? run.insert : ""))
      .join("");
    if (!plain.includes(needle)) continue;
    content.insert(content.length, typed, { [GENERATED_MARK]: null });
    return;
  }
  throw new Error(`No paragraph holds "${needle}".`);
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

async function ownNote(markdown: string) {
  const { core } = await startAgentsCore(replyingModel());
  const folder = await core.createLibraryGroup({ name: "Work", description: "" });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const { mindId } = structured<{ mindId: string }>(
    await agent.callTool({ name: "create_mind", arguments: { title: "Draft", markdown } }),
  );
  const changes: AgentNoteChange[] = [];
  core.on("agents.noteChanged", (change) => changes.push(change));
  const read = async () =>
    structured<{ version: string; markdown: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
    );
  const change = async (paragraph: string, text: string) => {
    const { version } = await read();
    structured(
      await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version, changes: [{ paragraph, text }] },
      }),
    );
    const step = changes.findLast((each) => each.step)?.step;
    if (!step) throw new Error("No Undo step was made.");
    return step;
  };
  return { core, mindId, read, change };
}

function descendants(parent: Y.XmlFragment | Y.XmlElement): Y.XmlElement[] {
  return parent
    .toArray()
    .flatMap((child) => (child instanceof Y.XmlElement ? [child, ...descendants(child)] : []));
}

function typeInside(element: Y.XmlElement, text: string) {
  const paragraph = [element, ...descendants(element)].find((node) =>
    node.toArray().some((child) => child instanceof Y.XmlText),
  );
  const inline = paragraph?.toArray().find((child) => child instanceof Y.XmlText);
  if (!(inline instanceof Y.XmlText)) throw new Error("No text to type into.");
  inline.insert(inline.length, text, { [GENERATED_MARK]: null });
}

function wordsIn(parent: Y.XmlElement): string {
  return parent
    .toArray()
    .map((child) =>
      child instanceof Y.XmlElement
        ? wordsIn(child)
        : child instanceof Y.XmlText
          ? (child.toDelta() as { insert: unknown }[])
              .map((run) => (typeof run.insert === "string" ? run.insert : ""))
              .join("")
          : "",
    )
    .join("");
}

function tableRows(client: MindClient): Y.XmlElement[][] {
  const table = descendants(client.blocks).find((node) => node.nodeName === "table");
  if (!table) throw new Error("No table.");
  return table.toArray().map((row) => {
    if (!(row instanceof Y.XmlElement)) throw new Error("No row.");
    return row.toArray().map((cell) => {
      if (!(cell instanceof Y.XmlElement)) throw new Error("No cell.");
      return cell;
    });
  });
}

describe("a Note changed by an outside agent", () => {
  it("keeps an added heading and ordered list's attributes with the User's words", async () => {
    const { core, mindId, change } = await ownNote("Opening paragraph.");
    const step = await change("¶1+", "### Added heading\n\n4. Added item");
    const client = await connectToMind(core, mindId);
    const heading = descendants(client.blocks).find(
      (node) => node.nodeName === "heading" && node.toString().includes("Added heading"),
    );
    const list = descendants(client.blocks).find((node) => node.nodeName === "orderedList");
    if (!heading || !list) throw new Error("The added heading or list is missing.");
    const headingId = heading.getAttribute("id");
    const listParagraph = descendants(list).find((node) => node.nodeName === "paragraph");
    const listId = listParagraph?.getAttribute("id");
    expect(headingId).toBeTruthy();
    expect(listId).toBeTruthy();
    expect(heading.getAttribute("level")).toBe(3);
    expect(list.getAttribute("start")).toBe(4);
    typeInside(heading, " USER_HEADING");
    typeInside(list, " USER_LIST");
    await client.settled();
    for (const action of ["undo", "redo", "undo"] as const) {
      expect(
        await (action === "undo" ? core.undoAgentChange(step) : core.redoAgentChange(step)),
      ).toBe("done");
      await client.settled();
      const keptHeading = descendants(client.blocks).find(
        (node) => node.nodeName === "heading" && node.toString().includes("USER_HEADING"),
      );
      const keptList = descendants(client.blocks).find(
        (node) => node.nodeName === "orderedList" && node.toString().includes("USER_LIST"),
      );
      expect(keptHeading?.getAttribute("id")).toBe(headingId);
      expect(keptHeading?.getAttribute("level")).toBe(3);
      expect(keptList?.getAttribute("start")).toBe(4);
      expect(
        keptList &&
          descendants(keptList)
            .find((node) => node.nodeName === "paragraph")
            ?.getAttribute("id"),
      ).toBe(listId);
      if (!keptHeading || !keptList) throw new Error("The User's words are missing.");
      expect(wordsIn(keptHeading)).toBe(
        action === "redo" ? "Added heading USER_HEADING" : " USER_HEADING",
      );
      expect(wordsIn(keptList)).toBe(action === "redo" ? "Added item USER_LIST" : " USER_LIST");
    }
  });

  it.each([1, 2])(
    "keeps all %i added columns aligned when the User types in one",
    async (count) => {
      const { core, mindId, read, change } = await ownNote(
        "| A | D |\n| --- | --- |\n| a | d |\n| a2 | d2 |",
      );
      const named = await read();
      const table = named.markdown.match(/^¶\d+(?=✓? \(table, )/m)?.[0];
      if (!table) throw new Error(`No named table: ${named.markdown}`);
      const columns =
        count === 1
          ? "| A | B | D |\n| --- | --- | --- |\n| a | b | d |\n| a2 | b2 | d2 |"
          : "| A | B | C | D |\n| --- | --- | --- | --- |\n| a | b | c | d |\n| a2 | b2 | c2 | d2 |";
      const step = await change(table, columns);
      const client = await connectToMind(core, mindId);
      const before = tableRows(client);
      expect(before.map((row) => row.length)).toEqual([count + 2, count + 2, count + 2]);
      const cell = before[1]?.[count];
      if (!cell) throw new Error("No added cell.");
      typeInside(cell, " USER_WORD");
      await client.settled();
      expect(await core.undoAgentChange(step)).toBe("done");
      await client.settled();
      const undone = tableRows(client);
      expect(undone.map((row) => row.length)).toEqual([count + 2, count + 2, count + 2]);
      for (const [rowIndex, row] of undone.entries()) {
        for (let col = 1; col <= count; col++) {
          const kept = row[col];
          if (!kept) throw new Error("No added cell.");
          expect(wordsIn(kept)).toBe(rowIndex === 1 && col === count ? " USER_WORD" : "");
          expect(kept.length).toBeGreaterThan(0);
        }
      }
      expect(undone[0]?.[count + 1]?.toString()).toContain("D");
      expect(await core.redoAgentChange(step)).toBe("done");
      await client.settled();
      const redone = tableRows(client);
      expect(redone.map((row) => row.length)).toEqual([count + 2, count + 2, count + 2]);
      expect(redone[1]?.[count]?.toString()).toContain("USER_WORD");
      expect(redone[0]?.[count]?.toString()).toContain(count === 1 ? "B" : "C");
      expect(await core.undoAgentChange(step)).toBe("done");
      await client.settled();
      expect(tableRows(client).map((row) => row.length)).toEqual([count + 2, count + 2, count + 2]);
      expect(tableRows(client)[1]?.[count]?.toString()).toContain("USER_WORD");
    },
  );

  it.each([1, 2])("removes %i untouched added columns from every row", async (count) => {
    const { core, mindId, read, change } = await ownNote(
      "| A | D |\n| --- | --- |\n| a | d |\n| a2 | d2 |",
    );
    const named = await read();
    const table = named.markdown.match(/^¶\d+(?=✓? \(table, )/m)?.[0];
    if (!table) throw new Error("No named table.");
    const columns =
      count === 1
        ? "| A | B | D |\n| --- | --- | --- |\n| a | b | d |\n| a2 | b2 | d2 |"
        : "| A | B | C | D |\n| --- | --- | --- | --- |\n| a | b | c | d |\n| a2 | b2 | c2 | d2 |";
    const step = await change(table, columns);
    const client = await connectToMind(core, mindId);
    expect(await core.undoAgentChange(step)).toBe("done");
    await client.settled();
    expect(tableRows(client).map((row) => row.length)).toEqual([2, 2, 2]);
    expect(await core.redoAgentChange(step)).toBe("done");
    await client.settled();
    expect(tableRows(client).map((row) => row.length)).toEqual([count + 2, count + 2, count + 2]);
  });
  // protects=an agent change made while the Note is closed can be undone without losing later typing; fails_when=Undo deletes the paragraph holding the User’s words.
  it("Undo and Redo keep words typed into an agent-added paragraph", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Source.md", "# Source\n\nFacts about tides.\n"),
    ]);
    const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
    if (!doc) throw new Error("No Document was made.");
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);

    const told: AgentNoteChange[] = [];
    core.on("agents.noteChanged", (change) => told.push(change));
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Tide report", markdown: "Opening paragraph." },
      }),
    );
    const { version } = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
    );
    structured(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version,
          changes: [{ paragraph: "¶1+", text: "AI added draft sentence." }],
        },
      }),
    );
    const step = told.findLast((each) => each.step !== null)?.step;
    if (!step) throw new Error("No Undo step was made.");

    const client = await connectToMind(core, mindId);
    typeAtEndOf(client, "AI added draft sentence.", " USER_IMPORTANT_ADDITION");
    await client.settled();
    expect(linesOf(client)).toContain("AI added draft sentence. USER_IMPORTANT_ADDITION");

    expect(await core.undoAgentChange(step)).toBe("done");
    await expect.poll(() => linesOf(client).join("\n")).not.toContain("AI added draft sentence.");

    expect(linesOf(client).join("\n")).toContain("USER_IMPORTANT_ADDITION");

    expect(await core.redoAgentChange(step)).toBe("done");
    await expect.poll(() => linesOf(client).join("\n")).toContain("AI added draft sentence.");
    expect(linesOf(client).join("\n")).toContain("USER_IMPORTANT_ADDITION");
  });

  // protects=deleting a Note while an editor accepts an agent change preserves its stored words and removes the staging Proposal; fails_when=a late write creates an empty Note or staging returns on Restore.
  it("deleting a Note while its editor accepts a change keeps its original words on Restore", async () => {
    let acceptStarted: () => void = () => {};
    const started = new Promise<void>((r) => {
      acceptStarted = r;
    });
    let finishAccept: (outcome: "not-open") => void = () => {};
    const openNoteEditor: OpenNoteEditor = {
      prepareWrite: async () => ({ open: true, busy: false, token: "tok-1" }),
      acceptInEditor: async () => {
        acceptStarted();
        return new Promise((resolve) => {
          finishAccept = resolve;
        });
      },
    };
    const { core } = await startAgentsCore(replyingModel(), {
      agents: { openNoteEditor },
    });
    const folder = await core.createLibraryGroup({ name: "Work", description: "" });
    const mind = await core.createMind({ title: "Draft", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("User's original text.")]);
    await client.settled();

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const { version } = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
    );

    const callPromise = agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId: mind.id,
        version,
        changes: [{ paragraph: "¶1+", text: "Staged AI paragraph." }],
      },
    });
    await started;

    await core.deleteMind(mind.id);
    finishAccept("not-open");
    await callPromise;

    await core.restore([{ kind: "mind", id: mind.id }]);
    const reopened = await connectToMind(core, mind.id);
    expect(linesOf(reopened)).toContain("User's original text.");
    expect(linesOf(reopened)).not.toContain("Staged AI paragraph.");

    const leftPending = pendingProposals(reopened.blocks);
    expect(leftPending).toEqual([]);
    await core.closeMind(mind.id);
    const reopenedAgain = await connectToMind(core, mind.id);
    expect(linesOf(reopenedAgain)).toContain("User's original text.");
    expect(linesOf(reopenedAgain)).not.toContain("Staged AI paragraph.");
    expect(pendingProposals(reopenedAgain.blocks)).toEqual([]);
  });
});
