import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_SHARED_ID, DATABASE_FILE, type NoteTurnEvent } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { HOSTED_CLIENTS } from "../../src/core/agents";
import { AGENT_CLIENT_DEFINITIONS } from "../../src/core/agents/clientDefinitions";
import { enrichOurToolAction } from "../../src/core/agents/ourToolAskTarget";
import { createConsent } from "../../src/core/consent";
import { createEventHub } from "../../src/core/events";
import { openDatabase } from "../../src/core/storage";
import {
  agentsAdapter,
  asOlderHostedConnection,
  buildAgentShim,
  connectModernAgent,
} from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

function fakeRunner(onRun?: OwnAiRunner["run"]) {
  const runs: { client: OwnAiClient; prompt: string }[] = [];
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code" || client === "antigravity",
    installed: async () => true,
    preflightFresh: async () => true,
    status: async () => ({ kind: "ready" }),
    run: async (request) => {
      runs.push({ client: request.client, prompt: request.prompt });
      if (onRun) return onRun(request);
      return { kind: "finished", reply: `Answered by ${request.client}.` };
    },
    purge: async () => true,
  };
  return { adapter, runs };
}

async function createEnv(onRun?: OwnAiRunner["run"]) {
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  const shim = await buildAgentShim();
  const run = fakeRunner(onRun);

  const adapter = await agentsAdapter(dataDir);
  const start = () =>
    startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi: run.adapter,
      agents: {
        ...adapter,
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
        openLink: async () => undefined,
      },
    });

  const core = start();
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour.md", "The ferry carried 212,000 riders.\n"),
  ]);
  if (!doc) throw new Error("Missing fixture Document");
  const shared = await core.createLibraryGroup({ name: "Shared", description: "" });
  const unshared = await core.createLibraryGroup({ name: "Private", description: "" });
  await core.assignDocumentGroup(doc.id, shared.id);
  const note = await core.createMind({ title: "Harbour review", folderId: shared.id });
  const otherNote = await core.createMind({ title: "Private memo", folderId: unshared.id });

  const turns: NoteTurnEvent[] = [];
  const consents: { flowId: string; serviceId: string; requestId: string }[] = [];
  core.on("agents.noteTurn", (event) => turns.push(event));
  core.on("consent.requested", (req) => {
    consents.push({
      flowId: req.flow.id,
      serviceId: req.flow.service.id,
      requestId: req.requestId,
    });
  });

  const waitEnded = async (count: number) => {
    await expect
      .poll(() => turns.filter((each) => each.state !== "working").length, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(count);
  };

  return {
    core,
    start,
    dataDir,
    home,
    doc,
    shared,
    unshared,
    note,
    otherNote,
    run,
    turns,
    consents,
    waitEnded,
  };
}

