/**
 * Words the User typed into a paragraph can reach the core just after a program's write removed
 * it; the window that typed puts the paragraph back with them, and the program hears it once
 * (#4632).
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { CoreBridge } from "../../src/core";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { applyKeepingTyping } from "../../src/renderer/src/keptTyping";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, FROM_CORE, type MindClient } from "../helpers/mindClient";
import { editMind, note, readMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

const P = [
  "Tides rise and fall twice a day.",
  "Spring tides come at new and full moon.",
  "Neap tides come at the quarter moons.",
  "The range changes through the month.",
  "Storms can push water higher than the tables say.",
];
const TYPED = " Mostly so.";
const WITH_TYPED = [P[0], `${P[1]}${TYPED}`, ...P.slice(2)];
const KEPT = translate("en", "agents.propose.keptTyping");

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

function linesOf(client: MindClient): string[] {
  const lines: string[] = [];
  readMind(client).descendants((node) => {
    if (node.isTextblock && node.textContent !== "") lines.push(node.textContent);
    return !node.isTextblock;
  });
  return lines;
}

/** A window that holds its typing and the core's pushes back until the test lets each through. */
async function openWindow(core: CoreBridge, mindId: string) {
  const doc = new Y.Doc();
  const incoming: Uint8Array[] = [];
  const outgoing: Uint8Array[] = [];
  core.on("mind.update", (event) => {
    if (event.mindId === mindId) incoming.push(event.update);
  });
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== FROM_CORE) outgoing.push(update);
  });
  Y.applyUpdate(doc, (await core.openMind(mindId)).state, FROM_CORE);
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  return {
    blocks,
    typeAtEnd(index: number, words: string) {
      const content = (blocks.get(index) as Y.XmlElement).get(0) as Y.XmlText;
      content.insert(content.length, words);
    },
    async send() {
      for (const update of outgoing.splice(0)) await core.applyMindUpdate(mindId, update);
    },
    /** Takes in the core's pushes as the window does a program's own write. */
    async take() {
      for (const update of incoming.splice(0)) {
        const repair = applyKeepingTyping(doc, update, FROM_CORE);
        if (repair) await core.applyMindUpdate(mindId, repair);
      }
    },
  };
}

async function setUp(dataDir?: string) {
  const { core, dataDir: dir } = await startAgentsCore(replyingModel(), {}, { dataDir });
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", "# Tides\n\nSpring tides.\n"),
  ]);
  if (!doc) throw new Error("the Document wasn't added");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(doc.id, coast.id);
  await core.setAgentsEnabled(true);
  const agent = await connectLegacyAgent(
    (await core.connectAgent({ name: "Claude Code", folderIds: [coast.id], propose: true })).launch,
  );
  const mind = await core.createMind({ title: "", folderId: coast.id });
  const user = await connectToMind(core, mind.id);
  editMind(user, () => P.map((text) => note(text)));
  await user.settled();
  const call = async <T>(name: string, args: object): Promise<T> => {
    const { isError, content, structuredContent } = (await agent.callTool({
      name,
      arguments: { mindId: mind.id, ...args },
    })) as { isError?: boolean; content?: { text?: string }[]; structuredContent?: unknown };
    expect(isError ?? false, content?.[0]?.text).toBe(false);
    return structuredContent as T;
  };
  const read = () => call<{ version: string; kept?: string }>("read_mind", { named: true });
  const propose = (version: string, changes: object[]) =>
    call<{ status: string; version: string; kept?: string }>("propose_changes", {
      version,
      changes,
    });
  return { core, dir, agent, mind, user, read, propose };
}

