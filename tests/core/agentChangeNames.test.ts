import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { expect, test } from "vitest";
import { translate } from "../../src/shared/i18n";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
import { connectToMind } from "../helpers/mindClient";
import { note, shownWithChanges, writeMind } from "../helpers/minds";
import { runner } from "../helpers/ownRunShared";

const out = process.env.NOTE_CHANGE_CAPTURE;
const save = (name: string, text: string) => {
  if (out) writeFileSync(join(out, name), text);
};
const bullet: JSONContent = {
  type: "bulletList",
  attrs: { id: randomUUID() },
  content: [{ type: "listItem", content: [note("Bullet to rewrite.")] }],
};
const table: JSONContent = {
  type: "table",
  attrs: { id: randomUUID() },
  content: [
    {
      type: "tableRow",
      content: [
        { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [note("Cell before.")] },
        { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [note("Other cell.")] },
      ],
    },
  ],
};

test.each(["en", "zh-CN"] as const)(
  "a Note change tells its moved names and still-visible removals (%s)",
  async (language) => {
    let target = "";
    let current = "";
    let kind = "";
    let ended = 0;
    const results = new Map<string, { status?: string; placed?: string; removed?: string }>();
    const run = runner(async (agent) => {
      const before = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: target, named: true },
      });
      const named = before.structuredContent as { version: string; markdown: string };
      const nameFor = (words: string) => {
        const index = named.markdown.indexOf(words);
        if (index < 0) throw Error(`Missing ${words} in ${named.markdown}`);
        return [...named.markdown.slice(0, index).matchAll(/¶\d+/g)].at(-1)?.[0] ?? "";
      };
      const b = nameFor("Bullet to rewrite.");
      const m = nameFor("Middle paragraph.");
      const c = nameFor("Cell before.");
      const changes =
        kind === "bullet"
          ? [{ paragraph: b, text: "Bullet rewritten." }]
          : kind === "remove"
            ? [{ paragraph: m, remove: true }]
            : kind === "insert"
              ? [{ paragraph: `${m}+`, text: "Inserted paragraph." }]
              : kind === "cell"
                ? [{ paragraph: c, text: "Cell after." }]
                : [
                    { paragraph: b, text: "Bullet rewritten." },
                    { paragraph: `${m}+`, text: "Inserted paragraph." },
                  ];
      const result = await agent.callTool({
        name: "propose_changes",
        arguments: { mindId: target, version: named.version, changes },
      });
      save(`${language}-${current}-before.txt`, resultText(before));
      save(`${language}-${current}-result.txt`, resultText(result));
      expect(result.isError, resultText(result)).not.toBe(true);
      const answer = result.structuredContent as {
        status?: string;
        placed?: string;
        removed?: string;
      };
      results.set(current, answer);
      expect(answer.status).toBe(current.startsWith("waiting") ? "waiting" : "applied");
      const after = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: target, named: true },
      });
      save(`${language}-${current}-after.txt`, resultText(after));
      const text = (after.structuredContent as { markdown: string }).markdown;
      expect(text).toContain(
        `${current === "applied-insert" || current === "applied-two" ? "¶8" : "¶7"} Final paragraph.`,
      );
      return { kind: "finished", reply: "Done." };
    });
    const adapters = await ownAiWithFiles(run.adapter);
    const { core } = await startAgentsCore(checkingModel({}, []), adapters, { modelSetUp: false });
    await core.updateSettings({ user: { language } });
    const folder = await core.createLibraryGroup({ name: "Reports", description: "" });
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    core.on("agents.noteTurn", (turn) => {
      if (turn.state !== "working") ended++;
    });
    try {
      for (const mode of ["applied", "waiting"])
        for (const which of ["bullet", "remove", "insert", "cell", "two"]) {
          current = `${mode}-${which}`;
          kind = which;
          const mind = await core.createMind({ title: "Report", folderId: folder.id });
          const destination =
            mode === "waiting"
              ? await core.createMind({ title: "Other report", folderId: folder.id })
              : mind;
          target = destination.id;
          const client = await connectToMind(core, target);
          writeMind(client, [
            note("Opening paragraph."),
            bullet,
            note("Middle paragraph."),
            table,
            note("Final paragraph."),
          ]);
          await client.settled();
          const before = ended;
          expect(
            await core.askInNote({ mindId: mind.id, words: "Change the report as requested." }),
          ).toMatchObject({ kind: "started" });
          await expect.poll(() => ended, { timeout: 30000 }).toBeGreaterThan(before);
          await client.settled();
          save(
            `${language}-${current}-shown.txt`,
            JSON.stringify(shownWithChanges(client), null, 2),
          );
        }
      const mapping = translate(language, "agents.propose.renamed.range", {
        from: "¶4",
        end: "¶7",
        to: "¶5",
        newEnd: "¶8",
      });
      for (const key of ["applied-insert", "applied-two"])
        expect(results.get(key)?.placed).toContain(mapping);
      for (const mode of ["applied", "waiting"]) {
        for (const which of ["bullet", "remove", "cell", "two"])
          expect(results.get(`${mode}-${which}`)?.removed).toContain(
            translate(language, "agents.propose.removedShown"),
          );
        expect(results.get(`${mode}-insert`)?.removed).toBeUndefined();
      }
      expect(results.get("waiting-insert")?.placed).toBeUndefined();
    } finally {
      core.close();
    }
  },
  180_000,
);

