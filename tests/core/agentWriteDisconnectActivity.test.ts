import { describe, expect, test } from "vitest";
import { ALL_SHARED_ID } from "../../src/core";
import { inCheckTurn, noteInteractiveEdit } from "../../src/core/agents/passagesWithPauses";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

function spinMs(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // Hold the turn past TYPING_TURN_YIELD_MS so the next inCheckTurn pauses.
  }
}

describe("agent write activity across cooperative turn pauses", () => {
  // protects=a write Tool that already landed its change in the Note is recorded as done with its change in the activity list even if the connection ends during the cooperative pause before recording; fails_when=inCheckTurnGuarded re-checks pairing reach on write Tools and turns an applied change into a failure or drops it from the activity list
  test("records an applied change as done in the activity list when agents are turned off during the pause", async () => {
    await buildAgentShim();
    const { core } = await startAgentsCore(replyingModel());
    const note = await core.createMind({ title: "Draft Note" });
    const client = await connectToMind(core, note.id);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [{ type: "text", text: "Opening line." }],
      },
    ]);
    await client.settled();

    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Writer AI",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: note.id, named: true },
      });
      const version = (read.structuredContent as { version: string }).version;

      let endedDuringPause = false;
      let disableDone: Promise<unknown> | null = null;
      const onUpdate = () => {
        if (endedDuringPause) return;
        endedDuringPause = true;
        noteInteractiveEdit();
        void inCheckTurn(() => spinMs(6));
        disableDone = new Promise<void>((resolve) => {
          setTimeout(() => {
            void core.setAgentsEnabled(false).then(() => resolve());
          }, 5);
        });
      };
      client.doc.on("update", onUpdate);

      await agent
        .callTool({
          name: "propose_changes",
          arguments: {
            mindId: note.id,
            version,
            changes: [{ paragraph: "¶1", text: "Updated opening line." }],
          },
        })
        .catch(() => undefined);
      client.doc.off("update", onUpdate);
      await disableDone;

      expect(endedDuringPause).toBe(true);
      const written = client.doc.getXmlFragment("blocks").toString();
      expect(written).toContain("Updated");

      await expect
        .poll(async () => {
          const activity = await core.listAgentActivity(pairing.id);
          return activity.find((each) => each.tool === "propose_changes");
        })
        .toMatchObject({
          tool: "propose_changes",
          outcome: "done",
          problem: null,
          summary: "Draft Note",
        });
    } finally {
      await agent.close().catch(() => {});
      await core.close();
    }
  });

  // protects=a write Tool whose change already landed in the Note stays recorded as done in the activity list when the pairing's access is revoked during the cooperative pause before recording; fails_when=revoking reach during the post-write pause triggers stillReaching and turns the applied change into a failure in the activity list
  test("records an applied change as done in the activity list when reach is revoked during the pause", async () => {
    await buildAgentShim();
    const { core } = await startAgentsCore(replyingModel());
    const note = await core.createMind({ title: "Board Memo" });
    const client = await connectToMind(core, note.id);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [{ type: "text", text: "Initial text." }],
      },
    ]);
    await client.settled();

    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Writer AI",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const read = await agent.callTool({
        name: "read_mind",
        arguments: { mindId: note.id, named: true },
      });
      const version = (read.structuredContent as { version: string }).version;

      let revokedDuringPause = false;
      let revokeDone: Promise<unknown> | null = null;
      const onUpdate = () => {
        if (revokedDuringPause) return;
        revokedDuringPause = true;
        noteInteractiveEdit();
        void inCheckTurn(() => spinMs(6));
        revokeDone = new Promise<void>((resolve) => {
          setTimeout(() => {
            void core
              .updateAgent(pairing.id, { folderIds: [], propose: false })
              .then(() => resolve());
          }, 5);
        });
      };
      client.doc.on("update", onUpdate);

      const proposed = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: note.id,
          version,
          changes: [{ paragraph: "¶1", text: "Revised text." }],
        },
      });
      client.doc.off("update", onUpdate);
      await revokeDone;

      expect(revokedDuringPause).toBe(true);
      expect(proposed.isError).not.toBe(true);
      expect(client.doc.getXmlFragment("blocks").toString()).toContain("Revised");

      await expect
        .poll(async () => {
          const activity = await core.listAgentActivity(pairing.id);
          return activity.find((each) => each.tool === "propose_changes");
        })
        .toMatchObject({
          tool: "propose_changes",
          outcome: "done",
          problem: null,
          summary: "Board Memo",
        });
    } finally {
      await agent.close().catch(() => {});
      await core.close();
    }
  });
});
