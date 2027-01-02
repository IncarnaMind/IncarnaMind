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

  // protects=read_request refused during a cooperative pause leaves the request unread so retrying after agents are turned back on delivers the original request; fails_when=markRead commits before inCheckTurnGuarded and a pause-time refusal loses the request
  test("keeps a read_request retryable when agents are turned off during the cooperative pause", async () => {
    await buildAgentShim();
    const { core } = await startAgentsCore(replyingModel());
    const note = await core.createMind({ title: "Harbour Plan" });
    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Reader AI",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    await core.askAgent({
      pairingId: pairing.id,
      mindId: note.id,
      ask: { kind: "check" },
    });
    const agent = await connectLegacyAgent(launch);
    try {
      // Hold the main thread for 50 ms while the MCP shim writes read_request to the socket;
      // as soon as the spin ends, read_request runs with sliceBusyMs >= 4 ms so inCheckTurnGuarded
      // pauses for TYPING_PAUSE_MS (40 ms), and disable runs 10 ms into that pause before commit().
      let disableDone: Promise<unknown> | null = null;
      const callPromise = agent.callTool({
        name: "read_request",
        arguments: {},
      });
      noteInteractiveEdit();
      void inCheckTurn(() => {
        spinMs(50);
        noteInteractiveEdit();
        setTimeout(() => {
          disableDone = core.setAgentsEnabled(false);
        }, 10);
      });

      let refusedOrClosed = false;
      try {
        const refused = await callPromise;
        refusedOrClosed = refused.isError === true;
      } catch {
        refusedOrClosed = true;
      }
      await expect.poll(() => disableDone !== null).toBe(true);
      await disableDone;
      // Let the paused read_request wake up and hit onYield() while agents are still disabled.
      await inCheckTurn(() => undefined);
      expect(refusedOrClosed).toBe(true);
      expect(
        (await core.listAgentActivity(pairing.id)).find((each) => each.tool === "read_request"),
      ).toMatchObject({ tool: "read_request", outcome: "refused", problem: "off" });

      await core.setAgentsEnabled(true);
      const agent2 = await connectLegacyAgent(launch);
      try {
        const retried = await agent2.callTool({
          name: "read_request",
          arguments: {},
        });
        expect(retried.isError).not.toBe(true);
        const content = retried.structuredContent as { mindId: string | null; request: string };
        expect(content.mindId).toBe(note.id);
        expect(content.request).toContain("Harbour Plan");
      } finally {
        await agent2.close().catch(() => {});
      }
    } finally {
      await agent.close().catch(() => {});
      await core.close();
    }
  });

  // protects=read_mind on a Note with no citations re-checks Note reach after a cooperative pause and refuses delivery if its Folder was revoked during the wait; fails_when=empty documentIds skips Note reach revalidation and returns revoked Note text
  test("refuses read_mind on an uncited Note when its Folder is revoked during the cooperative pause", async () => {
    await buildAgentShim();
    const { core } = await startAgentsCore(replyingModel());
    const folder = await core.createLibraryGroup({
      name: "Board Vault",
      description: "Private board notes.",
    });
    const note = await core.createMind({ title: "Private Agenda", folderId: folder.id });
    const client = await connectToMind(core, note.id);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "p-secret" },
        content: [{ type: "text", text: "Confidential board salary figure 420k." }],
      },
    ]);
    await client.settled();

    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Reader AI",
      folderIds: [folder.id],
      propose: false,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      // Warm up the MCP connection so the next tool frame arrives immediately over the local socket.
      await agent.callTool({ name: "list_minds", arguments: {} });
      // Hold the main thread for 50 ms while the MCP shim writes read_mind to the socket; as soon
      // as the spin ends, read_mind passes its initial scope check and enters inCheckTurnGuarded's
      // 40 ms typing pause, during which revoke runs 15 ms in before delivery.
      let revokeDone: Promise<unknown> | null = null;
      const callPromise = agent.callTool({
        name: "read_mind",
        arguments: { mindId: note.id },
      });
      noteInteractiveEdit();
      void inCheckTurn(() => {
        spinMs(50);
        noteInteractiveEdit();
        setTimeout(() => {
          revokeDone = core.updateAgent(pairing.id, { folderIds: [] });
        }, 15);
      });
      const result = await callPromise;
      await expect.poll(() => revokeDone !== null).toBe(true);
      await revokeDone;
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain("420k");
    } finally {
      await agent.close().catch(() => {});
      await core.close();
    }
  });
});
