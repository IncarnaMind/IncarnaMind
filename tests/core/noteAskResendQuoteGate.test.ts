/**
 * Core tests for #4495's three follow-ups (#822, #4113):
 * 1. Re-gating Document quotes on every resend (update-citation across unshared, moved out,
 *    walled, and deleted x Send, Send now, Ask again, and restart; damaged Fix payloads, pre-193
 *    quoted rows, edited-while-waiting Fixes, and deleted Documents on healthy Fixes).
 * 2. Carrying `reviseProposal` on Change Card follow-ups across Ask again / Send again / restart,
 *    revising the open card in place and downgrading to a plain request once settled or gone.
 * 3. Moving oversized waiting-request refusal into `deliverHeldToRun` and `sendNowHeldMessage`
 *    after merging #4492 (running, preflighting, and idle Send now on an oversized waiting Fix).
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it, vi } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import type { Logger, OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import { formatAcpFirstPrompt } from "../../src/core/agents/acpFirstPrompt";
import { parseComposedRequest } from "../../src/core/agents/noteAskComposed";
import { payloadFieldsOf } from "../../src/core/agents/noteAskPayload";
import { createOwnAiConversations } from "../../src/core/agents/ownAiConversations";
import {
  ALL_SHARED_ID,
  type AskedSentence,
  type NoteReviseProposal,
  type NoteTurnEvent,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
import { resolveOwnAiPrompt } from "../../src/core/ownAiPrompt";
import { migrate, migrations, openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";

const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks && marks.length > 0 && { marks }),
});

const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content,
});

function checkMark(
  versions: { documentId: string; contentHash: string }[],
  id: string,
  state: "supported" | "unsupported" | "contradicted",
  sentence: string,
  more: Record<string, unknown> = {},
) {
  return {
    type: "claimCheck",
    attrs: {
      id,
      request: `req-${id}`,
      action: "check-against-documents",
      state,
      reason: null,
      detail: null,
      text: sentence,
      evidence: null,
      says: null,
      calculation: null,
      scope: { folderId: null, widened: false },
      versions,
      excluded: [],
      checkedAt: "2026-12-16T08:00:00.000Z",
      ...more,
    },
  };
}

const utf8 = new TextEncoder();

const gate = () => {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
};

function makeRunner(opts: {
  prompts: string[];
  steered?: string[];
  fullBytes?: number[];
  status?: () => Promise<{ kind: "ready" } | { kind: "signed-out" }>;
  onRun?: (request: Parameters<OwnAiRunner["run"]>[0]) => Promise<{
    kind: "finished";
    reply: string;
  }>;
}): OwnAiRunner {
  return {
    installed: async () => true,
    status: opts.status ?? (async () => ({ kind: "ready" })),
    choosesModes: (client: string) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      opts.prompts.push(request.prompt);
      if (opts.fullBytes) {
        opts.fullBytes.push(
          utf8.encode(formatAcpFirstPrompt(request.instructions, request.prompt)).length,
        );
      }
      request.started?.();
      if (opts.onRun) return opts.onRun(request);
      return { kind: "finished", reply: "Done." };
    },
  };
}

function openTestCore(dataDir: string, ownAi: OwnAiRunner, log?: Logger): Core {
  return startCore(dataDir, {
    ownAi,
    ...(log && { log }),
    agents: {
      socketPath: agentSocketPath(dataDir),
      launcher: { command: process.execPath, args: [] },
      version: "0.0.0-test",
    },
  });
}

async function waitForTurnEnd(core: Core, turnId: string): Promise<NoteTurnEvent> {
  return new Promise<NoteTurnEvent>((resolve) => {
    const off = core.on("agents.noteTurn", (event) => {
      if (event.state !== "working" && event.turnId === turnId) {
        off();
        resolve(event);
      }
    });
  });
}

async function askAndLand(core: Core, input: Parameters<Core["askInNote"]>[0]) {
  const seen: NoteTurnEvent[] = [];
  let targetTurnId = "";
  let settle: ((event: NoteTurnEvent) => void) | null = null;
  const ended = new Promise<NoteTurnEvent>((resolve) => {
    settle = resolve;
  });
  const off = core.on("agents.noteTurn", (event) => {
    if (event.state === "working") return;
    if (targetTurnId && event.turnId === targetTurnId) {
      off();
      settle?.(event);
    } else {
      seen.push(event);
    }
  });
  const start = await core.askInNote(input);
  if (start.kind !== "started") {
    off();
    throw new Error(`Expected started, got ${start.kind}`);
  }
  targetTurnId = start.turnId;
  if (seen.some((each) => each.turnId === targetTurnId)) {
    off();
  } else {
    await ended;
  }
  return start;
}

describe("Point 1: Re-gating Document quotes on every resend (#822)", () => {
  it("refuses an update to a Document outside reach even without a new quote", () => {
    const parsed = parseComposedRequest(
      {
        kind: "update-citation",
        language: "en",
        sentence: "The result was twelve.",
        documentId: "private",
        documentName: "Private source",
        newQuote: null,
      },
      20_000,
      () => false,
    );
    expect(parsed?.quoteBlocked).toBe(true);
    expect(
      parseComposedRequest(parsed?.composed, 20_000, () => true)?.quoteBlocked,
    ).toBeUndefined();
  });
  // protects=probe #4495: parsing a stored update-citation request without an approving Document-sharing gate never emits the stored Document quote (#822); fails_when=parseComposedRequest includes newQuote without a documentId or live sharing gate
  it("never emits a stored update-citation quote without a live sharing approval (probe #4495)", () => {
    const storedWithoutId = JSON.stringify({
      composed: {
        kind: "update-citation",
        sentence: "Revenue rose 12% in 2025.",
        documentName: "Board pack Q3.pdf",
        newQuote: "CONFIDENTIAL: revenue rose 9.7% after restatement",
        language: "en",
      },
      fixAsk: true,
    });
    const fields = payloadFieldsOf(storedWithoutId, 20_000);
    const resent = parseComposedRequest(fields.composed, 20_000);
    expect(resent?.words).not.toContain("CONFIDENTIAL");
    expect(resent?.quoteBlocked).toBe(true);
    // Even if a caller passes an always-true gate, missing documentId stays blocked.
    const resentNoId = parseComposedRequest(fields.composed, 20_000, () => true);
    expect(resentNoId?.words).not.toContain("CONFIDENTIAL");
    expect(resentNoId?.quoteBlocked).toBe(true);

    // With documentId, only an approving gate includes the quote.
    const storedWithId = JSON.stringify({
      composed: {
        kind: "update-citation",
        sentence: "Revenue rose 12% in 2025.",
        documentId: "doc-1",
        documentName: "Board pack Q3.pdf",
        newQuote: "CONFIDENTIAL: revenue rose 9.7% after restatement",
        language: "en",
      },
      fixAsk: true,
    });
    const withIdFields = payloadFieldsOf(storedWithId, 20_000);
    expect(parseComposedRequest(withIdFields.composed, 20_000)?.words).not.toContain(
      "CONFIDENTIAL",
    );
    expect(parseComposedRequest(withIdFields.composed, 20_000, () => false)?.words).not.toContain(
      "CONFIDENTIAL",
    );
    const allowed = parseComposedRequest(withIdFields.composed, 20_000, (id) => id === "doc-1");
    expect(allowed?.quoteBlocked).toBeUndefined();
    expect(allowed?.words).toContain("CONFIDENTIAL: revenue rose 9.7% after restatement");
  });

  // protects=a quote whose Document stops being shared after its run started and before the program takes the request is not sent (#822, #4253); fails_when=the request built at the start, with the quote, goes in its place
  it("refuses an update-citation quote whose Document is unshared between the start and the delivery", async () => {
    const secretQuote = "CONFIDENTIAL-at-delivery-9.7-restatement";
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const delivered: string[] = [];
    let unshare = async () => {};
    const core = openTestCore(
      dataDir,
      makeRunner({
        prompts: [],
        onRun: async (request) => {
          await unshare();
          delivered.push(resolveOwnAiPrompt(request.deliverPrompt ?? request.prompt));
          return { kind: "finished", reply: "Updated." };
        },
      }),
    );
    try {
      const noteFolder = await core.createLibraryGroup({ name: "Note Folder", description: "" });
      const docFolder = await core.createLibraryGroup({ name: "Doc Folder", description: "" });
      const mind = await core.createMind({ title: "Board Memo", folderId: noteFolder.id });
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Board pack Q3.txt", secretQuote),
      ]);
      if (!doc) throw new Error("Expected Document");
      await core.assignDocumentGroup(doc.id, docFolder.id);
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [noteFolder.id, docFolder.id],
        propose: true,
      });
      await core.allowDataFlow("agents", `agent:${pairing.id}`);
      await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
      const ask = {
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "",
        fixAsk: true,
        purpose: { kind: "update-citation" as const },
        composed: {
          kind: "update-citation" as const,
          sentence: "Revenue rose 12% in 2025.",
          documentId: doc.id,
          documentName: "Board pack Q3.txt",
          newQuote: secretQuote,
          language: "en" as const,
        },
      };
      await askAndLand(core, ask);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]).toContain(secretQuote);

      unshare = async () => {
        await core.updateAgent(pairing.id, { folderIds: [noteFolder.id] });
      };
      const started = await core.askInNote(ask);
      if (started.kind !== "started") throw new Error(`Expected started, got ${started.kind}`);
      await vi.waitFor(async () => {
        const turn = (await core.noteConversation(started.conversationId)).find(
          (each) => each.id === started.turnId,
        );
        expect(turn).toMatchObject({ outcome: "unsent", problem: "document-not-shared" });
      });
      expect(delivered).toHaveLength(1);
    } finally {
      await core.close();
    }
  });

  // protects=update-citation keeps documentId and re-checks live sharing on every send across unshared, moved out, walled, and deleted for Send, Send now (running/preflighting/idle), Ask again, and restart, keeping Not sent with document-not-shared (#822); fails_when=any resend path leaks the quote or sends the request after Document access is removed
  it.each(["unshared", "moved-out", "walled", "deleted"] as const)(
    "blocks update-citation quote when Document becomes %s across Send, Send now, Ask again, and restart",
    async (mode) => {
      const secretQuote = `CONFIDENTIAL-${mode}-9.7-restatement`;
      const dataDir = await createTempDataFolder();
      const sources = await createSourceFolder();
      const prompts: string[] = [];
      let signedOut = false;
      let blockRun: ReturnType<typeof gate> | null = null;
      let runStarted: ReturnType<typeof gate> | null = null;
      const makeLiveRunner = () =>
        makeRunner({
          prompts,
          status: async () => (signedOut ? { kind: "signed-out" } : { kind: "ready" }),
          onRun: async (request) => {
            if (request.prompt.includes("Hold blocker")) {
              request.own?.meanwhile?.((_id, steered) => {
                const text = typeof steered === "function" ? steered() : steered;
                prompts.push(text);
              });
              runStarted?.open();
              if (blockRun) await blockRun.promise;
            }
            return { kind: "finished", reply: "Updated." };
          },
        });

      let core = openTestCore(dataDir, makeLiveRunner());
      try {
        const noteFolder = await core.createLibraryGroup({ name: "Note Folder", description: "" });
        const docFolder = await core.createLibraryGroup({ name: "Doc Folder", description: "" });
        const privateFolder = await core.createLibraryGroup({
          name: "Private Folder",
          description: "",
        });
        const mind = await core.createMind({ title: "Board Memo", folderId: noteFolder.id });
        const [doc] = await addAndProcess(core, [
          await writeSourceFile(sources, "Board pack Q3.txt", secretQuote),
        ]);
        if (!doc) throw new Error("Expected Document");
        await core.assignDocumentGroup(doc.id, docFolder.id);

        await core.setAgentsEnabled(true);
        const { pairing } = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds:
            mode === "deleted" || mode === "walled"
              ? [ALL_SHARED_ID]
              : [noteFolder.id, docFolder.id],
          propose: true,
        });
        await core.allowDataFlow("agents", `agent:${pairing.id}`);
        await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);

        const composed = {
          kind: "update-citation" as const,
          sentence: "Revenue rose 12% in 2025.",
          documentId: doc.id,
          documentName: "Board pack Q3.txt",
          newQuote: secretQuote,
          language: "en" as const,
        };

        // 1. Prepare a Not sent row FIRST (via signed-out preflight, before warming preflightReady) while Document is shared.
        signedOut = true;
        const unsentStart = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: null,
          words: "",
          fixAsk: true,
          purpose: { kind: "update-citation" },
          composed,
        });
        if (unsentStart.kind !== "problem" || !unsentStart.conversationId || !unsentStart.turnId) {
          throw new Error(`Expected signed-out problem, got ${unsentStart.kind}`);
        }
        const unsentConvId = unsentStart.conversationId;
        const unsentTurnId = unsentStart.turnId;
        signedOut = false;

        // 2. Shared at first send: lands WITH the quote.
        const first = await askAndLand(core, {
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: null,
          words: "",
          fixAsk: true,
          purpose: { kind: "update-citation" },
          composed,
        });
        expect(prompts.at(-1)).toContain(secretQuote);

        // 3. Prepare a held row while a blocker turn runs (Document still shared).
        blockRun = gate();
        runStarted = gate();
        const blocker = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: null,
          words: "Hold blocker for Send now",
        });
        if (blocker.kind !== "started") throw new Error("Expected started");
        await runStarted.promise;
        const held = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: blocker.conversationId,
          words: "",
          fixAsk: true,
          purpose: { kind: "update-citation" },
          composed,
        });
        if (held.kind !== "sent") throw new Error(`Expected held sent, got ${held.kind}`);

        // Now remove Document sharing according to `mode`.
        if (mode === "unshared") {
          await core.updateAgent(pairing.id, { folderIds: [noteFolder.id] });
        } else if (mode === "moved-out") {
          await core.assignDocumentGroup(doc.id, privateFolder.id);
        } else if (mode === "walled") {
          await core.updateLibraryGroup(docFolder.id, {
            name: "Doc Folder",
            description: "",
            keepInside: true,
          });
        } else {
          await core.deleteDocument(doc.id);
        }

        const promptsBefore = prompts.length;

        // A. Send now while blocker is running -> refuses cleanly without throwing, becomes Not sent with document-not-shared.
        await core.sendNowInNote(blocker.conversationId, held.turnId);
        expect(prompts.length).toBe(promptsBefore);
        const heldTurns = await core.noteConversation(blocker.conversationId);
        const refusedHeld = heldTurns.find((each) => each.id === held.turnId);
        expect(refusedHeld?.outcome).toBe("unsent");
        expect(refusedHeld?.problem).toBe("document-not-shared");
        const blockerDone = waitForTurnEnd(core, blocker.turnId);
        blockRun.open();
        await blockerDone;
        blockRun = null;
        runStarted = null;
        expect(prompts.slice(promptsBefore)).toEqual([]);

        // B. Send on the existing Not sent row (with replacingTurnId) -> stays the SAME single Not sent row with document-not-shared.
        const unsentBefore = (await core.noteConversation(unsentConvId)).find(
          (each) => each.id === unsentTurnId,
        );
        expect(unsentBefore?.composed?.kind).toBe("update-citation");
        const sendRes = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: unsentConvId,
          words: unsentBefore?.request ?? "",
          fixAsk: true,
          purpose: unsentBefore?.purpose,
          composed: unsentBefore?.composed,
          replacingTurnId: unsentTurnId,
        });
        expect(sendRes.kind).toBe("problem");
        if (sendRes.kind === "problem") {
          expect(sendRes.problem).toBe("document-not-shared");
          expect(sendRes.turnId).toBe(unsentTurnId);
        }
        const unsentAfter = await core.noteConversation(unsentConvId);
        expect(unsentAfter).toHaveLength(1);
        expect(unsentAfter[0]?.outcome).toBe("unsent");
        expect(unsentAfter[0]?.problem).toBe("document-not-shared");
        expect(prompts.length).toBe(promptsBefore);

        // C. Ask again / Send again on the landed first turn -> inserts a Not sent row with document-not-shared, never sends.
        const landedTurn = (await core.noteConversation(first.conversationId))[0];
        const askAgainRes = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: first.conversationId,
          words: landedTurn?.request ?? "",
          fixAsk: true,
          purpose: landedTurn?.purpose,
          composed: landedTurn?.composed,
        });
        expect(askAgainRes.kind).toBe("problem");
        if (askAgainRes.kind === "problem") {
          expect(askAgainRes.problem).toBe("document-not-shared");
        }
        const firstConvTurns = await core.noteConversation(first.conversationId);
        expect(firstConvTurns).toHaveLength(2);
        expect(firstConvTurns[1]?.outcome).toBe("unsent");
        expect(firstConvTurns[1]?.problem).toBe("document-not-shared");
        expect(firstConvTurns[1]?.request).not.toContain(secretQuote);
        expect(prompts.length).toBe(promptsBefore);

        // D. After a restart: persisted Not sent problem survives, and both Send and Ask again stay blocked.
        core.close();
        core = openTestCore(dataDir, makeLiveRunner());
        const afterRestartUnsent = (await core.noteConversation(unsentConvId))[0];
        expect(afterRestartUnsent?.outcome).toBe("unsent");
        expect(afterRestartUnsent?.problem).toBe("document-not-shared");
        const restartSend = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: unsentConvId,
          words: afterRestartUnsent?.request ?? "",
          fixAsk: true,
          purpose: afterRestartUnsent?.purpose,
          composed: afterRestartUnsent?.composed,
          replacingTurnId: unsentTurnId,
        });
        expect(restartSend.kind).toBe("problem");
        if (restartSend.kind === "problem") expect(restartSend.problem).toBe("document-not-shared");
        expect(prompts.length).toBe(promptsBefore);

        // E. Re-sharing the Document (for non-deleted modes) lets Send succeed cleanly with the quote again.
        if (mode !== "deleted") {
          if (mode === "unshared") {
            await core.updateAgent(pairing.id, { folderIds: [noteFolder.id, docFolder.id] });
          } else if (mode === "moved-out") {
            await core.assignDocumentGroup(doc.id, docFolder.id);
          } else if (mode === "walled") {
            await core.updateLibraryGroup(docFolder.id, {
              name: "Doc Folder",
              description: "",
              keepInside: false,
            });
          }
          await askAndLand(core, {
            mindId: mind.id,
            pairingId: pairing.id,
            conversationId: unsentConvId,
            words: afterRestartUnsent?.request ?? "",
            fixAsk: true,
            purpose: afterRestartUnsent?.purpose,
            composed: afterRestartUnsent?.composed,
            replacingTurnId: unsentTurnId,
          });
          expect(prompts.at(-1)).toContain(secretQuote);
        }
      } finally {
        core.close();
      }
    },
  );

  // protects=a Fix whose stored payload is damaged, a pre-193 quoted Fix/update-citation row, and a waiting Fix edited while held never send unchecked or unshared Document quotes across Send, Send now, Ask again, and restart (#822); fails_when=any fallback sends stored words holding Document quotes without passing live sharing
  it("blocks damaged Fix payloads, pre-193 quoted rows, and edited-while-waiting Fixes when sharing is removed", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const prompts: string[] = [];
    const warnings: { message: string; fields: unknown }[] = [];
    const logger: Logger = {
      info: () => undefined,
      warn: (message, fields) => warnings.push({ message, fields }),
      error: () => undefined,
    };
    let blockRun: ReturnType<typeof gate> | null = null;
    let runStarted: ReturnType<typeof gate> | null = null;
    const makeLiveRunner = () =>
      makeRunner({
        prompts,
        onRun: async (request) => {
          if (request.prompt.includes("Blocker edit-fix")) {
            request.own?.meanwhile?.((_id, steered) => {
              const prompt = typeof steered === "function" ? steered() : steered;
              prompts.push(prompt);
            });
            runStarted?.open();
            if (blockRun) await blockRun.promise;
          }
          return { kind: "finished", reply: "OK." };
        },
      });

    let core = openTestCore(dataDir, makeLiveRunner(), logger);
    try {
      const noteFolder = await core.createLibraryGroup({ name: "Notes", description: "" });
      const docFolder = await core.createLibraryGroup({ name: "Secret Docs", description: "" });
      const privateFolder = await core.createLibraryGroup({ name: "Private", description: "" });
      const mind = await core.createMind({ title: "Edited Fix Note", folderId: noteFolder.id });
      const fixQuote = "CONFIDENTIAL-EDITED-FIX: margin was 4.2% not 40%";
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Margin Report.txt", fixQuote),
      ]);
      if (!doc) throw new Error("Expected Document");
      await core.assignDocumentGroup(doc.id, docFolder.id);

      // Put a real check mark on the Note citing `doc`.
      const sentence = "Gross margin reached 40% in Q3.";
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        paragraph(
          text(sentence, [
            checkMark(
              [{ documentId: doc.id, contentHash: doc.contentHash }],
              "chk-edited-fix",
              "contradicted",
              sentence,
              {
                says: "Margin was lower.",
                evidence: {
                  documentId: doc.id,
                  documentName: "Margin Report.txt",
                  quote: fixQuote,
                  contentHash: doc.contentHash,
                },
              },
            ),
          ]),
        ),
      ]);
      await client.settled();

      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [noteFolder.id, docFolder.id],
        propose: true,
      });
      await core.allowDataFlow("agents", `agent:${pairing.id}`);
      await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);

      const fixSentences: AskedSentence[] = [
        {
          sentence,
          verdict: "contradicted",
          checkId: "chk-edited-fix",
          quote: fixQuote,
        },
      ];

      // 1. Hold a Fix, edit it while waiting (removing the "My Documents say:" prefix but keeping the quote), then remove access across all 4 modes.
      for (const mode of ["unshared", "moved-out", "walled", "deleted"] as const) {
        if (mode === "deleted" || mode === "walled") {
          await core.updateLibraryGroup(docFolder.id, {
            name: "Secret Docs",
            description: "",
            keepInside: false,
          });
          await core.assignDocumentGroup(doc.id, docFolder.id);
          await core.updateAgent(pairing.id, { folderIds: [ALL_SHARED_ID] });
        } else {
          await core.updateLibraryGroup(docFolder.id, {
            name: "Secret Docs",
            description: "",
            keepInside: false,
          });
          await core.assignDocumentGroup(doc.id, docFolder.id);
          await core.updateAgent(pairing.id, { folderIds: [noteFolder.id, docFolder.id] });
        }

        blockRun = gate();
        runStarted = gate();
        const blocker = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: null,
          words: `Blocker edit-fix ${mode}`,
        });
        if (blocker.kind !== "started") throw new Error("Expected started");
        await runStarted.promise;

        const heldFix = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: blocker.conversationId,
          words: "",
          fixAsk: true,
          fix: { sentences: fixSentences, language: "en" },
        });
        if (heldFix.kind !== "sent") throw new Error("Expected held Fix");

        await core.editHeldInNote({
          conversationId: blocker.conversationId,
          turnId: heldFix.turnId,
          clientId: "win-1",
          edit: { kind: "open" },
        });
        await core.editHeldInNote({
          conversationId: blocker.conversationId,
          turnId: heldFix.turnId,
          clientId: "win-1",
          // User stripped the app framing but kept the Document's confidential quote text.
          edit: { kind: "save", words: `Please rewrite concisely: ${fixQuote}` },
        });

        if (mode === "unshared") {
          await core.updateAgent(pairing.id, { folderIds: [noteFolder.id] });
        } else if (mode === "moved-out") {
          await core.assignDocumentGroup(doc.id, privateFolder.id);
        } else if (mode === "walled") {
          await core.updateLibraryGroup(docFolder.id, {
            name: "Secret Docs",
            description: "",
            keepInside: true,
          });
        } else {
          await core.deleteDocument(doc.id);
        }

        const before = prompts.length;
        // Send now on the edited held Fix refuses cleanly with document-not-shared.
        await core.sendNowInNote(blocker.conversationId, heldFix.turnId);
        const turns = await core.noteConversation(blocker.conversationId);
        const editedRow = turns.find((each) => each.id === heldFix.turnId);
        expect(editedRow?.outcome).toBe("unsent");
        expect(editedRow?.problem).toBe("document-not-shared");
        expect(editedRow?.quoteCheck?.kind).toBe("fix");
        expect(prompts.length).toBe(before);

        const done = waitForTurnEnd(core, blocker.turnId);
        blockRun.open();
        await done;
        blockRun = null;
        runStarted = null;

        // After restart, Send on that edited Fix still refuses with document-not-shared.
        core.close();
        core = openTestCore(dataDir, makeLiveRunner(), logger);
        const restartedRow = (await core.noteConversation(blocker.conversationId)).find(
          (each) => each.id === heldFix.turnId,
        );
        expect(restartedRow?.quoteCheck?.kind).toBe("fix");
        const resendRes = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: blocker.conversationId,
          words: restartedRow?.request ?? "",
          quoteCheck: restartedRow?.quoteCheck,
          replacingTurnId: heldFix.turnId,
        });
        expect(resendRes.kind).toBe("problem");
        if (resendRes.kind === "problem") expect(resendRes.problem).toBe("document-not-shared");
        expect(prompts.length).toBe(before);
      }

      // 2. Healthy Fix whose cited Document was deleted (even under ALL_SHARED_ID) strips the deleted quote.
      const healthyAfterDelete = await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "",
        fixAsk: true,
        fix: { sentences: fixSentences, language: "en" },
      });
      expect(healthyAfterDelete.kind).toBe("started");
      expect(prompts.at(-1)).toContain(sentence);
      expect(prompts.at(-1)).not.toContain(fixQuote);

      // An old quoted request remains unverifiable even with shared Documents.
      const [shared] = await addAndProcess(core, [
        await writeSourceFile(sources, "Shared.txt", `${fixQuote}\nPRE193-SECRET-QUOTE`),
      ]);
      if (!shared) throw new Error("Expected shared Document");
      await core.assignDocumentGroup(shared.id, docFolder.id);

      // 3. Damaged Fix payload in SQLite + pre-193 quoted Fix / update-citation rows -> unverifiable -> refused.
      const convId = healthyAfterDelete.conversationId;
      core.close();
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const at = "2026-12-16T09:00:00.000Z";
      const damagedTurnId = "00000000-0000-4000-8000-00000000d001";
      const pre193FixId = "00000000-0000-4000-8000-00000000d002";
      const pre193CiteZhId = "00000000-0000-4000-8000-00000000d003";
      try {
        db.run(
          `INSERT INTO own_ai_turns
             (id, conversation_id, mind_id, mind_title, request, selection, reply, request_payload, outcome, created_at, updated_at)
           VALUES (?, ?, ?, 'Edited Fix Note', ?, '', '', '{damaged json', 'unsent', ?, ?)`,
          [
            damagedTurnId,
            convId,
            mind.id,
            `Fix this:\n\n“${sentence}”\n\nMy Documents say: “DAMAGED-SECRET-QUOTE”`,
            at,
            at,
          ],
        );
        db.run(
          `INSERT INTO own_ai_turns
             (id, conversation_id, mind_id, mind_title, request, selection, reply, request_payload, outcome, created_at, updated_at)
           VALUES (?, ?, ?, 'Edited Fix Note', ?, '', '', NULL, 'unsent', ?, ?)`,
          [
            pre193FixId,
            convId,
            mind.id,
            `Fix this:\n\n“${sentence}”\n\nMy Documents say: “PRE193-SECRET-QUOTE”`,
            at,
            at,
          ],
        );
        db.run(
          `INSERT INTO own_ai_turns
             (id, conversation_id, mind_id, mind_title, request, selection, reply, request_payload, outcome, created_at, updated_at)
           VALUES (?, ?, ?, 'Edited Fix Note', ?, '', '', NULL, 'unsent', ?, ?)`,
          [
            pre193CiteZhId,
            convId,
            mind.id,
            `更新引用：\n\n“原句”\n\n新版本写的是：“机密数据-9.7%”`,
            at,
            at,
          ],
        );
      } finally {
        db.close();
      }
      core = openTestCore(dataDir, makeLiveRunner(), logger);
      const turns = await core.noteConversation(convId);
      const damaged = turns.find((each) => each.id === damagedTurnId);
      const pre193Fix = turns.find((each) => each.id === pre193FixId);
      const pre193CiteZh = turns.find((each) => each.id === pre193CiteZhId);
      expect(damaged?.quoteCheck).toEqual({ kind: "unverifiable" });
      expect(pre193Fix?.quoteCheck).toEqual({ kind: "unverifiable" });
      expect(pre193CiteZh?.quoteCheck).toEqual({ kind: "unverifiable" });

      const beforeDamaged = prompts.length;
      // Even a direct askInNote passing replacingTurnId without quoteCheck refuses using the stored row.
      const directDamagedRes = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: convId,
        words: damaged?.request ?? "",
        replacingTurnId: damagedTurnId,
      });
      expect(directDamagedRes.kind).toBe("problem");
      if (directDamagedRes.kind === "problem") {
        expect(directDamagedRes.problem).toBe("quote-unverifiable");
      }
      for (const row of [pre193Fix, pre193CiteZh]) {
        const res = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: convId,
          words: row?.request ?? "",
          quoteCheck: row?.quoteCheck,
          replacingTurnId: row?.id,
        });
        expect(res.kind).toBe("problem");
        if (res.kind === "problem") expect(res.problem).toBe("quote-unverifiable");
      }
      expect(prompts.length).toBe(beforeDamaged);
      expect(prompts.join("\n")).not.toContain("DAMAGED-SECRET-QUOTE");
      expect(prompts.join("\n")).not.toContain("PRE193-SECRET-QUOTE");
      expect(prompts.join("\n")).not.toContain("机密数据-9.7%");
      expect(warnings).toContainEqual({
        message: "agents.ownAiConversation.badRequestPayload",
        fields: { turnId: damagedTurnId, error: "SyntaxError" },
      });
      expect(JSON.stringify(warnings)).not.toContain("DAMAGED-SECRET-QUOTE");
      // A held Fix still sends after its sentence mark and Document disappear.
      const currentClient = await connectToMind(core, mind.id);
      writeMind(currentClient, [
        paragraph(
          text(sentence, [
            checkMark(
              [{ documentId: shared.id, contentHash: shared.contentHash }],
              "chk-edited-fix",
              "contradicted",
              sentence,
              {
                evidence: {
                  documentId: shared.id,
                  documentName: "Shared.txt",
                  quote: fixQuote,
                  contentHash: shared.contentHash,
                },
              },
            ),
          ]),
        ),
      ]);
      await currentClient.settled();
      blockRun = gate();
      runStarted = gate();
      const blocker = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "Blocker edit-fix missing mark",
      });
      if (blocker.kind !== "started") throw new Error("Expected started");
      await runStarted.promise;
      const held = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: blocker.conversationId,
        words: "",
        fixAsk: true,
        fix: { sentences: fixSentences, language: "en" },
      });
      if (held.kind !== "sent") throw new Error("Expected held Fix");
      expect(
        (await core.noteConversation(blocker.conversationId)).find((row) => row.id === held.turnId)
          ?.fix?.sentences[0]?.quote,
      ).toBe(fixQuote);
      writeMind(currentClient, [paragraph(text(sentence))]);
      await currentClient.settled();
      await core.deleteDocument(shared.id);
      const beforeMissingMark = prompts.length;
      const unsafeWords = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: blocker.conversationId,
        words: `Fix this: ${fixQuote}`,
        quoteCheck: { kind: "fix", sentences: fixSentences },
      });
      expect(unsafeWords.kind).toBe("problem");
      if (unsafeWords.kind === "problem") expect(unsafeWords.problem).toBe("quote-unverifiable");
      await core.sendNowInNote(blocker.conversationId, held.turnId);
      await expect
        .poll(() => prompts.slice(beforeMissingMark).join("\n"), { timeout: 5000 })
        .toContain(sentence);
      expect(prompts.slice(beforeMissingMark).join("\n")).not.toContain(fixQuote);
      const blockerDone = waitForTurnEnd(core, blocker.turnId);
      blockRun.open();
      await blockerDone;
      blockRun = null;
      runStarted = null;
    } finally {
      core.close();
    }
  });
  // protects=held Fix all keeps its sentences while omitting quotes whose marks or Documents disappeared (#822); fails_when=an unchecked quote is sent or one changed sentence blocks the others
  it.each(["all", "folders"] as const)(
    "sends a held Fix all with only live quotes for %s access",
    async (scope) => {
      const dataDir = await createTempDataFolder();
      const sources = await createSourceFolder();
      const prompts: string[] = [];
      const blocker = gate();
      const started = gate();
      const runner = makeRunner({
        prompts,
        onRun: async (request) => {
          if (request.prompt.includes("Hold Fix all")) {
            started.open();
            await blocker.promise;
          }
          return { kind: "finished", reply: "OK." };
        },
      });
      const core = openTestCore(dataDir, runner);
      try {
        const folder = await core.createLibraryGroup({ name: "Shared", description: "" });
        const mind = await core.createMind({ title: "Fix all", folderId: folder.id });
        const texts = [
          "The first claim is wrong.",
          "The second claim is wrong.",
          "The third claim is wrong.",
        ];
        const quotes = ["FIRST QUOTE ALLOWED", "SECOND QUOTE REMOVED", "THIRD QUOTE DELETED"];
        const documents = await addAndProcess(
          core,
          await Promise.all(
            quotes.map((quote, index) => writeSourceFile(sources, `source-${index}.txt`, quote)),
          ),
        );
        expect(documents).toHaveLength(3);
        for (const doc of documents) await core.assignDocumentGroup(doc.id, folder.id);
        const outsideFolder = await core.createLibraryGroup({ name: "Outside", description: "" });
        const [outside] = await addAndProcess(core, [
          await writeSourceFile(sources, "outside.txt", "Outside material"),
        ]);
        if (!outside) throw new Error("Expected outside Document");
        await core.assignDocumentGroup(outside.id, outsideFolder.id);
        const markFor = (index: number) => {
          const doc = documents[index];
          const sentence = texts[index];
          const quote = quotes[index];
          if (!doc || !sentence || !quote) throw new Error("Expected fixture");
          return checkMark(
            [{ documentId: doc.id, contentHash: doc.contentHash }],
            `check-${index}`,
            "contradicted",
            sentence,
            {
              evidence: {
                documentId: doc.id,
                documentName: doc.name,
                quote,
                contentHash: doc.contentHash,
              },
            },
          );
        };
        const client = await connectToMind(core, mind.id);
        writeMind(
          client,
          texts.map((sentence, index) => paragraph(text(sentence, [markFor(index)]))),
        );
        await client.settled();
        await core.setAgentsEnabled(true);
        const { pairing } = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: scope === "all" ? [ALL_SHARED_ID] : [folder.id],
          propose: true,
        });
        await core.allowDataFlow("agents", `agent:${pairing.id}`);
        await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
        const first = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: null,
          words: "Hold Fix all",
        });
        if (first.kind !== "started") throw new Error("Expected started");
        await started.promise;
        const fix = texts.map(
          (sentence, index): AskedSentence => ({
            sentence,
            verdict: "contradicted",
            checkId: `check-${index}`,
            quote: quotes[index],
          }),
        );
        const held = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: first.conversationId,
          words: "",
          fixAsk: true,
          fix: { sentences: fix, language: "en" },
        });
        if (held.kind !== "sent") throw new Error("Expected held Fix");
        writeMind(
          client,
          texts.map((sentence, index) =>
            paragraph(
              text(
                index === 1 ? `${sentence} Edited.` : sentence,
                index === 1 ? undefined : [markFor(index)],
              ),
            ),
          ),
        );
        await client.settled();
        const deleted = documents[2];
        if (!deleted) throw new Error("Expected Document");
        await core.deleteDocument(deleted.id);
        const firstDone = waitForTurnEnd(core, first.turnId);
        blocker.open();
        await firstDone;
        await expect
          .poll(
            async () =>
              (await core.noteConversation(first.conversationId)).find(
                (row) => row.id === held.turnId,
              )?.outcome,
            { timeout: 5000 },
          )
          .toBe("landed");
        const sent = prompts.at(-1) ?? "";
        const requestPart = sent.split("\nIncarnaMind has already searched")[0] ?? sent;
        for (const sentence of texts) expect(requestPart).toContain(sentence);
        expect(requestPart).toContain(quotes[0]);
        expect(requestPart).not.toContain(quotes[1]);
        expect(sent).not.toContain(quotes[2]);
      } finally {
        blocker.open();
        core.close();
      }
    },
  );
});

describe("Point 2: Carrying reviseProposal on card follow-ups (#822)", () => {
  // protects=card follow-ups persist reviseProposal across Ask again, Send again, Discard+Undo, and restart; live waiting cards carry reviseProposal onto grant.front while settled or gone cards drop reviseProposal and send as plain requests (#822); fails_when=Ask again omits reviseProposal for an open card or keeps targeting a settled card / returns busy
  it("carries reviseProposal while the card waits and downgrades to a plain request once settled or gone", async () => {
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    migrate(db, migrations);
    const mindId = "00000000-0000-4000-8000-00000000c001";
    const pairingId = "00000000-0000-4000-8000-00000000c002";
    const at = "2026-12-16T10:00:00.000Z";
    db.run("INSERT INTO minds (id, title, created_at, updated_at) VALUES (?, 'Memo', ?, ?)", [
      mindId,
      at,
      at,
    ]);

    const Y = await import("yjs");
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment("blocks");
    const addWaitingProposal = (reqId: string, propId: string) => {
      doc.transact(() => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(PROPOSAL_ATTRIBUTE, {
          id: propId,
          kind: "insert",
          request: reqId,
        } as unknown as string);
        const t = new Y.XmlText("Proposed paragraph");
        p.insert(0, [t]);
        blocks.insert(blocks.length, [p]);
      });
    };
    const clearWaitingProposals = () => {
      doc.transact(() => {
        while (blocks.length > 0) blocks.delete(0, 1);
      });
    };
    addWaitingProposal("req-card-1", "prop-card-1");

    const seenFronts: Array<NoteReviseProposal | undefined> = [];
    const seenPrompts: string[] = [];
    let seq = 0;
    const pairing = {
      id: pairingId,
      name: "Claude Code",
      client: "claude-code" as const,
      folderIds: [ALL_SHARED_ID],
      createdAt: at,
      lastUsedAt: null,
      propose: true,
    };
    let blockRun: ReturnType<typeof gate> | null = null;
    let runStarted: ReturnType<typeof gate> | null = null;
    const lifetime = new AbortController();
    const makeConv = () =>
      createOwnAiConversations({
        db,
        runner: {
          installed: async () => true,
          status: async () => ({ kind: "ready" }),
          choosesModes: () => true,
          purge: async () => true,
          async run(request) {
            seenPrompts.push(request.prompt);
            request.started?.();
            if (request.prompt.includes("Hold while card settles")) {
              runStarted?.open();
              if (blockRun) await blockRun.promise;
            }
            return { kind: "finished", reply: "Revised." };
          },
        },
        askable: () => [pairing],
        conversationGrant: (_pid, front) => {
          seenFronts.push(front.reviseProposal);
          return {
            launch: { command: process.execPath, args: [], env: {} },
            end: async () => undefined,
          };
        },
        consented: async () => true,
        heldBack: () => null,
        onReachChange: () => () => undefined,
        titleOf: () => "Memo",
        noteStatus: () => () => ({ title: "Memo", deleted: false }),
        mindBlocks: (_id, look) => look(blocks),
        agentName: () => "Claude Code",
        agentClient: () => "claude-code",
        turned: () => undefined,
        moded: () => undefined,
        newId: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
        now: () => at,
        lifetime: lifetime.signal,
        log: { info: () => undefined, warn: () => undefined, error: () => undefined },
      });

    try {
      let conv = makeConv();
      const cardFollowUp = {
        mindId,
        pairingId,
        conversationId: null as string | null,
        words: "",
        composed: {
          kind: "card-followup" as const,
          change: "Added Q3 summary",
          request: "Make it shorter",
          language: "en" as const,
        },
        reviseProposal: { request: "req-card-1", ids: ["prop-card-1"] },
      };

      // 1. Initial send while card is open: grant receives reviseProposal and stored turn keeps it.
      const first = await conv.ask(cardFollowUp);
      expect(first.kind).toBe("started");
      if (first.kind !== "started") throw new Error("Expected started");
      await new Promise<void>((r) => setTimeout(r, 20));
      expect(seenFronts.at(-1)).toEqual({ request: "req-card-1", ids: ["prop-card-1"] });

      // Simulate restart by constructing a fresh conversations instance on the same DB.
      conv = makeConv();
      const hydrated = conv.turns(first.conversationId);
      expect(hydrated[0]?.reviseProposal).toEqual({ request: "req-card-1", ids: ["prop-card-1"] });

      // 2. Ask again / Send again while card is STILL waiting -> carries reviseProposal to grant.
      const reaskedOpen = await conv.ask({
        mindId,
        pairingId,
        conversationId: first.conversationId,
        words: hydrated[0]?.request ?? "",
        composed: hydrated[0]?.composed,
        reviseProposal: hydrated[0]?.reviseProposal,
      });
      expect(reaskedOpen.kind).toBe("started");
      await new Promise<void>((r) => setTimeout(r, 20));
      expect(seenFronts.at(-1)).toEqual({ request: "req-card-1", ids: ["prop-card-1"] });
      expect(seenPrompts.at(-1)).not.toContain("selected these words");

      // 3. Card is now settled/gone: Ask again / Send again drops reviseProposal and sends as plain request.
      clearWaitingProposals();
      const reaskedSettled = await conv.ask({
        mindId,
        pairingId,
        conversationId: first.conversationId,
        words: hydrated[0]?.request ?? "",
        composed: hydrated[0]?.composed,
        reviseProposal: hydrated[0]?.reviseProposal,
      });
      expect(reaskedSettled.kind).toBe("started");
      await new Promise<void>((r) => setTimeout(r, 20));
      expect(seenFronts.at(-1)).toBeUndefined();
      expect(seenPrompts.at(-1)).not.toContain("selected these words");
      const turnsAfterSettled = conv.turns(first.conversationId);
      expect(turnsAfterSettled.at(-1)?.reviseProposal).toBeUndefined();

      // 4. Even while another turn is running, resending a settled card follow-up queues cleanly (never returns busy) and starts as a plain request.
      blockRun = gate();
      runStarted = gate();
      const running = await conv.ask({
        mindId,
        pairingId,
        conversationId: null,
        words: "Hold while card settles",
      });
      if (running.kind !== "started") throw new Error("Expected started");
      await runStarted.promise;

      const queuedSettled = await conv.ask({
        mindId,
        pairingId,
        conversationId: running.conversationId,
        words: hydrated[0]?.request ?? "",
        composed: hydrated[0]?.composed,
        reviseProposal: hydrated[0]?.reviseProposal,
      });
      expect(queuedSettled.kind).toBe("sent");
      blockRun.open();
      await new Promise<void>((r) => setTimeout(r, 40));
      expect(seenFronts.at(-1)).toBeUndefined();
    } finally {
      lifetime.abort();
      db.close();
    }
  });
});

describe("Point 3: Oversized waiting Fix refusal in deliverHeldToRun and sendNowHeldMessage (#822, #4113)", () => {
  // protects=Send now on an oversized waiting Fix during a running turn (deliverHeldToRun) and during paused preflight (flushDeferredSendNow -> deliverHeldToRun) never throws and marks only that turn Not sent with fix-too-much-for-program (#822, #4113); fails_when=deliverHeldToRun throws InvalidInputError or leaves the oversized Fix stuck held
  it("refuses an oversized waiting Fix in deliverHeldToRun for running and preflighting Send now without throwing", async () => {
    const dataDir = await createTempDataFolder();
    const prompts: string[] = [];
    const fullBytes: number[] = [];
    let pausePreflight: ReturnType<typeof gate> | null = null;
    let preflightHit: ReturnType<typeof gate> | null = null;
    let blockRun: ReturnType<typeof gate> | null = null;
    let runStarted: ReturnType<typeof gate> | null = null;

    const core = openTestCore(
      dataDir,
      makeRunner({
        prompts,
        fullBytes,
        status: async () => {
          if (pausePreflight) {
            preflightHit?.open();
            await pausePreflight.promise;
          }
          return { kind: "ready" };
        },
        onRun: async (request) => {
          if (request.prompt.includes("Blocker oversized-send-now")) {
            request.own?.meanwhile?.((_id, steered) => {
              prompts.push(typeof steered === "function" ? steered() : steered);
            });
            runStarted?.open();
            if (blockRun) await blockRun.promise;
          }
          return { kind: "finished", reply: "OK." };
        },
      }),
    );

    try {
      const folder = await core.createLibraryGroup({ name: "Audit", description: "" });
      const mind = await core.createMind({ title: "Audit Note", folderId: folder.id });
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Antigravity",
        client: "antigravity",
        folderIds: [folder.id],
        propose: true,
      });
      await core.allowDataFlow("agents", `agent:${pairing.id}`);
      await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);

      // Measure exact Fix-all prompt bytes with checking off vs on so `boundaryFix` fits off and overflows on.
      const baseFix: AskedSentence[] = Array.from({ length: 50 }, (_, i) => ({
        sentence: `Claim ${i + 1}: ${"x".repeat(120)} end.`,
        verdict: "contradicted",
      }));
      await core.updateSettings({ user: { checkAssistantWrites: false } });
      await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "",
        fixAsk: true,
        fix: { sentences: baseFix, language: "en" },
      });
      const bytesOff = fullBytes.at(-1) ?? 0;
      await core.updateSettings({ user: { checkAssistantWrites: true } });
      await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "",
        fixAsk: true,
        fix: { sentences: baseFix, language: "en" },
      });
      const bytesOn = fullBytes.at(-1) ?? 0;
      expect(bytesOn).toBeGreaterThan(bytesOff + 200);
      const targetAdd = 160_000 - bytesOff - Math.floor((bytesOn - bytesOff) / 2);
      const [firstBase, ...restBase] = baseFix;
      if (!firstBase) throw new Error("Expected base sentence");
      const boundaryFix: AskedSentence[] = [
        { ...firstBase, sentence: `${firstBase.sentence} ${"p".repeat(targetAdd - 1)}` },
        ...restBase,
      ];

      // A. Send now while Turn 1 is RUNNING (direct deliverHeldToRun).
      await core.updateSettings({ user: { checkAssistantWrites: false } });
      blockRun = gate();
      runStarted = gate();
      const first = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "Blocker oversized-send-now running",
      });
      if (first.kind !== "started") throw new Error("Expected started");
      await runStarted.promise;

      const heldFix = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: first.conversationId,
        words: "",
        fixAsk: true,
        fix: { sentences: boundaryFix, language: "en" },
      });
      if (heldFix.kind !== "sent") throw new Error("Expected held Fix");

      const heldFollow = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: first.conversationId,
        words: "Small follow-up after oversized Send now",
      });
      if (heldFollow.kind !== "sent") throw new Error("Expected held small follow-up");

      // Turn checking on -> heldFix now exceeds Antigravity's 160 KB host request bound.
      await core.updateSettings({ user: { checkAssistantWrites: true } });

      // Send now must NOT throw; it marks heldFix Not sent with fix-too-much-for-program.
      await expect(
        core.sendNowInNote(first.conversationId, heldFix.turnId),
      ).resolves.toBeUndefined();
      const turnsDuringRun = await core.noteConversation(first.conversationId);
      const refusedRunning = turnsDuringRun.find((each) => each.id === heldFix.turnId);
      expect(refusedRunning?.outcome).toBe("unsent");
      expect(refusedRunning?.problem).toBe("fix-too-much-for-program");
      expect(refusedRunning?.fix?.sentences).toHaveLength(boundaryFix.length);

      const followEnded = waitForTurnEnd(core, heldFollow.turnId);
      blockRun.open();
      await followEnded;
      blockRun = null;
      runStarted = null;
      expect(prompts.at(-1)).toContain("Small follow-up after oversized Send now");
      expect(prompts.join("\n")).not.toContain("pppppppp");

      // B. Send now while Turn 1 is PREFLIGHTING (sendNowOnStart -> flushDeferredSendNow -> deliverHeldToRun).
      core.close();
      pausePreflight = gate();
      preflightHit = gate();
      blockRun = gate();
      runStarted = gate();
      const core2 = openTestCore(
        dataDir,
        makeRunner({
          prompts,
          status: async () => {
            if (pausePreflight) {
              preflightHit?.open();
              await pausePreflight.promise;
            }
            return { kind: "ready" };
          },
          onRun: async (request) => {
            if (request.prompt.includes("Blocker oversized-send-now preflight")) {
              request.own?.meanwhile?.((_id, steered) => {
                prompts.push(typeof steered === "function" ? steered() : steered);
              });
              runStarted?.open();
              if (blockRun) await blockRun.promise;
            }
            return { kind: "finished", reply: "OK." };
          },
        }),
      );
      try {
        await core2.updateSettings({ user: { checkAssistantWrites: false } });
        const preflightAsk = core2.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: null,
          words: "Blocker oversized-send-now preflight",
        });
        await preflightHit.promise;

        // Wait until the preflighting conversation row exists, then queue the boundary Fix into it.
        const convs = await core2.noteConversations();
        const preflightConvId = convs[0]?.id;
        if (!preflightConvId) throw new Error("Expected preflighting conversation");
        const heldDuringPreflight = await core2.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: preflightConvId,
          words: "",
          fixAsk: true,
          fix: { sentences: boundaryFix, language: "en" },
        });
        if (heldDuringPreflight.kind !== "sent") throw new Error("Expected held during preflight");

        await core2.updateSettings({ user: { checkAssistantWrites: true } });
        await expect(
          core2.sendNowInNote(preflightConvId, heldDuringPreflight.turnId),
        ).resolves.toBeUndefined();

        pausePreflight.open();
        pausePreflight = null;
        const started = await preflightAsk;
        expect(started.kind).toBe("started");
        await runStarted.promise;

        const turnsAfterFlush = await core2.noteConversation(preflightConvId);
        const refusedPreflight = turnsAfterFlush.find(
          (each) => each.id === heldDuringPreflight.turnId,
        );
        expect(refusedPreflight?.outcome).toBe("unsent");
        expect(refusedPreflight?.problem).toBe("fix-too-much-for-program");

        if (started.kind === "started") {
          const end1 = waitForTurnEnd(core2, started.turnId);
          blockRun.open();
          await end1;
        }
        expect(prompts.join("\n")).not.toContain("pppppppp");
      } finally {
        core2.close();
      }
    } finally {
      core.close();
    }
  });
});