describe("connecting any note-conversation AI covers its use in Notes (#4850)", () => {
  it("grants both agents and hosted-agents with nothing held back for every client in HOSTED_CLIENTS and sends the first Note request with zero consent dialogs", async () => {
    const env = await createEnv();
    try {
      await env.core.setAgentsEnabled(true);
      let expectedRuns = 0;

      for (const client of HOSTED_CLIENTS) {
        const { pairing } =
          client === "custom-acp"
            ? await env.core.connectAgent({
                name: "Custom ACP",
                client: "custom-acp",
                folderIds: [ALL_SHARED_ID],
                propose: true,
              })
            : await env.core.connectAgent({
                name: client,
                client,
                folderIds: [ALL_SHARED_ID],
                propose: true,
              });

        const flows = await env.core.listDataFlows();
        const agentsFlow = flows.find(
          ({ flow }) => flow.id === "agents" && flow.service.id === `agent:${pairing.id}`,
        );
        const hostedFlow = flows.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === `agent:${pairing.id}`,
        );
        expect(agentsFlow?.consent, `${client} agents`).toBe("accepted");
        expect(hostedFlow?.consent, `${client} hosted-agents`).toBe("accepted");
        expect(hostedFlow?.added, `${client} hosted-agents added`).toBeUndefined();

        const started = await env.core.askInNote({
          mindId: env.note.id,
          words: `Hello ${client}`,
          pairingId: pairing.id,
        });
        expect(started.kind, `${client} askInNote`).toBe("started");
        expectedRuns += 1;
        await env.waitEnded(expectedRuns);
      }

      expect(env.consents).toEqual([]);
      expect(env.run.runs).toHaveLength(HOSTED_CLIENTS.length);
    } finally {
      env.core.close();
    }
  });

  it("lists both flows in Settings > Privacy, revokes each independently, respects revocation on next request, and treats reconnecting as a new choice", async () => {
    const env = await createEnv();
    try {
      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.setUpAgent({
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const serviceId = `agent:${pairing.id}`;

      // Revoking hosted-agents leaves agents accepted; taken back stays taken back and never sends.
      await env.core.revokeConsent("hosted-agents", serviceId);
      const afterRevokeHosted = await env.core.listDataFlows();
      expect(
        afterRevokeHosted.find(({ flow }) => flow.id === "agents" && flow.service.id === serviceId)
          ?.consent,
      ).toBe("accepted");
      expect(
        afterRevokeHosted.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId,
        ),
      ).toMatchObject({ consent: "not-asked", takenBack: true });

      const denied = await env.core.askInNote({
        mindId: env.note.id,
        words: "Should not send after take-back",
        pairingId: pairing.id,
      });
      expect(denied.kind).not.toBe("started");
      expect(env.run.runs).toHaveLength(0);

      // Setting up outside access for a program whose notes use was revoked/unticked leaves notes unticked (#4862).
      const again = await env.core.setUpAgent({
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      expect(again.pairing.id).toBe(pairing.id);
      const afterReconnect = await env.core.listDataFlows();
      expect(
        afterReconnect.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId,
        ),
      ).toMatchObject({ consent: "not-asked", takenBack: true });
      // Explicitly ticking it back on for notes re-accepts hosted-agents.
      await env.core.setOwnAiProgram("antigravity", true);
      expect(
        (await env.core.listDataFlows()).find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId,
        )?.consent,
      ).toBe("accepted");

      // Revoking agents leaves hosted-agents accepted.
      await env.core.revokeConsent("agents", serviceId);
      const afterRevokeAgents = await env.core.listDataFlows();
      expect(
        afterRevokeAgents.find(({ flow }) => flow.id === "agents" && flow.service.id === serviceId)
          ?.consent,
      ).toBe("not-asked");
      expect(
        afterRevokeAgents.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId,
        )?.consent,
      ).toBe("accepted");
    } finally {
      env.core.close();
    }
  });

  it("never widens pre-change connections (missing hosted-agents row or Check-only Codex) on reopen and still asks once", async () => {
    const env = await createEnv();
    let reopened: ReturnType<typeof env.start> | null = null;
    try {
      await env.core.setAgentsEnabled(true);
      const { pairing: agy } = await env.core.connectAgent({
        name: "Antigravity",
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
      });
      const { pairing: codex } = await env.core.connectAgent({
        name: "Codex",
        client: "codex",
        folderIds: [ALL_SHARED_ID],
      });
      env.core.close();

      // Simulate pre-#4850 database state: Antigravity without hosted-agents, Codex with Check-only.
      asOlderHostedConnection(env.dataDir, agy.id, "none");
      asOlderHostedConnection(env.dataDir, codex.id, "check-only");

      reopened = env.start();
      const flows = await reopened.listDataFlows();
      expect(
        flows.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === `agent:${agy.id}`,
        )?.consent,
      ).toBe("not-asked");
      expect(
        flows.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === `agent:${codex.id}`,
        ),
      ).toMatchObject({
        consent: "not-asked",
        added: ["note-requests", "selection", "own-ai-context"],
      });

      const asked: string[] = [];
      reopened.on("consent.requested", (req) => {
        asked.push(`${req.flow.id}:${req.flow.service.id}`);
        void reopened?.respondToConsent(req.requestId, false);
      });
      const agyAsk = await reopened.askInNote({
        mindId: env.note.id,
        words: "Pre-change Antigravity",
        pairingId: agy.id,
      });
      const codexAsk = await reopened.askInNote({
        mindId: env.note.id,
        words: "Pre-change Codex",
        pairingId: codex.id,
      });
      expect(agyAsk.kind).not.toBe("started");
      expect(codexAsk.kind).not.toBe("started");
      expect(asked).toContain(`hosted-agents:agent:${agy.id}`);
      expect(asked).toContain(`hosted-agents:agent:${codex.id}`);
      expect(env.run.runs).toHaveLength(0);
    } finally {
      reopened?.close();
    }
  });

  it("keeps Folder scope, read-only limits, and Local mode enforcement after connecting", async () => {
    const env = await createEnv();
    try {
      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.connectAgent({
        name: "Codex",
        client: "codex",
        folderIds: [env.shared.id],
        propose: false,
      });
      expect(pairing.folderIds).toEqual([env.shared.id]);
      expect(pairing.propose).toBe(false);

      // Asking in an unshared Folder refuses and runs nothing.
      await expect(
        env.core.askInNote({
          mindId: env.otherNote.id,
          words: "Read private memo",
          pairingId: pairing.id,
        }),
      ).rejects.toThrow();
      expect(env.run.runs).toHaveLength(0);

      // Local mode refuses even in the shared Folder.
      await env.core.setLocalOnly(true);
      await expect(
        env.core.askInNote({
          mindId: env.note.id,
          words: "Blocked in local mode",
          pairingId: pairing.id,
        }),
      ).rejects.toThrow();
      expect(env.run.runs).toHaveLength(0);
    } finally {
      env.core.close();
    }
  });

  it("leaves no agreement behind when Undo reverses a first-time connect, and never gives hosted-agents to non-conversation clients", async () => {
    const env = await createEnv();
    try {
      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.setUpAgent({
        client: "codex",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const serviceId = `agent:${pairing.id}`;
      expect(
        (await env.core.listDataFlows()).some(
          ({ flow, consent }) =>
            flow.id === "hosted-agents" && flow.service.id === serviceId && consent === "accepted",
        ),
      ).toBe(true);

      await env.core.undoAgentSetup(pairing.id);
      const flowsAfterUndo = await env.core.listDataFlows();
      expect(flowsAfterUndo.filter(({ flow }) => flow.service.id === serviceId)).toEqual([]);
      expect((await env.core.getAgents()).pairings).toEqual([]);
      // Direct DB check catches an Undo fault that removes the pairing while leaving hosted-agents accepted.
      const db = openDatabase(join(env.dataDir, DATABASE_FILE));
      try {
        const liveHosted = db.all(
          "SELECT 1 FROM data_flow_consents WHERE flow = 'hosted-agents' AND service_id = ? AND deleted_at IS NULL",
          [serviceId],
        );
        expect(liveHosted).toEqual([]);
      } finally {
        db.close();
      }

      // Every non-conversation client gets only `agents`, never `hosted-agents`.
      const hostedSet = new Set<string>(HOSTED_CLIENTS);
      const nonConversation = AGENT_CLIENT_DEFINITIONS.filter((def) => !hostedSet.has(def.id));
      expect(nonConversation.length).toBeGreaterThan(0);
      for (const def of nonConversation) {
        const { pairing: other } = await env.core.connectAgent({
          name: def.name || def.id,
          client: def.id,
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        const otherService = `agent:${other.id}`;
        const flows = await env.core.listDataFlows();
        expect(
          flows.find(({ flow }) => flow.id === "agents" && flow.service.id === otherService)
            ?.consent,
          `${def.id} agents`,
        ).toBe("accepted");
        expect(
          flows.find(({ flow }) => flow.id === "hosted-agents" && flow.service.id === otherService),
          `${def.id} must not receive hosted-agents`,
        ).toBeUndefined();
      }
    } finally {
      env.core.close();
    }
  });

  it("putBack on Undo or failed config write leaves a pre-change connection not-asked (not takenBack) so the next request asks once", async () => {
    // 1. Undo after reconnecting two pre-change programs (OpenCode and Kimi Code).
    for (const client of ["opencode", "kimi-code"] as const) {
      const env = await createEnv();
      try {
        await env.core.setAgentsEnabled(true);
        const { pairing } = await env.core.connectAgent({
          name: client,
          client,
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        asOlderHostedConnection(env.dataDir, pairing.id, "none");
        const serviceId = `agent:${pairing.id}`;

        // Reconnect and then Undo.
        const again = await env.core.setUpAgent({
          client,
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        expect(again.pairing.id).toBe(pairing.id);
        await env.core.undoAgentSetup(pairing.id);

        const hostedFlow = (await env.core.listDataFlows()).find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId,
        );
        expect(hostedFlow, `${client} after Undo`).toMatchObject({
          consent: "not-asked",
          decidedAt: null,
        });
        expect(hostedFlow?.takenBack, `${client} must not be takenBack after Undo`).toBeUndefined();

        // Next Note request asks once (not skipped as taken back).
        const asked: string[] = [];
        const off = env.core.on("consent.requested", (req) => {
          asked.push(`${req.flow.id}:${req.flow.service.id}`);
          void env.core.respondToConsent(req.requestId, true);
        });
        const started = await env.core.askInNote({
          mindId: env.note.id,
          words: `Ask ${client} after Undo`,
          pairingId: pairing.id,
        });
        off();
        expect(asked, `${client} asks once`).toEqual([`hosted-agents:${serviceId}`]);
        expect(started.kind, `${client} starts once allowed`).toBe("started");
        await env.waitEnded(1);
      } finally {
        env.core.close();
      }
    }

    // 2. Failed config write part-way through reconnecting two pre-change file-setup programs (Kimi Code and Antigravity).
    const brokenFiles: readonly { client: "kimi-code" | "antigravity"; segments: string[] }[] = [
      { client: "kimi-code", segments: [".kimi-code", "mcp.json"] },
      { client: "antigravity", segments: [".gemini", "config", "mcp_config.json"] },
    ];
    for (const { client, segments } of brokenFiles) {
      const env = await createEnv();
      try {
        await env.core.setAgentsEnabled(true);
        const { pairing } = await env.core.connectAgent({
          name: client,
          client,
          folderIds: [ALL_SHARED_ID],
          propose: true,
        });
        asOlderHostedConnection(env.dataDir, pairing.id, "none");
        const serviceId = `agent:${pairing.id}`;

        // Place a directory at the config file path so writing the config fails part-way (EISDIR).
        await mkdir(join(env.home, ...segments), { recursive: true });

        await expect(
          env.core.setUpAgent({ client, folderIds: [ALL_SHARED_ID], propose: true }),
        ).rejects.toThrow();

        const hostedFlow = (await env.core.listDataFlows()).find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId,
        );
        expect(hostedFlow, `${client} after failed config write`).toMatchObject({
          consent: "not-asked",
          decidedAt: null,
        });
        expect(hostedFlow?.takenBack, `${client} not takenBack`).toBeUndefined();

        const asked: string[] = [];
        const off = env.core.on("consent.requested", (req) => {
          asked.push(`${req.flow.id}:${req.flow.service.id}`);
          void env.core.respondToConsent(req.requestId, true);
        });
        const started = await env.core.askInNote({
          mindId: env.note.id,
          words: `Ask ${client} after failed write`,
          pairingId: pairing.id,
        });
        off();
        expect(asked, `${client} asks once after failed write`).toEqual([
          `hosted-agents:${serviceId}`,
        ]);
        expect(started.kind).toBe("started");
        await env.waitEnded(1);
      } finally {
        env.core.close();
      }
    }

    // 3. A connection genuinely taken back in Settings > Privacy stays taken back after reconnect + Undo.
    const env = await createEnv();
    try {
      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.connectAgent({
        name: "Kimi Code",
        client: "kimi-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const serviceId = `agent:${pairing.id}`;
      await env.core.revokeConsent("hosted-agents", serviceId);

      await env.core.setUpAgent({
        client: "kimi-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      await env.core.undoAgentSetup(pairing.id);

      const hostedFlow = (await env.core.listDataFlows()).find(
        ({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId,
      );
      expect(hostedFlow).toMatchObject({ consent: "not-asked", takenBack: true });
      const res = await env.core.askInNote({
        mindId: env.note.id,
        words: "Should not ask or start",
        pairingId: pairing.id,
      });
      expect(res.kind).not.toBe("started");
      expect(env.consents).toEqual([]);
    } finally {
      env.core.close();
    }
  });

  it("resolves ourTool targets for current note, another note, unknown input (review inputs A & B), check_this_note, document, and ignores lookalikes", () => {
    const ctx = {
      currentMindId: "note-front",
      titleOf: (id: string) =>
        id === "note-front" ? "Composer sync note" : id === "note-other" ? "Harbour review" : "",
      documentNameOf: (id: string) => (id === "doc-1" ? "Q3 Report.pdf" : ""),
    };

    // Input A: known mindId matching the request's note keeps mindId, thisNote, AND title so away-from-front views name it.
    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "read_mind",
          server: "incarnamind_note",
          input: [{ name: "mindId", value: "note-front" }],
          ourTool: { tool: "read_mind" },
        },
        ctx,
      ).ourTool,
    ).toEqual({
      tool: "read_mind",
      mindId: "note-front",
      thisNote: true,
      target: "Composer sync note",
    });

    // Input B: missing input or wrong key (mind_id) is unknown -> never sets thisNote or target.
    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "propose_changes",
          server: "incarnamind_note",
          ourTool: { tool: "propose_changes" },
        },
        ctx,
      ).ourTool,
    ).toEqual({ tool: "propose_changes" });

    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "propose_changes",
          server: "incarnamind_note",
          input: [{ name: "mind_id", value: "note-front" }],
          ourTool: { tool: "propose_changes" },
        },
        ctx,
      ).ourTool,
    ).toEqual({ tool: "propose_changes" });

    // check_this_note has no mindId input by design: carries currentMindId, thisNote, and its title.
    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "check_this_note",
          server: "incarnamind_note",
          ourTool: { tool: "check_this_note" },
        },
        ctx,
      ).ourTool,
    ).toEqual({
      tool: "check_this_note",
      mindId: "note-front",
      thisNote: true,
      target: "Composer sync note",
    });

    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "propose_changes",
          server: "incarnamind_note",
          input: [{ name: "mindId", value: "note-other" }],
          ourTool: { tool: "propose_changes" },
        },
        ctx,
      ).ourTool,
    ).toEqual({ tool: "propose_changes", mindId: "note-other", target: "Harbour review" });

    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "create_mind",
          server: "incarnamind_note",
          input: [{ name: "title", value: "Weekly summary" }],
          ourTool: { tool: "create_mind" },
        },
        ctx,
      ).ourTool,
    ).toEqual({ tool: "create_mind", target: "Weekly summary" });

    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "read_passages",
          server: "incarnamind_note",
          input: [{ name: "documentId", value: "doc-1" }],
          ourTool: { tool: "read_passages" },
        },
        ctx,
      ).ourTool,
    ).toEqual({ tool: "read_passages", target: "Q3 Report.pdf" });

    const lookalike = {
      kind: "tool" as const,
      value: "read_mind",
      server: "other_server",
      input: [{ name: "mindId", value: "note-front" }],
    };
    expect(enrichOurToolAction(lookalike, ctx)).toBe(lookalike);
  });

  // protects=Undo after connect only deletes the consent row that connect wrote, never erasing a newer agreement granted later via the Notes switch or Settings > Privacy, for both never-asked and taken-back starting states, and including the waiting-request path; fails_when=putBack deletes any live row for (flow, service) instead of only writtenId
  it("Undo preserves a newer agreement given after connect via the Notes switch or Privacy, while immediate Undo still restores not-asked or taken-back", async () => {
    for (const startState of ["never-asked", "taken-back"] as const) {
      for (const regrantVia of ["switch", "privacy", "none"] as const) {
        const env = await createEnv();
        try {
          await env.core.setAgentsEnabled(true);
          const { pairing } = await env.core.connectAgent({
            name: "Kimi Code",
            client: "kimi-code",
            folderIds: [ALL_SHARED_ID],
            propose: true,
          });
          const serviceId = `agent:${pairing.id}`;

          if (startState === "never-asked") {
            env.core.close();
            asOlderHostedConnection(env.dataDir, pairing.id);
            env.core = env.start();
          } else {
            await env.core.revokeConsent("hosted-agents", serviceId);
          }

          await env.core.setUpAgent({
            client: "kimi-code",
            folderIds: [ALL_SHARED_ID],
            propose: true,
          });

          if (regrantVia === "switch") {
            await env.core.setOwnAiProgram("kimi-code", false);
            await env.core.setOwnAiProgram("kimi-code", true);
          } else if (regrantVia === "privacy") {
            await env.core.revokeConsent("hosted-agents", serviceId);
            await env.core.allowDataFlow("hosted-agents", serviceId);
          }

          await env.core.undoAgentSetup(pairing.id);

          const hostedFlow = (await env.core.listDataFlows()).find(
            ({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId,
          );
          const label = `${startState} -> ${regrantVia} -> undo`;
          if (regrantVia === "none") {
            expect(hostedFlow, label).toMatchObject({ consent: "not-asked", decidedAt: null });
            if (startState === "taken-back") {
              expect(hostedFlow?.takenBack, label).toBe(true);
            } else {
              expect(hostedFlow?.takenBack, label).toBeUndefined();
            }
          } else {
            expect(hostedFlow, label).toMatchObject({ consent: "accepted" });
            expect(hostedFlow?.takenBack, label).toBeUndefined();
            const started = await env.core.askInNote({
              mindId: env.note.id,
              words: `Ask after ${label}`,
              pairingId: pairing.id,
            });
            expect(started.kind, label).toBe("started");
            expect(env.consents, label).toEqual([]);
          }
        } finally {
          env.core.close();
        }
      }
    }

    // Waiting consent request path (`answer(waiting, true, true)`): returns writtenId so immediate
    // putBack deletes that row, while a later revoke+allow survives putBack.
    for (const laterRegrant of [false, true]) {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir, { paths: { dataDir } });
      core.close();
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        let tick = 0;
        const consent = createConsent(
          db,
          createEventHub(),
          () => `2026-12-21T12:00:0${tick++}.000Z`,
        );
        const service = { id: "agent:wait-test", name: "Kimi Code" };
        consent.registry.register({
          id: "hosted-agents",
          sends: ["document-text"],
          services: async () => [service],
        });

        const pendingEnsure = consent.ensure("hosted-agents", service);
        expect(consent.requests()).toHaveLength(1);
        const replaced = consent.choose(["hosted-agents"], service);
        await pendingEnsure;
        expect(replaced).toHaveLength(1);
        expect(replaced[0]?.writtenId).toBeTruthy();

        if (laterRegrant) {
          consent.revoke("hosted-agents", service.id);
          await consent.allow("hosted-agents", service.id);
        }

        consent.putBack(replaced);
        expect(consent.status("hosted-agents", service)).toBe(
          laterRegrant ? "accepted" : "not-asked",
        );
      } finally {
        db.close();
      }
    }
  });

  // protects=#4862 item 1: enrichOurToolAction resolves read_passages with multiple documentIds into target + more count, deduplicating ids and skipping unreachable ones; fails_when=multi-Document asks drop all but one or ignore documentIds
  it("resolves multi-Document read_passages inputs to the first name plus how many more (#4862)", () => {
    const ctx = {
      currentMindId: "m-1",
      titleOf: () => "",
      documentNameOf: (id: string) => ({ "d-1": "Alpha", "d-2": "Beta", "d-3": "Gamma" })[id] ?? "",
    };
    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "read_passages",
          server: "incarnamind_note",
          input: [{ name: "documentIds", value: JSON.stringify(["d-1", "d-2", "d-3"]) }],
          ourTool: { tool: "read_passages" },
        },
        ctx,
      ).ourTool,
    ).toEqual({ tool: "read_passages", target: "Alpha", more: 2 });

    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "read_passages",
          server: "incarnamind_note",
          input: [
            { name: "documentIds", value: JSON.stringify(["d-1", "d-1", "d-2", "d-missing"]) },
          ],
          ourTool: { tool: "read_passages" },
        },
        ctx,
      ).ourTool,
    ).toEqual({ tool: "read_passages", target: "Alpha", more: 1 });
  });

  // protects=#4862 item 3: setting up outside access for a program the person unticked for notes leaves it unticked while enabling outside access; fails_when=setUpAgent silently re-ticks hosted-agents
  it("leaves a program unticked for notes when setting up outside access after unticking it (#4862)", async () => {
    const env = await createEnv();
    try {
      await env.core.setAgentsEnabled(true);
      await env.core.setOwnAiProgram("qwen-code", true);
      await env.core.setOwnAiProgram("qwen-code", false);
      const { pairing } = await env.core.setUpAgent({
        client: "qwen-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const settings = await env.core.getAgents();
      expect(settings.hostedEnabled).not.toContain("qwen-code");
      const flows = await env.core.listDataFlows();
      const serviceId = `agent:${pairing.id}`;
      expect(
        flows.find(({ flow }) => flow.id === "agents" && flow.service.id === serviceId)?.consent,
      ).toBe("accepted");
      expect(
        flows.find(({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId),
      ).toMatchObject({ consent: "not-asked", takenBack: true });
    } finally {
      env.core.close();
    }
  });

  // protects=#4862 items 7, 10, 11: open question preserves ourTool across restart, pre-ask progress step keeps another note's name through ask and bare completion, and an app-refused ourTool call marks its own step failed even if the program reports done; fails_when=our_tool is lost on restart, ownStep drops enriched target, or Gemini-style done overwrites refusal
  it("preserves ourTool across restart, keeps other-note names on shared preview+ask path, and lets app refusal override program done (#4862)", async () => {
    const releases: (() => void)[] = [];
    let mode: "restart" | "preview-and-refusal" = "restart";
    let targetOtherId = "";

    const env = await createEnv(async (request) => {
      if (mode === "restart") {
        // Leave an ask open when the core closes.
        void request.own
          ?.ask(
            {
              step: "ask-open-1",
              action: {
                kind: "tool",
                value: "propose_changes",
                server: "incarnamind_note",
                input: [{ name: "mindId", value: targetOtherId }],
                ourTool: { tool: "propose_changes" },
              },
              suggested: [],
            },
            request.signal,
          )
          .catch(() => undefined);
        await new Promise<void>((resolve) => {
          releases.push(resolve);
          request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "finished", reply: "" };
      }

      // Shared ACP path: preview step arrives BEFORE ask, then bare completion arrives after MCP refusal.
      request.progress?.({
        kind: "own",
        id: "call-other",
        preview: true,
        state: "going",
        action: {
          kind: "tool",
          value: "propose_changes",
          server: "incarnamind_note",
          ourTool: { tool: "propose_changes" },
        },
      });
      const answer = await request.own?.ask(
        {
          step: "call-other",
          action: {
            kind: "tool",
            value: "propose_changes",
            server: "incarnamind_note",
            input: [{ name: "mindId", value: targetOtherId }],
            ourTool: { tool: "propose_changes" },
          },
          suggested: [],
        },
        request.signal,
      );
      expect(answer).toBe("once");

      // Simulate MCP server refusing propose_changes, followed by program (like Gemini CLI) reporting state: "done".
      const mcp = await connectModernAgent(request.server);
      try {
        await mcp.callTool({
          name: "propose_changes",
          arguments: { mindId: targetOtherId, changes: [{ paragraph: "¶0+", text: "Hi" }] },
        });
      } finally {
        await mcp.close();
      }

      // Program reports the refused MCP call as completed ("done") with bare action (no input).
      request.progress?.({
        kind: "own",
        id: "call-other",
        state: "done",
        action: {
          kind: "tool",
          value: "propose_changes",
          server: "incarnamind_note",
          ourTool: { tool: "propose_changes" },
        },
      });
      return { kind: "finished", reply: "Done." };
    });

    try {
      targetOtherId = env.otherNote.id;
      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.setUpAgent({
        client: "gemini-cli",
        folderIds: [ALL_SHARED_ID],
        propose: false,
      });

      // Part A (#4862 item 7): leave ask open across restart -> closed question keeps ourTool.
      const started1 = await env.core.askInNote({
        mindId: env.note.id,
        words: "Edit private memo",
        pairingId: pairing.id,
      });
      expect(started1.kind).toBe("started");
      if (started1.kind !== "started") throw new Error("expected started");
      await expect
        .poll(
          () => env.turns.some((t) => t.turnId === started1.turnId && t.questions.length === 1),
          { timeout: 5_000 },
        )
        .toBe(true);
      // Close without answering the question (simulating app close) and reopen.
      env.core.close();
      for (const release of releases) release();

      const reopened = env.start();
      try {
        const turns = await reopened.noteConversation(started1.conversationId);
        expect(turns).toHaveLength(1);
        expect(turns[0]?.closed).toHaveLength(1);
        expect(turns[0]?.closed[0]?.ourTool).toEqual({
          tool: "propose_changes",
          mindId: env.otherNote.id,
          target: "Private memo",
        });

        // Part B (#4862 items 10 & 11): preview before ask + app refusal overridden by Gemini-style done.
        mode = "preview-and-refusal";
        const reopenedTurns: NoteTurnEvent[] = [];
        reopened.on("agents.noteTurn", (event) => reopenedTurns.push(event));
        const started2 = await reopened.askInNote({
          mindId: env.note.id,
          words: "Edit private memo again",
          pairingId: pairing.id,
        });
        expect(started2.kind).toBe("started");
        if (started2.kind !== "started") throw new Error("expected started");
        await expect
          .poll(
            () =>
              reopenedTurns.find((t) => t.turnId === started2.turnId && t.questions.length === 1)
                ?.questions[0]?.id,
            { timeout: 5_000 },
          )
          .toBeTruthy();
        const qId = reopenedTurns.find(
          (t) => t.turnId === started2.turnId && t.questions.length === 1,
        )?.questions[0]?.id;
        if (!qId) throw new Error("missing question id");
        await reopened.answerInNote(started2.conversationId, qId, "once");
        await expect
          .poll(
            () => reopenedTurns.some((t) => t.turnId === started2.turnId && t.state !== "working"),
            { timeout: 5_000 },
          )
          .toBe(true);
        const ended = reopenedTurns.find(
          (t) => t.turnId === started2.turnId && t.state !== "working",
        );
        const own = ended?.steps.find((s) => s.kind === "own");
        expect(own?.kind).toBe("own");
        if (own?.kind === "own") {
          expect(own.action.ourTool).toEqual({
            tool: "propose_changes",
            mindId: env.otherNote.id,
            target: "Private memo",
          });
          expect(own.failed).toBe(true);
        }
        // Also persists ourTool across reload!
        const persisted = await reopened.noteConversation(started2.conversationId);
        const persistedOwn = persisted
          .find((t) => t.id === started2.turnId)
          ?.steps?.find((s) => s.kind === "own");
        expect(persistedOwn?.kind).toBe("own");
        if (persistedOwn?.kind === "own") {
          expect(persistedOwn.action.ourTool).toEqual({
            tool: "propose_changes",
            mindId: env.otherNote.id,
            target: "Private memo",
          });
          expect(persistedOwn.failed).toBe(true);
        }
      } finally {
        reopened.close();
      }
    } finally {
      env.core.close();
    }
  });
});
