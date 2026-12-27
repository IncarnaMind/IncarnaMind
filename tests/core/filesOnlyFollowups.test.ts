/**
 * Regression tests for the #4392 files-only follow-up items (CodeRabbit review of #4792):
 * 1. Queued reply landings snapshot the originating `front` so a later request taken meanwhile
 *    cannot clear `selection` (still lands as Proposal) or overwrite `words` (`outsideAgentMade`).
 * 2. Migration 0200 renews existing live `own_ai_conversations` once so resumed Claude Code
 *    sessions pick up the files-only marker instructions while keeping stored conversation turns.
 * 3. Prose emitted before a marker in the same `said` event is returned to the conversation.
 * 4. Fenced code blocks preserve arbitrary fence-run length (>128 chars) across split deltas and
 *    only close on the same fence character with a run at least as long.
 * 5. Fenced code blocks inside list items (bullet, ordered, nested, inline) keep markers as text.
 * 6. Versionless drafts (`¶end+` / `¶0+`) revalidate on `noteChanged` when the Note changes.
 * 7. Files-unavailable instructions still allow marker writes for new text while keeping
 *    `read_mind` then `propose_changes` for edits.
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { conversationFilesInstructionsOf } from "../../src/core/agents/conversationFilesPrompt";
import { createConversationFilesReachWatch } from "../../src/core/agents/conversationFilesReachWatch";
import { hydrateTurnRows, type TurnRow } from "../../src/core/agents/ownAiTurnHydrate";
import { createReplyWritingController } from "../../src/core/agents/replyWriting";
import { createReplyMarkerParser } from "../../src/core/agents/replyWritingMarker";
import {
  createStreamedDrafts,
  type DraftTargetResolver,
} from "../../src/core/agents/streamedDrafts";
import {
  ALL_SHARED_ID,
  CITATION_NODE,
  MIND_PROPOSAL_REQUESTS_FIELD,
  type NoteCitation,
  type NoteDraftAnchor,
  type NoteDraftEvent,
  type NoteRequestStart,
  type NoteTurnEvent,
  type ProposalRequest,
} from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { migration as migration0200 } from "../../src/core/storage/migrations/0200-renew-note-conversations-for-files-only";
import { createWorkWall } from "../../src/core/workWall";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { createStreamedPart } from "../../src/main/streamedPartText";
import { createIncrementalReplyParser } from "../../src/shared/incrementalReplyBlocks";
import { pendingProposals } from "../../src/shared/proposals";
import { startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

function gate() {
  let open!: () => void;
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  let reached!: () => void;
  const at = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return { shut, open, at, reached };
}

async function setupCore(
  act: (request: RunRequest) => Promise<RunEnd>,
  options: {
    client?: "claude-code" | "antigravity";
    beforeCall?: (tool: string, summary: string) => Promise<void> | void;
  } = {},
) {
  const conversationsDir = await createTempDataFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const requests: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => true,
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      requests.push(request);
      request.started?.();
      return await act(request);
    },
  };
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: adapter,
      conversationFilesStore: store,
      ...(options.beforeCall && { agents: { beforeCall: options.beforeCall } }),
    },
    { modelSetUp: false },
  );
  onTestFinished(async () => {
    await core.close();
  });

  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.setAgentsEnabled(true);
  const client = options.client ?? "claude-code";
  const { pairing } = await core.connectAgent({
    name: client === "claude-code" ? "Claude Code" : "Antigravity",
    client,
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });

  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (ev) => turns.push(ev));
  const waitEnd = (start: NoteRequestStart): Promise<NoteTurnEvent> => {
    if (start.kind !== "started" && start.kind !== "sent") {
      throw new Error(`Expected started/sent, got ${start.kind}`);
    }
    const { turnId } = start;
    const isTerminal = (ev: NoteTurnEvent) =>
      ev.turnId === turnId &&
      (ev.state === "landed" || ev.state === "failed" || ev.state === "stopped");
    const existing = turns.find(isTerminal);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Turn ${turnId} timed out`));
      }, 20_000);
      const off = core.on("agents.noteTurn", (ev) => {
        if (!isTerminal(ev)) return;
        clearTimeout(timer);
        off();
        resolve(ev);
      });
    });
  };

  return { core, dataDir, folder, pairing, turns, requests, waitEnd };
}

describe("#4392 files-only follow-ups (CodeRabbit #4792)", () => {
  // protects=queued reply landings snapshot the originating front when each writing section opens so a second request taken meanwhile cannot clear selection or change words (#4392); fails_when=a second request clears front.selection and makes the first request's selected writing land straight instead of waiting as a Proposal, or overwrites its request words in activity
  it("snapshots the originating front when a writing section opens so a later request taken meanwhile preserves selection and request words", async () => {
    const firstLandEntered = gate();
    const firstLandRelease = gate();
    const secondTaken = gate();
    let proposeLandCount = 0;

    const env = await setupCore(
      async (request) => {
        const queued: { id: string; prompt: string }[] = [];
        let wake!: () => void;
        const hasQueued = new Promise<void>((resolve) => {
          wake = resolve;
        });
        request.own?.meanwhile?.(
          (id, prompt) => {
            queued.push({ id, prompt: typeof prompt === "function" ? prompt() : prompt });
            wake();
          },
          () => false,
        );

        const part = createStreamedPart();
        // First writing section opens under turn 1 (which has a selection + words "First selected ask").
        // Its landing blocks on firstLandRelease inside beforeCall.
        const firstPayload = "<<note ¶end+>>\nFirst section body.\n<</note>>\n";
        const step1 = part.append(firstPayload);
        if (step1) request.progress?.(step1);

        // Wait until first section enters beforeCall (blocked), then open a second section
        // (whose landing queues behind the first!).
        await firstLandEntered.at;
        part.reset();
        const secondPayload = "<<note ¶end+>>\nSecond queued section from turn 1.\n<</note>>\n";
        const step2 = part.append(secondPayload);
        if (step2) request.progress?.(step2);

        // Now turn 2 (NO selection, different words) arrives and is taken while section 2's
        // landing is STILL waiting in the queue behind section 1!
        await hasQueued;
        const next = queued[0];
        if (next) request.progress?.({ kind: "taken", id: next.id });
        secondTaken.reached();

        // Release section 1 so section 2 runs its queued landing after turn 2 has already cleared
        // shared front.selection and changed shared front.words.
        firstLandRelease.open();
        await new Promise((r) => setTimeout(r, 120));

        return { kind: "finished", reply: "Handled turn 2." };
      },
      {
        beforeCall: async (tool) => {
          if (tool !== "propose_changes") return;
          proposeLandCount += 1;
          if (proposeLandCount === 1) {
            firstLandEntered.reached();
            await firstLandRelease.shut;
          }
        },
      },
    );

    const mind = await env.core.createMind({ title: "Queued Front", folderId: env.folder.id });
    const client = await connectToMind(env.core, mind.id);
    const baseBlock = note("User's existing paragraph.");
    writeMind(client, [baseBlock]);
    await client.settled();
    const blockId = String(baseBlock.attrs?.id ?? "");

    const firstStart = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "First selected ask",
      selection: [{ blockId, before: "", after: "" }],
    });
    expect(firstStart.kind).toBe("started");
    if (firstStart.kind !== "started") return;

    await firstLandEntered.at;
    const secondStart = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      conversationId: firstStart.conversationId,
      words: "Second unselected ask",
    });
    expect(secondStart.kind).toBe("sent");
    if (secondStart.kind === "sent") {
      await env.core.sendNowInNote(secondStart.conversationId, secondStart.turnId);
    }
    await secondTaken.at;

    const firstEnd = await env.waitEnd(firstStart);
    const secondEnd = await env.waitEnd(secondStart);
    expect(firstEnd.state).toBe("landed");
    expect(secondEnd.state).toBe("landed");

    // Both writing sections came from turn 1 (which had a selection), so BOTH must wait as
    // Proposals rather than landing straight after turn 2 cleared shared front.selection.
    const waiting = pendingProposals(client.blocks);
    expect(waiting).toHaveLength(2);
    const texts: string[] = [];
    readMind(client).forEach((node) => {
      texts.push(node.textContent);
    });
    expect(texts).toContain("First section body.");
    expect(texts).toContain("Second queued section from turn 1.");
    client.doc.destroy();

    // Case B: an unselected first request whose second writing section is queued while a second
    // request with different words is taken still passes turn 1's words to outsideAgentMade.
    const bFirstLandEntered = gate();
    const bFirstLandRelease = gate();
    const bSecondTaken = gate();
    let bProposeCount = 0;
    const envB = await setupCore(
      async (request) => {
        const queued: { id: string }[] = [];
        let wake!: () => void;
        const hasQueued = new Promise<void>((resolve) => {
          wake = resolve;
        });
        request.own?.meanwhile?.(
          (id) => {
            queued.push({ id });
            wake();
          },
          () => false,
        );
        const part = createStreamedPart();
        const s1 = part.append("<<note ¶end+>>\nUnselected section one.\n<</note>>\n");
        if (s1) request.progress?.(s1);
        await bFirstLandEntered.at;
        part.reset();
        const s2 = part.append("<<note ¶end+>>\nUnselected section two.\n<</note>>\n");
        if (s2) request.progress?.(s2);
        await hasQueued;
        const next = queued[0];
        if (next) request.progress?.({ kind: "taken", id: next.id });
        bSecondTaken.reached();
        bFirstLandRelease.open();
        await new Promise((r) => setTimeout(r, 120));
        return { kind: "finished", reply: "Turn 2 done." };
      },
      {
        beforeCall: async (tool) => {
          if (tool !== "propose_changes") return;
          bProposeCount += 1;
          if (bProposeCount === 1) {
            bFirstLandEntered.reached();
            await bFirstLandRelease.shut;
          }
        },
      },
    );
    const mindB = await envB.core.createMind({ title: "Queued Words", folderId: envB.folder.id });
    const clientB = await connectToMind(envB.core, mindB.id);
    writeMind(clientB, [note("Base paragraph.")]);
    await clientB.settled();
    const bFirst = await envB.core.askInNote({
      mindId: mindB.id,
      pairingId: envB.pairing.id,
      words: "First unselected ask",
    });
    expect(bFirst.kind).toBe("started");
    if (bFirst.kind !== "started") return;
    await bFirstLandEntered.at;
    const bSecond = await envB.core.askInNote({
      mindId: mindB.id,
      pairingId: envB.pairing.id,
      conversationId: bFirst.conversationId,
      words: "Second different ask",
    });
    expect(bSecond.kind).toBe("sent");
    if (bSecond.kind === "sent") {
      await envB.core.sendNowInNote(bSecond.conversationId, bSecond.turnId);
    }
    await bSecondTaken.at;
    expect((await envB.waitEnd(bFirst)).state).toBe("landed");
    expect((await envB.waitEnd(bSecond)).state).toBe("landed");

    const requestsMap = clientB.doc.getMap<ProposalRequest>(MIND_PROPOSAL_REQUESTS_FIELD);
    const instructions = [...requestsMap.values()].map((rec) =>
      "instruction" in rec ? rec.instruction : undefined,
    );
    expect(instructions).toEqual(["First unselected ask", "First unselected ask"]);
    clientB.doc.destroy();
  });

  // protects=migration 0200 marks existing live own_ai_conversations renewed=1 once so resumed Claude Code sessions start fresh with files-only marker instructions while keeping stored conversation turns (#4392); fails_when=a pre-upgrade Claude Code session resumes with old start_writing instructions or loses prior turns
  it("renews existing Claude Code sessions once via migration 0200 while keeping conversation turns", async () => {
    const env = await setupCore(async () => ({ kind: "finished", reply: "First reply." }));
    const mind = await env.core.createMind({ title: "Renew Note", folderId: env.folder.id });

    const firstStart = await env.core.askInNote({
      mindId: mind.id,
      pairingId: env.pairing.id,
      words: "Turn before upgrade",
    });
    expect(firstStart.kind).toBe("started");
    if (firstStart.kind !== "started") return;
    await env.waitEnd(firstStart);
    expect(env.requests[0]?.conversation?.resume).toBe(false);
    const convId = firstStart.conversationId;
    const oldSessionId = env.requests[0]?.conversation?.sessionId ?? "";
    expect(oldSessionId).not.toBe("");

    // Simulate a pre-upgrade database row (renewed = 0) and run migration 0200 directly, then reopen core.
    await env.core.close();
    const db = openDatabase(join(env.dataDir, "incarnamind.db"));
    try {
      db.run("UPDATE own_ai_conversations SET renewed = 0 WHERE id = ?", [convId]);
      if (migration0200.sql) db.exec(migration0200.sql);
      const row = db.get<{ renewed: number }>(
        "SELECT renewed FROM own_ai_conversations WHERE id = ?",
        [convId],
      );
      expect(row?.renewed).toBe(1);
    } finally {
      db.close();
    }

    const resumedRequests: RunRequest[] = [];
    const runner2: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      purge: async () => true,
      async run(request) {
        resumedRequests.push(request);
        request.started?.();
        return { kind: "finished", reply: "Reply after renewal." };
      },
    };
    const reopened = startCore(env.dataDir, { ownAi: runner2 });
    reopened.on("consent.requested", (req) => void reopened.respondToConsent(req.requestId, true));
    const events2: NoteTurnEvent[] = [];
    reopened.on("agents.noteTurn", (ev) => events2.push(ev));
    try {
      const secondStart = await reopened.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Turn after upgrade",
      });
      expect(secondStart.kind).toBe("started");
      if (secondStart.kind !== "started") return;
      await expect
        .poll(() => events2.some((e) => e.turnId === secondStart.turnId && e.state === "landed"), {
          timeout: 10_000,
        })
        .toBe(true);

      // Renewed once: fresh session (resume: false) with files-only marker instructions.
      expect(resumedRequests[0]?.conversation?.resume).toBe(false);
      expect(resumedRequests[0]?.conversation?.sessionId).not.toBe(oldSessionId);
      expect(resumedRequests[0]?.instructions).toContain("<<note ¶0+>>");
      expect(resumedRequests[0]?.instructions).not.toContain("start_writing");

      // Renewed flag is cleared after the fresh session lands, and prior turns are preserved.
      const rows = queryDatabase<{ renewed: number }>(
        env.dataDir,
        "SELECT renewed FROM own_ai_conversations WHERE id = ?",
        [convId],
      );
      expect(rows[0]?.renewed).toBe(0);
      const turns = await reopened.noteConversation(convId);
      expect(turns.map((each) => each.request)).toEqual([
        "Turn before upgrade",
        "Turn after upgrade",
      ]);
      expect(turns.map((each) => each.reply)).toEqual(["First reply.", "Reply after renewal."]);
    } finally {
      await reopened.close();
    }
  });

  // protects=prose emitted before a marker in the same said event is returned to the conversation rather than dropped while the Note body streams into the Note (#4392); fails_when=leading prose before <<note ¶0+>> in one said chunk disappears from the conversation reply
  it("returns prose emitted before a marker in the same said event to the conversation", async () => {
    const prose = "Here is the requested summary:";
    const body = "Ferries ran on schedule all winter.";
    const combined = `${prose}\n<<note ¶0+>>\n${body}`;

    const env = await setupCore(async (request) => {
      request.progress?.({ kind: "said", text: combined });
      return { kind: "finished", reply: combined };
    });

    const mind = await env.core.createMind({ title: "Inline Prose", folderId: env.folder.id });
    const end = await env.waitEnd(
      await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Write a summary.",
      }),
    );

    expect(end.state).toBe("landed");
    expect(end.reply).toBe(prose);
    const client = await connectToMind(env.core, mind.id);
    const texts: string[] = [];
    readMind(client).forEach((node) => {
      texts.push(node.textContent);
    });
    expect(texts).toEqual([body]);
    client.doc.destroy();
  });

  // protects=fenced code blocks keep arbitrary fence-run lengths (>128 chars) across split deltas and close only on the same character with a run at least as long (#4392); fails_when=a long fence is truncated or closed by a shorter run or mismatched fence character
  it("tracks long fence runs (>128 chars) across deltas and closes only on same char with >= length", () => {
    const openRun = "`".repeat(140);
    const shortRun = "`".repeat(139);
    const wrongCharRun = "~".repeat(140);
    const realCloseRun = "`".repeat(142);

    const parser = createReplyMarkerParser();
    const input = [
      `${openRun}markdown`,
      "<<note ¶0+>>",
      "Still inside fence after shorter run:",
      shortRun,
      "<<note ¶end+>>",
      "Still inside fence after wrong char:",
      wrongCharRun,
      "<<note ¶0+>>",
      realCloseRun,
      "<<note ¶0+>>",
      "Real Note body.",
    ].join("\n");

    const events = [];
    for (let i = 0; i < input.length; i += 17) {
      events.push(...parser.push(input.slice(i, i + 17)));
    }
    events.push(...parser.flush());

    const opens = events.filter((ev) => ev.kind === "open");
    expect(opens).toHaveLength(1);
    expect(opens[0]).toMatchObject({ kind: "open", place: "¶0+" });

    const noteText = events
      .filter((ev): ev is { kind: "write"; text: string } => ev.kind === "write")
      .map((ev) => ev.text)
      .join("");
    expect(noteText).toBe("Real Note body.");

    const proseText = events
      .filter((ev): ev is { kind: "prose"; text: string } => ev.kind === "prose")
      .map((ev) => ev.text)
      .join("");
    expect(proseText).toContain("<<note ¶0+>>");
    expect(proseText).toContain("<<note ¶end+>>");
    expect(proseText).not.toContain("Real Note body.");
  });

  // protects=fenced code blocks inside list items (bullet, ordered, nested, inline) keep quoted markers as text both in prose and inside Note writing (#4392); fails_when=a marker quoted inside a list-item fence opens or closes Note writing
  it("recognises fenced code blocks inside list items so quoted markers stay text", () => {
    const proseWithListFences = [
      "- Bullet example:",
      "  ```markdown",
      "  <<note ¶0+>>",
      "  ```",
      "1. Ordered example:",
      "   ~~~",
      "   <<note ¶end+>>",
      "   ~~~",
      "- ```",
      "  <<note ¶0+>>",
      "  ```",
      "  - Nested bullet:",
      "    ```",
      "    <<note ¶end+>>",
      "    ```",
    ].join("\n");

    const proseParser = createReplyMarkerParser();
    const proseEvents = [];
    for (let i = 0; i < proseWithListFences.length; i += 9) {
      proseEvents.push(...proseParser.push(proseWithListFences.slice(i, i + 9)));
    }
    proseEvents.push(...proseParser.flush());
    expect(proseEvents.some((ev) => ev.kind === "open")).toBe(false);
    expect(
      proseEvents
        .filter((ev): ev is { kind: "prose"; text: string } => ev.kind === "prose")
        .map((ev) => ev.text)
        .join(""),
    ).toBe(proseWithListFences);

    // Also inside Note writing: <</note>> inside a list-item fence must not close Note writing.
    const noteWithListFence = [
      "<<note ¶0+>>",
      "- Example close marker:",
      "  ```",
      "  <</note>>",
      "  ```",
      "Still in the Note.",
    ].join("\n");
    const noteParser = createReplyMarkerParser();
    const noteEvents = [...noteParser.push(noteWithListFence), ...noteParser.flush()];
    expect(noteEvents.some((ev) => ev.kind === "close")).toBe(false);
    const written = noteEvents
      .filter((ev): ev is { kind: "write"; text: string } => ev.kind === "write")
      .map((ev) => ev.text)
      .join("");
    expect(written).toContain("<</note>>");
    expect(written).toContain("Still in the Note.");
  });

  // protects=versionless drafts (¶end+ / ¶0+) revalidate on noteChanged so an edit above keeps a valid ¶end+ preview alive while a new last paragraph shifts the anchor and clears the stale preview (#4392); fails_when=noteChanged skips versionless drafts or leaves a stale preview behind after the end anchor moves
  it("revalidates versionless drafts when the Note changes", () => {
    const events: NoteDraftEvent[] = [];
    const drafts = createStreamedDrafts((ev) => events.push(ev));
    let lastBlockId = "b-1";

    const resolveTarget = (): DraftTargetResolver | null => ({
      emptyNote: false,
      hasSelection: false,
      modeFor: () => "apply",
      resolveAnchor: (paragraph): NoteDraftAnchor | null =>
        paragraph === "¶end+" ? { kind: "after", blockId: lastBlockId } : null,
    });

    const ok = drafts.applyDelta({
      conversationId: "conv-1",
      mindId: "mind-1",
      callId: "write-1",
      versionlessInsert: true,
      changes: [{ index: 0, paragraph: "¶end+", textDelta: "Appended line." }],
      resolveTarget,
    });
    expect(ok).toBe(true);
    expect(drafts.hasActiveFor("conv-1", "mind-1")).toBe(true);

    // User edits a paragraph above while the end block stays b-1: preview stays alive.
    drafts.noteChanged("mind-1", { changed: new Set(["b-0"]), removed: new Set() });
    expect(drafts.hasActiveFor("conv-1", "mind-1")).toBe(true);
    expect(drafts.snapshots()[0]?.parts[0]?.anchor).toEqual({ kind: "after", blockId: "b-1" });

    // User appends a new last paragraph (end anchor moves from b-1 to b-2): stale preview clears.
    lastBlockId = "b-2";
    drafts.noteChanged("mind-1", { changed: new Set(["b-2"]), removed: new Set() });
    expect(drafts.hasActiveFor("conv-1", "mind-1")).toBe(false);
    expect(events.at(-1)?.kind).toBe("clear");
  });

  // protects=files-unavailable instructions still allow marker writes for new text while keeping read_mind then propose_changes for edits (#4392); fails_when=filesUnavailable instructions forbid marker writes for new text or drop read_mind/propose_changes for edits
  it("allows marker writes for new text when files are unavailable while keeping read_mind then propose_changes for edits", () => {
    const unavailable = conversationFilesInstructionsOf("English", { filesUnavailable: true });
    expect(unavailable).toContain("files are unavailable right now");
    expect(unavailable).toContain("<<note ¶0+>>");
    expect(unavailable).toContain("<<note ¶end+>>");
    expect(unavailable).toContain("<</note>>");
    expect(unavailable).toContain("read_mind");
    expect(unavailable).toContain("propose_changes");
    expect(unavailable).toContain("Edit existing Note text only through IncarnaMind's Tools");
    expect(unavailable).not.toContain("Work with the Note only through");
  });

  // protects=stored replies from older main conversations keep their Citation chips read-only (#4392); fails_when=hydrating an old reply drops its reply_citations or strips [cite:…] without producing a Citation node
  it("reads back an old cited own-AI reply stored as on main without losing its Citations", async () => {
    const env = await setupCore(async () => ({ kind: "finished", reply: "Unused." }));
    const sources = await createSourceFolder();
    const quote = "The 07:40 ferry crossing departs from Pier 2.";
    const [doc] = await addAndProcess(env.core, [
      await writeSourceFile(sources, "Harbour.md", `${quote}\n`),
    ]);
    if (!doc?.contentHash) throw new Error("Expected Harbour.md to process.");
    await env.core.assignDocumentGroup(doc.id, env.folder.id);
    const mind = await env.core.createMind({ title: "Old Cited Reply", folderId: env.folder.id });
    const [passage] = await env.core.findPassages({ text: quote, scope: null, mindId: mind.id });
    if (!passage) throw new Error("Expected a passage for Harbour.md.");

    const token = "oldtok01";
    const storedCitation: NoteCitation = {
      token,
      documentName: "Harbour.md",
      quote,
      citation: {
        passageId: passage.passageId,
        documentId: doc.id,
        documentName: "Harbour.md",
        contentHash: doc.contentHash,
        pageFrom: null,
        pageTo: null,
        location: null,
        quote,
        check: "found",
        checkReason: null,
      },
    };
    const convId = "conv-old-cited";
    const turnId = "turn-old-cited";
    const now = "2026-12-19T00:00:00.000Z";
    const db = openDatabase(join(env.dataDir, DATABASE_FILE));
    try {
      db.run(
        `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, title, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [convId, mind.id, env.pairing.id, "sess-old-cited", "Old cited chat", now, now],
      );
      db.run(
        `INSERT INTO own_ai_turns (id, conversation_id, mind_id, mind_title, request, reply, reply_citations, outcome, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'landed', ?, ?)`,
        [
          turnId,
          convId,
          mind.id,
          "Old Cited Reply",
          "Where does the 07:40 ferry leave from?",
          `It departs from Pier 2. [cite:${token}]`,
          JSON.stringify([storedCitation]),
          now,
          now,
        ],
      );
    } finally {
      db.close();
    }

    const turns = await env.core.noteConversation(convId);
    expect(turns).toHaveLength(1);
    const turn = turns[0];
    expect(turn?.reply).toBe(`It departs from Pier 2. [cite:${token}]`);
    expect(turn?.citations).toHaveLength(1);
    expect(turn?.citations[0]).toMatchObject({
      token,
      documentName: "Harbour",
      quote,
      citation: { documentId: doc.id, check: "found" },
    });

    const blocks = createIncrementalReplyParser().update(
      turn?.reply ?? "",
      turn?.citations ?? [],
      false,
    );
    const inlineTypes = blocks.flatMap((block) => (block.content ?? []).map((node) => node.type));
    expect(inlineTypes).toContain(CITATION_NODE);
  });

  // protects=nested list markers on the same line (e.g. "- - ```") open a fenced code block so quoted markers inside it stay prose (#4392); fails_when=a second list marker after a list marker drops to text phase and misses the opening fence
  it("recognises a fenced code block after a nested list marker on the same line", () => {
    const input = ["- - ```", "    <<note ¶0+>>", "    ```", "<<note ¶0+>>", "After nested."].join(
      "\n",
    );
    const parser = createReplyMarkerParser();
    const events = [...parser.push(input), ...parser.flush()];
    const opens = events.filter((ev) => ev.kind === "open");
    expect(opens).toHaveLength(1);
    const written = events
      .filter((ev): ev is { kind: "write"; text: string } => ev.kind === "write")
      .map((ev) => ev.text)
      .join("");
    expect(written).toBe("After nested.");
    const prose = events
      .filter((ev): ev is { kind: "prose"; text: string } => ev.kind === "prose")
      .map((ev) => ev.text)
      .join("");
    expect(prose).toContain("<<note ¶0+>>");
  });

  // protects=onSaid returns prose emitted before a marker in the same event instead of swallowing it as consumed (#4392); fails_when=opening a marker clears currentProseSegment and onSaid drops the prose before the marker
  it("returns prose emitted before a marker in the same onSaid event", () => {
    const drafts = createStreamedDrafts(() => {});
    const controller = createReplyWritingController({
      conversationId: "conv-onsaid",
      enabled: true,
      mindId: "mind-onsaid",
      newCallId: () => "call-1",
      land: async () => ({ version: "v2" }),
      drafts,
      resolveTarget: () => null,
      t: (key) => key,
      isStopped: () => false,
      keepsDoing: () => false,
      hasActiveOwn: () => false,
      tellWorking: () => {},
      onLandError: () => {},
      unshared: () => false,
      hasLanded: () => false,
    });
    const turn = {
      written: "",
      doing: null,
      activeCalls: [],
      readOnly: false,
      keptYours: false,
      newerVersion: false,
    };
    const full = "Here is your draft.\n<<note ¶0+>>\nDraft line.";
    const res = controller.onSaid(turn, full, full, "part-1");
    expect(res).toEqual({ kind: "prose", text: "Here is your draft.\n" });
    controller.discardAll();
  });

  // protects=a fence opened inside a list item closes at up to listIndent + 3 spaces and ignores deeper indents (#4392); fails_when=closing indent is capped at 3 spaces instead of currentListIndent + 3
  it("closes a list-indented fence at up to listIndent + 3 spaces and rejects deeper indents", () => {
    // "1. " sets listIndent = 3, so maxCloseIndent = 6: 7 spaces stays inside fence, 5 spaces closes it.
    const input = [
      "1. Item",
      "",
      "   ```",
      "   <<note ¶0+>>",
      "       ```",
      "   <<note ¶end+>>",
      "     ```",
      "<<note ¶0+>>",
      "Real note text.",
    ].join("\n");
    const parser = createReplyMarkerParser();
    const events = [...parser.push(input), ...parser.flush()];
    const opens = events.filter((ev) => ev.kind === "open");
    expect(opens).toHaveLength(1);
    expect(opens[0]).toMatchObject({ kind: "open", place: "¶0+" });
    const written = events
      .filter((ev): ev is { kind: "write"; text: string } => ev.kind === "write")
      .map((ev) => ev.text)
      .join("");
    expect(written).toBe("Real note text.");
    const prose = events
      .filter((ev): ev is { kind: "prose"; text: string } => ev.kind === "prose")
      .map((ev) => ev.text)
      .join("");
    expect(prose).toContain("<<note ¶0+>>");
    expect(prose).toContain("<<note ¶end+>>");
  });

  // protects=hydrating a turn only reads that turn's own question rows and citation tokens without scanning unrelated history (#4392); fails_when=hydrateTurnRows queries other turns or calls citationsOf for uncited turns
  it("hydrating a turn reads only that turn's own rows and skips citation hydration when uncited", () => {
    const questionQueries: string[][] = [];
    const citationCalls: { pairingId: string; tokens: readonly string[] }[] = [];
    const fakeDb = {
      all: (sql: string, params: readonly unknown[] = []) => {
        if (sql.includes("own_ai_questions")) questionQueries.push(JSON.parse(String(params[0])));
        return [];
      },
    };
    const makeRow = (id: string, reply: string, replyCitations = "[]"): TurnRow => ({
      id,
      conversation_id: "conv-1",
      mind_id: "mind-1",
      mind_title: "Notes",
      request: "Ask",
      selection: "",
      reply,
      reply_citations: replyCitations,
      check_doc: null,
      outcome: "landed",
      problem: null,
      problem_detail: null,
      result_meta: null,
      seen_at: null,
      mode: null,
      purpose: null,
      request_payload: null,
      model: null,
      changed_count: 0,
      note_changes: "[]",
      ended_at_ask: 0,
      steps: "[]",
      worked_ms: 10,
      reading: null,
      created_at: "2026-12-20T00:00:00.000Z",
      updated_at: "2026-12-20T00:00:00.000Z",
    });
    const deps = {
      db: fakeDb as never,
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      maxWords: 1000,
      noteStatus: () => (_id: string, fallback: string) => ({ title: fallback, deleted: false }),
      citationsOf: (pairingId: string, tokens: readonly string[]) => {
        citationCalls.push({ pairingId, tokens });
        return [];
      },
      agentName: () => "Claude Code",
      heldTurnIds: () => [],
      activeQuestions: () => [],
      parseReplyCitations: (raw: string) => JSON.parse(raw) as NoteCitation[],
      parseProblemDetail: () => ({}),
      toCheckDoc: () => null,
    };
    const pairings = new Map([["conv-1", "pair-1"]]);

    // Uncited turn: queries only its own id and never invokes citationsOf.
    hydrateTurnRows(deps, [makeRow("turn-plain", "Done.")], pairings);
    expect(questionQueries).toEqual([["turn-plain"]]);
    expect(citationCalls).toHaveLength(0);

    // Single cited turn from a longer conversation: reads only that turn's id and own token.
    questionQueries.length = 0;
    hydrateTurnRows(deps, [makeRow("turn-cited", "See [cite:abcd1234].")], pairings);
    expect(questionQueries).toEqual([["turn-cited"]]);
    expect(citationCalls).toEqual([{ pairingId: "pair-1", tokens: ["abcd1234"] }]);
  });

  // protects=rapid reach-narrowing events coalesce idle conversation sweeps and skip eager document/note scans when plans are empty (#4392); fails_when=each changed() stacks a full sequential sweep across all idle conversations
  it("coalesces rapid idle reach-watch passes and skips eager source reads for empty plans", async () => {
    const convIds = Array.from({ length: 10 }, (_, i) => `conv-${i}`);
    const firstGate = gate();
    let inLaneCalls = 0;
    let documentsReads = 0;
    let mindsReads = 0;
    const emptyPlan = {
      entries: [],
      listings: [],
      indexText: "",
      narrowed: () => emptyPlan,
      renderIndex: () => "",
    };
    const savedById = new Map(
      convIds.map((id) => [
        id,
        {
          pairingId: "pair-1",
          mindId: `mind-${id}`,
          plan: emptyPlan,
          libraryDir: `/tmp/${id}`,
          usedAt: 1,
        },
      ]),
    );
    const watch = createConversationFilesReachWatch({
      settleMs: 0,
      sync: {
        plannedIds: () => convIds,
        inFlightIds: () => [],
        byUse: (ids: readonly string[]) => [...ids],
        inUse: () => false,
        saved: (id: string) => savedById.get(id),
        changedMeanwhile: () => {},
        removalWaits: () => () => {},
        inLane: async (_id: string, fn: () => Promise<void>) => {
          inLaneCalls += 1;
          if (inLaneCalls === 1) {
            firstGate.reached();
            await firstGate.shut;
          }
          await fn();
        },
        inSlot: async <T>(fn: () => Promise<T>) => fn(),
        replacePlan: () => {},
        clear: async () => {},
        clearInTurn: async () => {},
        cancelAsked: () => {},
        prepare: async () => ({}) as never,
        readDocumentText: () => "",
      } as never,
      source: {
        documents: () => {
          documentsReads += 1;
          return [];
        },
        minds: () => {
          mindsReads += 1;
          return [];
        },
        store: {} as never,
        readNoteText: () => "",
      } as never,
      agents: {
        conversationReach: () => ({
          documentIds: new Set<string>(),
          mindIds: new Set<string>(),
          folderIds: new Set<string>(),
          notSharedCount: 0,
          nothingShared: false,
          ownNoteReachable: true,
        }),
      },
    });

    // Trigger initial sweep and pause on the first idle conversation.
    watch.changed();
    await firstGate.at;
    // Fire 15 more change batches while the first sweep is in flight.
    for (let i = 0; i < 15; i += 1) {
      watch.changed();
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    firstGate.open();
    await new Promise((resolve) => setTimeout(resolve, 30));
    watch.close();

    // At most 2 full sweeps (initial + 1 coalesced pass), never 16 x 10 = 160.
    expect(inLaneCalls).toBeLessThanOrEqual(20);
    expect(documentsReads).toBe(0);
    expect(mindsReads).toBe(0);
  });

  // protects=workWall short-circuits hasWallOutside without per-Note DB queries when no walled folder exists (#4392); fails_when=listing Notes calls folderOfNote for every untitled Note even with zero walled folders
  it("workWall skips per-Note folder lookups when no walled folder exists", () => {
    let folders: { id: string; name: string; keepInside: boolean }[] = [
      { id: "f-open", name: "Open", keepInside: false },
    ];
    let folderOfNoteCalls = 0;
    const wall = createWorkWall({
      library: () => ({
        folders: () => folders,
        wallOf: (folderId) => folders.find((f) => f.id === folderId && f.keepInside)?.id ?? null,
        wallsOf: () => new Map(folders.map((f) => [f.id, f.keepInside ? f.id : null])),
        treeDocumentIds: () => [],
        allTreeDocumentIds: () => [],
        assign: () => {},
      }),
      documents: { ids: () => [], getMany: () => [] },
      linkedFolders: { subtree: () => [] },
      ownFiles: { writtenFrom: () => [] },
      folderOfNote: (mindId) => {
        folderOfNoteCalls += 1;
        return mindId === "inside" ? "f-wall" : "f-open";
      },
      folderOfTurn: () => null,
      unscopedDocuments: () => null,
      readableNote: () => true,
      askedQuestion: () => null,
    });

    expect(wall.hasAnyWall()).toBe(false);
    for (let i = 0; i < 50; i += 1) {
      expect(wall.hasWallOutside(`note-${i}`)).toBe(false);
    }
    expect(folderOfNoteCalls).toBe(0);

    // Once a walled folder exists, hasWallOutside still checks Notes accurately.
    folders = [
      { id: "f-open", name: "Open", keepInside: false },
      { id: "f-wall", name: "Secret", keepInside: true },
    ];
    expect(wall.hasAnyWall()).toBe(true);
    expect(wall.hasWallOutside("inside")).toBe(false);
    expect(wall.hasWallOutside("outside")).toBe(true);
    expect(folderOfNoteCalls).toBe(2);
  });
});
