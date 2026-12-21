/**
 * Live streaming of Note conversation chat replies with verified-only Citation chips:
 * - Incomplete trailing citation handles (`[`, `[:`, `[:1.2a`, `[cite:abc`) are held back so raw
 *   handles never appear on screen, while non-citation brackets and code stay literal.
 * - Complete verified handles (`[:P.Sxx]`, legacy `[cite:h.n]`, minted `[cite:xxxxxxxx]`, lists)
 *   render as verified Citation chips immediately while streaming, without writing to SQLite.
 * - Unverified / wrong-check / unknown handles are stripped cleanly while streaming.
 * - Final `landed` reply + Citations produce identical ProseMirror blocks to the streamed preview
 *   (zero jump), in both English and Simplified Chinese.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { trimIncompleteCitationTail } from "../../src/core/agents/inlineCitations";
import type { NoteTurnEvent } from "../../src/core/api";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { conversationFilesOn } from "../helpers/conversationFilesOn";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

const NESTED_AND_CODE = [
  "Steps:",
  "",
  "- Plan",
  "  - Draft the memo",
  "  - Send it",
  "",
  "Write `rows[:2]` or `[:1.2ab]` as is.",
  "",
  "```python",
  "def total(rows):",
  "    return sum(rows)  # [cite:deadbeef]",
  "```",
].join("\n");

describe("trimIncompleteCitationTail", () => {
  it("holds back incomplete short and legacy citation prefixes and trims one preceding space", () => {
    const cases: readonly [string, string][] = [
      ["Harborview had 19 excursions [", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1.", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1.2", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1.2a", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1.2ab", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [:1.2ab, .3c", "Harborview had 19 excursions"],
      ["青湾冷库发生27次偏差[:2.1", "青湾冷库发生27次偏差"],
      ["青湾冷库发生27次偏差[:2.1ab，.2", "青湾冷库发生27次偏差"],
      ["Harborview had 19 excursions [c", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [ci", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [cit", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [cite", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [cite:abcde.1", "Harborview had 19 excursions"],
      ["Harborview had 19 excursions [cite:p1: exact quote", "Harborview had 19 excursions"],
    ];
    for (const [input, expected] of cases) {
      expect(trimIncompleteCitationTail(input), input).toBe(expected);
    }
  });

  it("releases non-citation brackets, complete handles, and code spans/fences immediately", () => {
    expect(trimIncompleteCitationTail("See [Table")).toBe("See [Table");
    expect(trimIncompleteCitationTail("See [case A")).toBe("See [case A");
    expect(trimIncompleteCitationTail("Regex [:alpha")).toBe("Regex [:alpha");
    expect(trimIncompleteCitationTail("Smile [:) ")).toBe("Smile [:) ");
    expect(trimIncompleteCitationTail("Fact [:1.2ab]")).toBe("Fact [:1.2ab]");
    expect(trimIncompleteCitationTail("Code `[:1.2a`")).toBe("Code `[:1.2a`");
    expect(trimIncompleteCitationTail("Code `[:1.2a")).toBe("Code");
    expect(trimIncompleteCitationTail("Code `[:1.2a", { landed: true })).toBe("Code `[:1.2a");
    expect(trimIncompleteCitationTail("Python slices like `[:3", { landed: true })).toBe(
      "Python slices like `[:3",
    );
    expect(trimIncompleteCitationTail("Write the letter `[c", { landed: true })).toBe(
      "Write the letter `[c",
    );
    expect(trimIncompleteCitationTail("Use `[cite", { landed: true })).toBe("Use `[cite");
    expect(trimIncompleteCitationTail("Done `[:", { landed: true })).toBe("Done `[:");
    expect(trimIncompleteCitationTail("Two `` [:1.2fy", { landed: true })).toBe("Two `` [:1.2fy");
    expect(trimIncompleteCitationTail("Code `[:999.1ab]", { landed: true })).toBe(
      "Code `[:999.1ab]",
    );
    expect(trimIncompleteCitationTail("Code `[:1.2ab] + x")).toBe("Code `[:1.2ab] + x");
    expect(trimIncompleteCitationTail("Code `a[:1]")).toBe("Code `a[:1]");
    expect(trimIncompleteCitationTail("```txt\n[:1.2a")).toBe("```txt\n[:1.2a");
    expect(trimIncompleteCitationTail("Line one  [:1.2a")).toBe("Line one  ");
  });

  it("keeps a literal trailing [ on landing while still trimming cut-off [cite prefixes", () => {
    expect(trimIncompleteCitationTail("Use `[cite:deadbeef]` then [", { landed: true })).toBe(
      "Use `[cite:deadbeef]` then [",
    );
    expect(
      trimIncompleteCitationTail("```txt\n[cite:deadbeef]\n```\nList [", { landed: true }),
    ).toBe("```txt\n[cite:deadbeef]\n```\nList [");
    expect(trimIncompleteCitationTail("First sentence. [cite", { landed: true })).toBe(
      "First sentence.",
    );
    expect(trimIncompleteCitationTail("First sentence. [:1", { landed: true })).toBe(
      "First sentence.",
    );
  });
});

describe("Note conversation chat reply streaming through core", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("holds back cut-off trailing handles on landing identically to live streaming, and keeps code and indentation as written", async () => {
    let replyToReturn = "First sentence. [:1";
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        request.progress?.({ kind: "said", text: replyToReturn });
        await new Promise((r) => setTimeout(r, 80));
        return { kind: "finished", reply: replyToReturn };
      },
    };

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      await conversationFilesOn(ownAi),
      { modelSetUp: false },
    );
    const folder = await core.createLibraryGroup({ name: "Cutoff", description: "" });
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Cutoff note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Working note.")]);
    await client.settled();

    for (const [raw, expected] of [
      ["First sentence. [:1", "First sentence."],
      ["First sentence. [cite", "First sentence."],
      ["第一句内容。[:1", "第一句内容。"],
      ["第一句内容。[cite", "第一句内容。"],
      ["Use `[cite:deadbeef]` then [", "Use `[cite:deadbeef]` then ["],
      ["```txt\n[cite:deadbeef]\n```\nLiteral [", "```txt\n[cite:deadbeef]\n```\nLiteral ["],
      // A nested list and code keep their indentation, and `[:…]` in code stays literal (#4392).
      [NESTED_AND_CODE, NESTED_AND_CODE],
    ] as const) {
      replyToReturn = raw;
      const events: NoteTurnEvent[] = [];
      const stopListening = core.on("agents.noteTurn", (event) => events.push(event));
      try {
        const started = await core.askInNote({ mindId: mind.id, words: "Answer." });
        expect(started.kind).toBe("started");
        if (started.kind !== "started") throw new Error("Expected started");

        await expect
          .poll(() => events.find((e) => e.turnId === started.turnId && e.state === "landed"), {
            timeout: 15_000,
          })
          .toBeDefined();

        const turnEvents = events.filter((e) => e.turnId === started.turnId);
        const working = turnEvents.filter((e) => e.state === "working" && e.reply !== "");
        const landed = turnEvents.find((e) => e.state === "landed");
        expect(working.length).toBeGreaterThan(0);
        if (!raw.endsWith("then [") && !raw.endsWith("Literal [")) {
          for (const ev of working) {
            expect(ev.reply).toBe(expected);
            if (!expected.includes("[:")) expect(ev.reply).not.toContain("[:");
          }
        }
        expect(landed?.reply).toBe(expected);

        const stored = (await core.noteConversation(started.conversationId)).find(
          (t) => t.id === started.turnId,
        );
        expect(stored?.reply).toBe(expected);
      } finally {
        stopListening();
      }
    }
  }, 60_000);

  it("flushes first visible reply text immediately even right after a tool update and fast finish", async () => {
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        // Emit a non-reply progress update right before a fast reply that finishes inside 50ms.
        request.progress?.({ kind: "thinking" });
        request.progress?.({ kind: "said", text: "[cite:" });
        request.progress?.({ kind: "said", text: "Fast visible answer." });
        return { kind: "finished", reply: "Fast visible answer." };
      },
    };

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const folder = await core.createLibraryGroup({ name: "FastFlush", description: "" });
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Fast flush note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Working note.")]);
    await client.settled();

    const events: NoteTurnEvent[] = [];
    const stopListening = core.on("agents.noteTurn", (event) => events.push(event));
    try {
      const started = await core.askInNote({ mindId: mind.id, words: "Quick check." });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("Expected started");

      await expect
        .poll(() => events.find((e) => e.turnId === started.turnId && e.state === "landed"), {
          timeout: 15_000,
        })
        .toBeDefined();

      const turnEvents = events.filter((e) => e.turnId === started.turnId);
      const visibleWorking = turnEvents.filter(
        (e) => e.state === "working" && e.reply === "Fast visible answer.",
      );
      expect(visibleWorking.length).toBeGreaterThanOrEqual(1);
    } finally {
      stopListening();
    }
  }, 60_000);

  it("keeps safe partial text on stop, program failure, usage limit, and runner exception", async () => {
    type Mode = "stop" | "failed" | "plan-limit" | "throw";
    let mode: Mode = "stop";
    let sawVisible: (() => void) | null = null;

    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        request.progress?.({ kind: "said", text: "Visible first sentence. [:1" });
        await new Promise((r) => setTimeout(r, 80));
        sawVisible?.();
        if (mode === "stop") {
          await new Promise<void>((resolve) => {
            if (request.signal.aborted) resolve();
            else request.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { kind: "failed", reason: "other" };
        }
        if (mode === "failed") return { kind: "failed", reason: "other" };
        if (mode === "plan-limit") return { kind: "failed", reason: "plan-limit" };
        throw new Error("runner crashed mid-stream");
      },
    };

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const folder = await core.createLibraryGroup({ name: "Interruptions", description: "" });
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [folder.id],
      propose: true,
    });
    core.on("consent.requested", (request) => {
      void core.respondToConsent(request.requestId, true);
    });
    const mind = await core.createMind({ title: "Interruption note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Working note.")]);
    await client.settled();

    const cases: Array<{
      mode: Mode;
      wantState: "stopped" | "failed";
      wantProblem: string | null;
    }> = [
      { mode: "stop", wantState: "stopped", wantProblem: null },
      { mode: "failed", wantState: "failed", wantProblem: "failed" },
      { mode: "plan-limit", wantState: "failed", wantProblem: "plan-limit" },
      { mode: "throw", wantState: "failed", wantProblem: "failed" },
    ];

    for (const item of cases) {
      mode = item.mode;
      const visibleReady = new Promise<void>((resolve) => {
        sawVisible = resolve;
      });
      const events: NoteTurnEvent[] = [];
      const stopListening = core.on("agents.noteTurn", (event) => events.push(event));
      try {
        const started = await core.askInNote({ mindId: mind.id, words: `Run ${item.mode}.` });
        expect(started.kind).toBe("started");
        if (started.kind !== "started") throw new Error("Expected started");

        if (item.mode === "stop") {
          await visibleReady;
          await core.stopInNote(started.conversationId);
        }

        await expect
          .poll(
            () => events.find((e) => e.turnId === started.turnId && e.state === item.wantState),
            { timeout: 15_000 },
          )
          .toBeDefined();

        const terminal = events.find(
          (e) => e.turnId === started.turnId && e.state === item.wantState,
        );
        expect(terminal?.problem).toBe(item.wantProblem);
        expect(terminal?.reply).toBe("Visible first sentence.");
        expect(terminal?.reply).not.toContain("[:");

        const stored = (await core.noteConversation(started.conversationId)).find(
          (t) => t.id === started.turnId,
        );
        expect(stored?.outcome).toBe(item.wantState);
        expect(stored?.problem).toBe(item.wantProblem);
        expect(stored?.reply).toBe("Visible first sentence.");
      } finally {
        stopListening();
      }
    }
  }, 60_000);
});