test("a ranged read names only its own moved paragraphs and leaves unseen ones protected", async () => {
  const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
  const folder = await core.createLibraryGroup({ name: "Reports", description: "" });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  try {
    const mind = await core.createMind({ title: "Report", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      note("First paragraph."),
      note("Second paragraph."),
      note("Third paragraph."),
    ]);
    await client.settled();
    const read = await agent.callTool({
      name: "read_mind",
      arguments: { mindId: mind.id, named: true, from: "¶1", to: "¶2" },
    });
    const version = (read.structuredContent as { version: string }).version;
    const inserted = await agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId: mind.id,
        version,
        changes: [{ paragraph: "¶1+", text: "New paragraph." }],
      },
    });
    const answer = inserted.structuredContent as { version: string; placed?: string };
    expect(answer.placed).toContain("¶2 is now ¶3");
    expect(answer.placed).not.toContain("¶4");
    const next = await agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId: mind.id,
        version: answer.version,
        changes: [{ paragraph: "¶4", text: "A guess." }],
      },
    });
    expect(next.isError).toBe(true);
    expect(resultText(next)).toContain("read");
  } finally {
    await agent.close();
    core.close();
  }
}, 60_000);

test("an immediately removed paragraph is gone and the moved names are reported", async () => {
  const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
  const folder = await core.createLibraryGroup({ name: "Reports", description: "" });
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  try {
    const mind = await core.createMind({ title: "Report", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      note("First paragraph is long enough to keep this change below half of the text."),
      note("Gone."),
      note("Third paragraph."),
      note("Fourth paragraph."),
    ]);
    await client.settled();
    const read = await agent.callTool({
      name: "read_mind",
      arguments: { mindId: mind.id, named: true },
    });
    const version = (read.structuredContent as { version: string }).version;
    const result = await agent.callTool({
      name: "propose_changes",
      arguments: { mindId: mind.id, version, changes: [{ paragraph: "¶2", remove: true }] },
    });
    expect(result.isError, resultText(result)).not.toBe(true);
    const answer = result.structuredContent as {
      status: string;
      placed?: string;
      removed?: string;
    };
    expect(answer.status).toBe("applied");
    expect(answer.placed).toContain("¶3 to ¶4 are now ¶2 to ¶3");
    expect(answer.removed).toBeUndefined();
  } finally {
    await agent.close();
    core.close();
  }
}, 60_000);
