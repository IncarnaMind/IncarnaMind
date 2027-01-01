import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { expect, test } from "vitest";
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
  "a Note change names whole removals and a plain read shows applied changes (%s)",
  async (language) => {
    let target = "";
    let current = "";
    let kind = "";
    let ended = 0;
    const results = new Map<string, { status?: string; placed?: string; removed?: string }>();
    const plainReads = new Map<string, string>();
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
      const f = nameFor("Final paragraph.");
      const tableName = `¶${Number(c.slice(1)) - 1}`;
      const changes =
        kind === "bullet"
          ? [{ paragraph: b, text: "Bullet rewritten." }]
          : kind === "remove"
            ? [{ paragraph: m, remove: true }]
            : kind === "remove-two"
              ? [
                  { paragraph: m, remove: true },
                  { paragraph: f, remove: true },
                ]
              : kind === "remove-table"
                ? [{ paragraph: tableName, remove: true }]
                : kind === "insert"
                  ? [{ paragraph: `${m}+`, text: "Inserted paragraph." }]
                  : kind === "cell"
                    ? [{ paragraph: c, text: "Cell after." }]
                    : kind === "mixed"
                      ? [
                          { paragraph: b, text: "Bullet rewritten." },
                          { paragraph: `${m}+`, text: "Inserted paragraph." },
                          { paragraph: f, remove: true },
                        ]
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
      const plain = await agent.callTool({ name: "read_mind", arguments: { mindId: target } });
      const plainText = resultText(plain);
      plainReads.set(current, plainText);
      save(`${language}-${current}-plain.txt`, plainText);
      save(`${language}-${current}-after.txt`, resultText(after));
      const text = (after.structuredContent as { markdown: string }).markdown;
      if (kind !== "mixed" && kind !== "remove-two")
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
        for (const which of [
          "bullet",
          "remove",
          "remove-two",
          "remove-table",
          "insert",
          "cell",
          "two",
          "mixed",
        ]) {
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
      expect(plainReads.get("applied-bullet")).toContain("Bullet rewritten.");
      expect(plainReads.get("applied-bullet")).not.toContain("Bullet to rewrite.");
      expect(plainReads.get("applied-insert")).toContain("Inserted paragraph.");
      expect(plainReads.get("applied-remove")).not.toContain("Middle paragraph.");
      expect(plainReads.get("waiting-insert")).not.toContain("Inserted paragraph.");
      expect(plainReads.get("waiting-insert")).toContain(language === "en" ? "waiting" : "待");
      expect(plainReads.get("applied-mixed")).toContain("Inserted paragraph.");
      expect(plainReads.get("applied-mixed")).not.toContain("Final paragraph.");
      expect(results.get("applied-mixed")?.removed).toContain("¶8");
      expect(results.get("waiting-mixed")?.removed).toBeUndefined();
      expect(results.get("applied-remove-two")?.removed).toContain("¶3");
      expect(results.get("applied-remove-two")?.removed).toContain("¶7");
      expect(results.get("waiting-remove-two")?.removed).toBeUndefined();
      expect(results.get("applied-remove-table")?.removed).toContain("¶4");
      expect(results.get("waiting-remove-table")?.removed).toBeUndefined();
      expect(results.get("applied-remove")?.removed).toContain("¶3");
      expect(results.get("waiting-remove")?.removed).toBeUndefined();
      for (const mode of ["applied", "waiting"]) {
        for (const which of ["bullet", "cell", "two"])
          expect(results.get(`${mode}-${which}`)?.removed).toBeUndefined();
        expect(results.get(`${mode}-insert`)?.removed).toBeUndefined();
      }
      expect(results.get("waiting-insert")?.placed).toBeUndefined();
    } finally {
      core.close();
    }
  },
  180_000,
);

test("a ranged read leaves unseen shifted names protected", async () => {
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
    expect(answer.placed).toBeUndefined();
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

test("an immediately removed paragraph is gone rather than reported as struck out", async () => {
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
    expect(answer.placed).toBeUndefined();
    expect(answer.removed).toBeUndefined();
  } finally {
    await agent.close();
    core.close();
  }
}, 60_000);

test("a change held in the conversation Note stays out of its plain read", async () => {
  let target = "";
  let result: { status?: string } | undefined;
  let plain = "";
  let ended = false;
  const run = runner(async (agent) => {
    const read = await agent.callTool({
      name: "read_mind",
      arguments: { mindId: target, named: true },
    });
    const version = (read.structuredContent as { version: string }).version;
    const change = await agent.callTool({
      name: "propose_changes",
      arguments: { mindId: target, version, changes: [{ paragraph: "¶1", text: "Replacement." }] },
    });
    result = change.structuredContent as { status?: string };
    plain = resultText(await agent.callTool({ name: "read_mind", arguments: { mindId: target } }));
    return { kind: "finished", reply: "Done." };
  });
  const adapters = await ownAiWithFiles(run.adapter);
  const { core } = await startAgentsCore(checkingModel({}, []), adapters, { modelSetUp: false });
  try {
    const folder = await core.createLibraryGroup({ name: "Reports", description: "" });
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Report", folderId: folder.id });
    target = mind.id;
    const client = await connectToMind(core, target);
    writeMind(client, [
      note("The long original text belongs to the User and must wait for their decision."),
    ]);
    await client.settled();
    core.on("agents.noteTurn", (turn) => {
      if (turn.state !== "working") ended = true;
    });
    expect(await core.askInNote({ mindId: target, words: "Rewrite this." })).toMatchObject({
      kind: "started",
    });
    await expect.poll(() => ended, { timeout: 30000 }).toBe(true);
    expect(result?.status).toBe("waiting");
    expect(plain).toContain("The long original text");
    expect(plain).not.toContain("Replacement.");
    expect(plain).toContain("waiting and is not in this text");
  } finally {
    core.close();
  }
}, 60_000);