describe("a paragraph a program's write removed while the User was typing in it (#4632)", () => {
  // protects=the paragraph comes back with the typed words, and the program hears it at its next answer, once; fails_when=the typed words are lost, or the program is told twice or never
  it("comes back with the typed words, and the program hears it once", async () => {
    const { core, agent, mind, read, propose } = await setUp();
    const window = await openWindow(core, mind.id);
    const { version } = await read();
    window.typeAtEnd(1, TYPED);
    expect(await propose(version, [{ paragraph: "¶2", remove: true }])).toMatchObject({
      status: "applied",
    });
    await window.send();
    await window.take();

    expect(linesOf(await connectToMind(core, mind.id))).toEqual(WITH_TYPED);
    expect((await read()).kept).toBe(KEPT);
    expect((await read()).kept).toBeUndefined();
    await agent.close();
    core.close();
  }, 60_000);

  // protects=the program is told on propose_changes too, when that is its next answer; fails_when=only read_mind tells it
  it("tells the program in its next write's answer", async () => {
    const { core, agent, mind, read, propose } = await setUp();
    const window = await openWindow(core, mind.id);
    const { version } = await read();
    window.typeAtEnd(1, TYPED);
    const removed = await propose(version, [{ paragraph: "¶2", remove: true }]);
    await window.send();
    await window.take();

    const next = await propose(removed.version, [
      { paragraph: "¶1", text: "Tides turn twice daily." },
    ]);
    expect(next).toMatchObject({ status: "applied", kept: KEPT });
    await agent.close();
    core.close();
  }, 60_000);

  // protects=the User's Undo of the removal brings the paragraph back as it was, which isn't typing; fails_when=the program is told the paragraph was kept for typing after the User undid its write
  it("tells the program nothing when the User undoes its removal", async () => {
    const { core, agent, mind, read, propose } = await setUp();
    const window = await openWindow(core, mind.id);
    await propose((await read()).version, [{ paragraph: "¶2", remove: true }]);
    const undo = new Y.UndoManager(window.blocks, { trackedOrigins: new Set([FROM_CORE]) });
    await window.take();
    undo.undo();
    await window.send();

    expect(linesOf(await connectToMind(core, mind.id))).toEqual(P);
    expect((await read()).kept).toBeUndefined();
    await agent.close();
    core.close();
  }, 60_000);

  // protects=the Checkpoint before the write still brings back the Note as it was, in every window, the paragraph once; fails_when=restoring leaves the paragraph twice or keeps the rewrite
  it("is undone with the rest of the write by the Checkpoint before it, in both windows", async () => {
    const { core, agent, mind, user, read, propose } = await setUp();
    const window = await openWindow(core, mind.id);
    const { version } = await read();
    window.typeAtEnd(1, TYPED);
    expect(
      await propose(version, [
        { paragraph: "¶1", text: "Tides turn twice daily." },
        { paragraph: "¶2", remove: true },
      ]),
    ).toMatchObject({ status: "applied" });
    await window.send();
    await window.take();
    await user.settled();
    expect(linesOf(user)).toEqual(["Tides turn twice daily.", ...WITH_TYPED.slice(1)]);

    const { checkpoints } = await core.listCheckpoints(mind.id);
    const before = checkpoints.findLast((each) => each.reason === "accept");
    if (!before) throw new Error("no Checkpoint before the write");
    await core.restoreCheckpoint(mind.id, before.id);
    await window.take();
    await user.settled();
    expect(linesOf(user)).toEqual(P);
    expect(linesOf(await connectToMind(core, mind.id))).toEqual(P);
    await agent.close();
    core.close();
  }, 60_000);

  // protects=the paragraph put back is stored, so the Note reopened after a restart holds the typed words; fails_when=they live only in the window that typed
  it("is still there when the Note is reopened after a restart", async () => {
    const first = await setUp();
    const window = await openWindow(first.core, first.mind.id);
    const { version } = await first.read();
    window.typeAtEnd(1, TYPED);
    await first.propose(version, [{ paragraph: "¶2", remove: true }]);
    await window.send();
    await window.take();
    await first.agent.close();
    first.core.close();

    const { core } = await startAgentsCore(replyingModel(), {}, { dataDir: first.dir });
    expect(linesOf(await connectToMind(core, first.mind.id))).toEqual(WITH_TYPED);
    core.close();
  }, 60_000);
});
