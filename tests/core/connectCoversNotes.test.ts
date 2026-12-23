import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_SHARED_ID, DATABASE_FILE, type NoteStep, type NoteTurnEvent } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { HOSTED_CLIENTS } from "../../src/core/agents";
import { AGENT_CLIENT_DEFINITIONS } from "../../src/core/agents/clientDefinitions";
import {
  enrichOurToolAction,
  markRefusedOurToolStep,
} from "../../src/core/agents/ourToolAskTarget";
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

      // Reconnecting the same externally-set-up AI is a new choice and re-accepts hosted-agents.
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
    ).toEqual({ tool: "read_passages", documentIds: ["doc-1"], target: "Q3 Report.pdf" });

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

  // protects=#4862 item 1: enrichOurToolAction resolves read_passages with multiple documentIds into target + more count when every entry resolves to a known id, and falls back to plain { tool } whenever any entry has no name (e.g. exact Document name or missing id) or folderId is given; fails_when=multi-Document asks name fewer Documents than requested or ignore folderId
  it("resolves multi-Document read_passages inputs to the first name plus how many more, falling back to plain tool on unresolved entries or folderId (#4862)", () => {
    const ctx = {
      currentMindId: "m-1",
      titleOf: () => "",
      documentNameOf: (id: string) => ({ "d-1": "Alpha", "d-2": "Beta", "d-3": "Gamma" })[id] ?? "",
    };
    const readInput = (input: { name: string; value: string }[]) =>
      enrichOurToolAction(
        {
          kind: "tool",
          value: "read_passages",
          server: "incarnamind_note",
          input,
          ourTool: { tool: "read_passages" },
        },
        ctx,
      ).ourTool;

    expect(
      readInput([{ name: "documentIds", value: JSON.stringify(["d-1", "d-2", "d-3"]) }]),
    ).toEqual({
      tool: "read_passages",
      documentIds: ["d-1", "d-2", "d-3"],
      target: "Alpha",
      more: 2,
    });

    expect(
      readInput([{ name: "documentIds", value: JSON.stringify(["d-1", "d-1", "d-2"]) }]),
    ).toEqual({ tool: "read_passages", documentIds: ["d-1", "d-2"], target: "Alpha", more: 1 });

    // Any unresolved entry (missing id or exact Document name) falls back to plain { tool }.
    expect(
      readInput([
        { name: "documentIds", value: JSON.stringify(["d-1", "d-1", "d-2", "d-missing"]) },
      ]),
    ).toEqual({ tool: "read_passages" });
    expect(readInput([{ name: "documentIds", value: JSON.stringify(["d-1", "Beta"]) }])).toEqual({
      tool: "read_passages",
    });
    expect(
      readInput([{ name: "documentIds", value: JSON.stringify(["d-1", "d-2", "Gamma"]) }]),
    ).toEqual({ tool: "read_passages" });

    // folderId alongside documentIds or documentId falls back to plain { tool }.
    expect(
      readInput([
        { name: "folderId", value: "f-1" },
        { name: "documentIds", value: JSON.stringify(["d-1"]) },
      ]),
    ).toEqual({ tool: "read_passages" });
    expect(
      readInput([
        { name: "folderId", value: "f-1" },
        { name: "documentId", value: "d-1" },
      ]),
    ).toEqual({ tool: "read_passages" });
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

  // protects=#4862: markRefusedOurToolStep only marks an in-flight own step answered once or always (never a finished step, a waiting step, or a denied step), matching by mindId when several are open at once, across Goose and Gemini step orders; fails_when=a succeeded step is rewritten as failed by a later refused call of the same Tool or a waiting/denied step is marked failed
  it("marks only the matching in-flight allowed own step on refusal across Goose and Gemini orders (#4862)", () => {
    const ownStep = (
      tool: "propose_changes" | "read_mind",
      mindId: string,
      target: string,
      opts: { by?: "once" | "suggested" | "deny"; going?: boolean } = {},
    ): Extract<NoteStep, { kind: "own" }> => ({
      kind: "own",
      action: {
        kind: "tool",
        value: tool,
        server: "incarnamind_note",
        ourTool: { tool, mindId, target },
      },
      ...(opts.by !== undefined && { by: opts.by }),
      ...(opts.going ? { going: true } : {}),
    });
    const callStep = (
      tool: "propose_changes" | "read_mind",
      summary: string,
      done: boolean,
    ): Extract<NoteStep, { kind: "call" }> => ({
      kind: "call",
      tool,
      summary,
      done,
    });

    for (const tool of ["propose_changes", "read_mind"] as const) {
      for (const allowBy of ["once", "suggested"] as const) {
        // 1. Goose order (call row before own step): good finished, then bad refused with its own step after call.
        const gooseGoodThenBad: NoteStep[] = [
          callStep(tool, "Good note", true),
          ownStep(tool, "m-good", "Good note", { by: allowBy }),
          callStep(tool, "Bad note", false),
          ownStep(tool, "m-bad", "Bad note", { by: allowBy, going: true }),
        ];
        markRefusedOurToolStep(gooseGoodThenBad, tool, "m-bad");
        expect((gooseGoodThenBad[1] as Extract<NoteStep, { kind: "own" }>).failed).toBeUndefined();
        expect((gooseGoodThenBad[3] as Extract<NoteStep, { kind: "own" }>).failed).toBe(true);

        // 2. Goose order with Allow always: good finished, then bad refused with NO new own step.
        const gooseNoNewOwn: NoteStep[] = [
          callStep(tool, "Good note", true),
          ownStep(tool, "m-good", "Good note", { by: allowBy }),
          callStep(tool, "Bad note", false),
        ];
        markRefusedOurToolStep(gooseNoNewOwn, tool, "m-bad");
        expect((gooseNoNewOwn[1] as Extract<NoteStep, { kind: "own" }>).failed).toBeUndefined();

        // 3. Gemini order (own step before call row): good finished, then bad refused.
        const geminiGoodThenBad: NoteStep[] = [
          ownStep(tool, "m-good", "Good note", { by: allowBy }),
          callStep(tool, "Good note", true),
          ownStep(tool, "m-bad", "Bad note", { by: allowBy, going: true }),
          callStep(tool, "Bad note", false),
        ];
        markRefusedOurToolStep(geminiGoodThenBad, tool, "m-bad");
        expect((geminiGoodThenBad[0] as Extract<NoteStep, { kind: "own" }>).failed).toBeUndefined();
        expect((geminiGoodThenBad[2] as Extract<NoteStep, { kind: "own" }>).failed).toBe(true);

        // 4. Bad then good (both orders): bad marked failed while going, later good stays clean.
        const badThenGood: NoteStep[] = [
          ownStep(tool, "m-bad", "Bad note", { by: allowBy, going: true }),
          callStep(tool, "Bad note", false),
        ];
        markRefusedOurToolStep(badThenGood, tool, "m-bad");
        delete (badThenGood[0] as Extract<NoteStep, { kind: "own" }>).going;
        const goodAfter = ownStep(tool, "m-good", "Good note", { by: allowBy });
        badThenGood.push(goodAfter, callStep(tool, "Good note", true));
        expect((badThenGood[0] as Extract<NoteStep, { kind: "own" }>).failed).toBe(true);
        expect(goodAfter.failed).toBeUndefined();

        // 5. Both open at once (good answered first, both going): only bad is marked.
        const bothOpen: NoteStep[] = [
          ownStep(tool, "m-good", "Good note", { by: allowBy, going: true }),
          ownStep(tool, "m-bad", "Bad note", { by: allowBy, going: true }),
          callStep(tool, "Bad note", false),
        ];
        markRefusedOurToolStep(bothOpen, tool, "m-bad");
        expect((bothOpen[0] as Extract<NoteStep, { kind: "own" }>).failed).toBeUndefined();
        expect((bothOpen[1] as Extract<NoteStep, { kind: "own" }>).failed).toBe(true);

        // 6. Both open at once with no matching mindId: neither is marked.
        const bothAmbiguous: NoteStep[] = [
          ownStep(tool, "m-good", "Good note", { by: allowBy, going: true }),
          ownStep(tool, "m-other", "Other note", { by: allowBy, going: true }),
          callStep(tool, "Bad note", false),
        ];
        markRefusedOurToolStep(bothAmbiguous, tool, "m-bad");
        expect((bothAmbiguous[0] as Extract<NoteStep, { kind: "own" }>).failed).toBeUndefined();
        expect((bothAmbiguous[1] as Extract<NoteStep, { kind: "own" }>).failed).toBeUndefined();

        // 7. Single going step with a DIFFERENT mindId: not marked.
        const wrongSingle: NoteStep[] = [
          ownStep(tool, "m-good", "Good note", { by: allowBy, going: true }),
          callStep(tool, "Bad note", false),
        ];
        markRefusedOurToolStep(wrongSingle, tool, "m-bad");
        expect((wrongSingle[0] as Extract<NoteStep, { kind: "own" }>).failed).toBeUndefined();
      }

      // 8. Step still waiting for an answer (no `by`) or denied (`by: "deny"`) is never marked.
      const waitingAndDenied: NoteStep[] = [
        ownStep(tool, "m-denied", "Denied note", { by: "deny" }),
        ownStep(tool, "m-waiting", "Waiting note", { going: true }),
        callStep(tool, "Bad note", false),
      ];
      markRefusedOurToolStep(waitingAndDenied, tool, "m-waiting");
      expect((waitingAndDenied[0] as Extract<NoteStep, { kind: "own" }>).failed).toBeUndefined();
      expect((waitingAndDenied[1] as Extract<NoteStep, { kind: "own" }>).failed).toBeUndefined();
    }
  });

  // protects=#4862: end-to-end Goose-style sequence where propose_changes on Good note succeeds and finishes, then a later propose_changes on Bad note is refused by IncarnaMind; Good note's own step stays succeeded and only Bad note's own step is marked failed; fails_when=heardCall passes the wrong target or markRefusedOurToolStep walks back onto Good note
  it("keeps a succeeded Good note step clean when a later Bad note call is refused in the same turn (#4862)", async () => {
    let goodId = "";
    let badId = "";
    const env = await createEnv(async (request) => {
      const mcp = await connectModernAgent(request.server);
      try {
        // 1. Good note: asked, allowed once, lands on MCP server, finishes.
        const ans1 = await request.own?.ask(
          {
            step: "good-1",
            action: {
              kind: "tool",
              value: "propose_changes",
              server: "incarnamind_note",
              input: [{ name: "mindId", value: goodId }],
              ourTool: { tool: "propose_changes" },
            },
            suggested: [],
          },
          request.signal,
        );
        expect(ans1).toBe("once");
        await mcp.callTool({
          name: "propose_changes",
          arguments: { mindId: goodId, changes: [{ paragraph: "¶0+", text: "Good line" }] },
        });
        request.progress?.({
          kind: "own",
          id: "good-1",
          state: "done",
          action: {
            kind: "tool",
            value: "propose_changes",
            server: "incarnamind_note",
            ourTool: { tool: "propose_changes" },
          },
        });

        // 2. Bad note (missing / refused by IncarnaMind): asked, allowed once, refused, program reports done.
        const ans2 = await request.own?.ask(
          {
            step: "bad-2",
            action: {
              kind: "tool",
              value: "propose_changes",
              server: "incarnamind_note",
              input: [{ name: "mindId", value: badId }],
              ourTool: { tool: "propose_changes" },
            },
            suggested: [],
          },
          request.signal,
        );
        expect(ans2).toBe("once");
        await mcp.callTool({
          name: "propose_changes",
          arguments: { mindId: badId, changes: [{ paragraph: "¶0+", text: "Bad line" }] },
        });
        request.progress?.({
          kind: "own",
          id: "bad-2",
          state: "done",
          action: {
            kind: "tool",
            value: "propose_changes",
            server: "incarnamind_note",
            ourTool: { tool: "propose_changes" },
          },
        });
      } finally {
        await mcp.close();
      }
      return { kind: "finished", reply: "Finished." };
    });

    try {
      goodId = env.note.id;
      badId = "missing-bad-note";
      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.setUpAgent({
        client: "goose",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const started = await env.core.askInNote({
        mindId: env.note.id,
        words: "Update both notes",
        pairingId: pairing.id,
      });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("expected started");

      const answerNext = async (seen: Set<string>) => {
        let qId: string | undefined;
        await expect
          .poll(
            () => {
              const latest = [...env.turns]
                .reverse()
                .find((t) => t.turnId === started.turnId && t.questions.length > 0);
              qId = latest?.questions.find((q) => !seen.has(q.id))?.id;
              return qId;
            },
            { timeout: 5_000 },
          )
          .toBeTruthy();
        if (!qId) throw new Error("missing question");
        seen.add(qId);
        await env.core.answerInNote(started.conversationId, qId, "once");
      };

      const seen = new Set<string>();
      await answerNext(seen);
      await answerNext(seen);

      await expect
        .poll(() => env.turns.some((t) => t.turnId === started.turnId && t.state !== "working"), {
          timeout: 5_000,
        })
        .toBe(true);
      const ended = env.turns.find((t) => t.turnId === started.turnId && t.state !== "working");
      const ownSteps = (ended?.steps ?? []).filter(
        (s): s is Extract<NoteStep, { kind: "own" }> => s.kind === "own",
      );
      expect(ownSteps).toHaveLength(2);
      expect(ownSteps[0]?.action.kind === "tool" && ownSteps[0].action.ourTool?.mindId).toBe(
        goodId,
      );
      expect(ownSteps[0]?.failed).toBeUndefined();
      expect(ownSteps[1]?.action.kind === "tool" && ownSteps[1].action.ourTool?.mindId).toBe(badId);
      expect(ownSteps[1]?.failed).toBe(true);
    } finally {
      env.core.close();
    }
  });

  // protects=#4862: deleting (forgetting) a conversation clears own_ai_questions.our_tool so the User's search words do not remain in SQLite; fails_when=our_tool still holds query text after deleteNoteConversation
  it("empties own_ai_questions.our_tool when a conversation is deleted (#4862)", async () => {
    const releases: (() => void)[] = [];
    const env = await createEnv(async (request) => {
      void request.own
        ?.ask(
          {
            step: "ask-search-1",
            action: {
              kind: "tool",
              value: "search",
              server: "incarnamind_note",
              input: [{ name: "query", value: "confidential payroll" }],
              ourTool: { tool: "search" },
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
    });

    try {
      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.setUpAgent({
        client: "gemini-cli",
        folderIds: [ALL_SHARED_ID],
        propose: false,
      });
      const started = await env.core.askInNote({
        mindId: env.note.id,
        words: "Find confidential payroll",
        pairingId: pairing.id,
      });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("expected started");
      await expect
        .poll(
          () => env.turns.some((t) => t.turnId === started.turnId && t.questions.length === 1),
          { timeout: 5_000 },
        )
        .toBe(true);

      const dbBefore = openDatabase(join(env.dataDir, DATABASE_FILE));
      try {
        const before = dbBefore.all<{ our_tool: string | null }>(
          "SELECT our_tool FROM own_ai_questions WHERE deleted_at IS NULL",
        );
        expect(before).toHaveLength(1);
        expect(before[0]?.our_tool).toContain("confidential payroll");
      } finally {
        dbBefore.close();
      }

      await env.core.deleteNoteConversation(started.conversationId);
      for (const release of releases) release();

      const dbAfter = openDatabase(join(env.dataDir, DATABASE_FILE));
      try {
        const after = dbAfter.all<{
          value: string;
          server: string | null;
          our_tool: string | null;
          deleted_at: string | null;
        }>("SELECT value, server, our_tool, deleted_at FROM own_ai_questions");
        expect(after).toHaveLength(1);
        expect(after[0]?.value).toBe("");
        expect(after[0]?.server).toBeNull();
        expect(after[0]?.our_tool).toBeNull();
        expect(after[0]?.deleted_at).not.toBeNull();
      } finally {
        dbAfter.close();
      }
    } finally {
      env.core.close();
    }
  });

  // protects=#4887: a question closed by an older version (our_tool IS NULL) recovers IncarnaMind's own Tool for plain words (never third-party servers), a closed question refreshes a renamed Note title and renamed Document name, and drops a Document name once the program may no longer see that Document; fails_when=legacy row shows raw tool name, renamed Note/Document keeps old name, or unshared Document name leaks
  it("hydrates legacy closed questions without our_tool and refreshes or hides renamed/unshared Note and Document targets (#4887)", async () => {
    const releases: (() => void)[] = [];
    let docId = "";
    let otherMindId = "";

    const env = await createEnv(async (request) => {
      void request.own
        ?.ask(
          {
            step: "ask-note-1",
            action: {
              kind: "tool",
              value: "propose_changes",
              server: "incarnamind_note",
              input: [{ name: "mindId", value: otherMindId }],
              ourTool: { tool: "propose_changes" },
            },
            suggested: [],
          },
          request.signal,
        )
        .catch(() => undefined);
      void request.own
        ?.ask(
          {
            step: "ask-doc-1",
            action: {
              kind: "tool",
              value: "read_passages",
              server: "incarnamind_note",
              input: [{ name: "documentId", value: docId }],
              ourTool: { tool: "read_passages" },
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
    });

    try {
      const folderA = await env.core.createLibraryGroup({ name: "Shared A", description: "" });
      const folderB = await env.core.createLibraryGroup({ name: "Other B", description: "" });
      const sourceDir = await createSourceFolder();
      const docPath = await writeSourceFile(
        sourceDir,
        "Old Report.txt",
        "Quarterly numbers for Q3.\n",
      );
      const [added] = await addAndProcess(env.core, [docPath]);
      if (!added) throw new Error("Expected added Document");
      await env.core.assignDocumentGroup(added.id, folderA.id);
      docId = added.id;
      otherMindId = env.otherNote.id;

      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.setUpAgent({
        client: "gemini-cli",
        folderIds: [ALL_SHARED_ID],
        propose: false,
      });

      const started = await env.core.askInNote({
        mindId: env.note.id,
        words: "Check the report and memo",
        pairingId: pairing.id,
      });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("expected started");
      await expect
        .poll(
          () => env.turns.some((t) => t.turnId === started.turnId && t.questions.length === 2),
          { timeout: 5_000 },
        )
        .toBe(true);

      // Simulate app close while both questions are open.
      env.core.close();
      for (const release of releases) release();

      // Also insert a pre-0201 legacy closed row (our_tool IS NULL) for our server and one for a third-party server.
      const dbLegacy = openDatabase(join(env.dataDir, DATABASE_FILE));
      try {
        const at = "2026-12-21T10:00:00.000Z";
        dbLegacy.run(
          `INSERT INTO own_ai_questions (id, turn_id, kind, value, server, answer, our_tool, created_at, updated_at)
           VALUES (?, ?, 'tool', 'read_mind', 'incarnamind_note', 'closed', NULL, ?, ?)`,
          ["legacy-ours", started.turnId, at, at],
        );
        dbLegacy.run(
          `INSERT INTO own_ai_questions (id, turn_id, kind, value, server, answer, our_tool, created_at, updated_at)
           VALUES (?, ?, 'tool', 'read_mind', 'other_server', 'closed', NULL, ?, ?)`,
          ["legacy-other", started.turnId, at, at],
        );
      } finally {
        dbLegacy.close();
      }

      const reopened = env.start();
      try {
        // Rename both the Note and the Document before reading closed questions.
        await reopened.renameMind(otherMindId, "Renamed memo");
        await reopened.renameDocument(docId, "New Report.txt");

        const turns = await reopened.noteConversation(started.conversationId);
        const closed = turns[0]?.closed ?? [];
        const noteClosed = closed.find((a) => a.ourTool?.mindId === otherMindId);
        const docClosed = closed.find((a) => a.ourTool?.documentIds?.includes(docId));
        const legacyOurs = closed.find(
          (a) => a.server === "incarnamind_note" && a.value === "read_mind",
        );
        const legacyOther = closed.find((a) => a.server === "other_server");

        expect(noteClosed?.ourTool).toEqual({
          tool: "propose_changes",
          mindId: otherMindId,
          target: "Renamed memo",
        });
        expect(docClosed?.ourTool).toEqual({
          tool: "read_passages",
          documentIds: [docId],
          target: "New Report.txt",
        });
        expect(legacyOurs?.ourTool).toEqual({ tool: "read_mind" });
        expect(legacyOther?.ourTool).toBeUndefined();

        // Restrict the program to folderB so it may no longer see the Document in folderA.
        await reopened.updateAgent(pairing.id, { folderIds: [folderB.id] });
        const afterUnshare = await reopened.noteConversation(started.conversationId);
        const docHidden = (afterUnshare[0]?.closed ?? []).find((a) =>
          a.ourTool?.documentIds?.includes(docId),
        );
        expect(docHidden?.ourTool).toEqual({
          tool: "read_passages",
          documentIds: [docId],
        });
      } finally {
        reopened.close();
      }
    } finally {
      env.core.close();
    }
  });

  // protects=#4887: end-to-end turn where step 1 is denied and a later call of the same Tool is refused by IncarnaMind; the denied step stays denied with failed undefined while only the later allowed-and-refused step is marked failed; fails_when=a later refusal marks an earlier denied step as failed
  it("never marks an earlier denied step as failed when a later call of the same Tool is refused (#4887)", async () => {
    let goodId = "";
    const badId = "missing-note-denied-test";
    const env = await createEnv(async (request) => {
      const mcp = await connectModernAgent(request.server);
      try {
        const ans1 = await request.own?.ask(
          {
            step: "denied-1",
            action: {
              kind: "tool",
              value: "propose_changes",
              server: "incarnamind_note",
              input: [{ name: "mindId", value: goodId }],
              ourTool: { tool: "propose_changes" },
            },
            suggested: [],
          },
          request.signal,
        );
        expect(ans1).toBe("deny");

        const ans2 = await request.own?.ask(
          {
            step: "refused-2",
            action: {
              kind: "tool",
              value: "propose_changes",
              server: "incarnamind_note",
              input: [{ name: "mindId", value: badId }],
              ourTool: { tool: "propose_changes" },
            },
            suggested: [],
          },
          request.signal,
        );
        expect(ans2).toBe("once");
        await mcp.callTool({
          name: "propose_changes",
          arguments: { mindId: badId, changes: [{ paragraph: "¶0+", text: "Bad" }] },
        });
        request.progress?.({
          kind: "own",
          id: "refused-2",
          state: "done",
          action: {
            kind: "tool",
            value: "propose_changes",
            server: "incarnamind_note",
            ourTool: { tool: "propose_changes" },
          },
        });
      } finally {
        await mcp.close();
      }
      return { kind: "finished", reply: "Done." };
    });

    try {
      goodId = env.note.id;
      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.setUpAgent({
        client: "goose",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const started = await env.core.askInNote({
        mindId: env.note.id,
        words: "Try both edits",
        pairingId: pairing.id,
      });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("expected started");

      const answerNext = async (seen: Set<string>, answer: "deny" | "once") => {
        let qId: string | undefined;
        await expect
          .poll(
            () => {
              const latest = [...env.turns]
                .reverse()
                .find((t) => t.turnId === started.turnId && t.questions.length > 0);
              qId = latest?.questions.find((q) => !seen.has(q.id))?.id;
              return qId;
            },
            { timeout: 5_000 },
          )
          .toBeTruthy();
        if (!qId) throw new Error("missing question");
        seen.add(qId);
        await env.core.answerInNote(started.conversationId, qId, answer);
      };

      const seen = new Set<string>();
      await answerNext(seen, "deny");
      await answerNext(seen, "once");

      await expect
        .poll(() => env.turns.some((t) => t.turnId === started.turnId && t.state !== "working"), {
          timeout: 5_000,
        })
        .toBe(true);
      const ended = env.turns.find((t) => t.turnId === started.turnId && t.state !== "working");
      const ownSteps = (ended?.steps ?? []).filter(
        (s): s is Extract<NoteStep, { kind: "own" }> => s.kind === "own",
      );
      expect(ownSteps).toHaveLength(2);
      expect(ownSteps[0]?.by).toBe("deny");
      expect(ownSteps[0]?.failed).toBeUndefined();
      expect(ownSteps[1]?.by).toBe("once");
      expect(ownSteps[1]?.failed).toBe(true);
    } finally {
      env.core.close();
    }
  });
});
