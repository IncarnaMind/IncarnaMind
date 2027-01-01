import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { expect, test } from "vitest";
import * as Y from "yjs";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { unzip } from "../helpers/docx";
import { editMind, readMind } from "../helpers/minds";
import { paragraph, run, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

test("a core agent's new change does not make Undo accept an earlier Word insertion", async () => {
  const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
  try {
    const folder = await core.createLibraryGroup({ name: "Reports", description: "" });
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const insertion = (id: number, text: string) =>
      `<w:p><w:pPr><w:rPr><w:ins w:id="${id}" w:author="Codex" w:date="2026-11-02T09:00:00Z"/></w:rPr></w:pPr><w:ins w:id="${id + 10}" w:author="Codex" w:date="2026-11-02T09:00:00Z">${run(text)}</w:ins></w:p>`;
    const body =
      insertion(1, "First insertion") +
      paragraph(run("Before ", { b: true }) + run("split")) +
      insertion(2, "Second insertion") +
      paragraph("Last");
    const { mindId, client } = await importWordBytes(
      core,
      await createTempDataFolder(),
      wordFile({ body }),
      { origin: "own", folderId: folder.id },
    );
    const undo = new Y.UndoManager(client.blocks, {
      trackedOrigins: new Set([null, "editor"]),
      captureTimeout: 0,
    });
    const targets = ((readMind(client).toJSON().content ?? []) as JSONContent[]).filter(
      (b) => b.attrs?.proposal,
    );
    expect(targets.length).toBeGreaterThanOrEqual(2);
    editMind(client, (blocks) => blocks.filter((b) => b.attrs?.id !== targets[0]?.attrs?.id));
    await client.settled();
    editMind(client, (blocks) => {
      const at = blocks.findIndex((b) => JSON.stringify(b).includes("Before"));
      const block = blocks[at];
      if (!block?.content || block.content.length < 2) throw Error("Missing split paragraph");
      const half = Math.ceil(block.content.length / 2);
      blocks.splice(at + 1, 0, {
        ...block,
        attrs: { ...block.attrs, id: randomUUID() },
        content: block.content.slice(half),
      });
      block.content = block.content.slice(0, half);
      return blocks;
    });
    await client.settled();
    undo.undo();
    await client.settled();
    const read = await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } });
    const named = read.structuredContent as { version: string; markdown: string };
    const index = named.markdown.indexOf("Before");
    const after = [...named.markdown.slice(0, index).matchAll(/¶\d+/g)].at(-1)?.[0];
    expect(after).toBeTruthy();
    const proposed = await agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId,
        version: named.version,
        changes: [{ paragraph: `${after}+`, text: "Another suggestion." }],
      },
    });
    expect(proposed.isError, resultText(proposed)).not.toBe(true);
    expect((proposed.structuredContent as { status?: string }).status).toBe("applied");
    await client.settled();
    while (undo.undoStack.length) undo.undo();
    await client.settled();
    const kept = ((readMind(client).toJSON().content ?? []) as JSONContent[]).find(
      (b) => b.attrs?.id === targets[1]?.attrs?.id,
    );
    expect(kept?.attrs?.proposal).toEqual(targets[1]?.attrs?.proposal);
    const sent = await core.exportMind(mindId, { format: "docx" });
    const xml = unzip(sent.data).get("word/document.xml")?.toString("utf8") ?? "";
    expect(xml).toMatch(/<w:ins\b[^>]*>(?:(?!<\/w:ins>)[\s\S])*Second insertion[\s\S]*?<\/w:ins>/);
    expect(xml).toContain("Another suggestion.");
    await agent.close();
  } finally {
    core.close();
  }
}, 60_000);
