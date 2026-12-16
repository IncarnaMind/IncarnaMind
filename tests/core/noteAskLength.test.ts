/**
 * Note conversation request length limits (#822):
 * - Typed text limit is shared at MAX_NOTE_ASK_CHARS (20,000).
 * - App-composed requests (fix, fix all, web-search, update-citation, meeting-notes, card-followup)
 *   are built whole in the core without cutting and without counting app framing against 20,000.
 * - A composed request exceeding the connected program's whole-request bound (`requestBytesFor`) is
 *   refused before sending with plain words, nothing sent and nothing cut.
 */
import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import { formatAcpFirstPrompt } from "../../src/core/agents/acpFirstPrompt";
import type { AskedSentence, NoteTurnEvent } from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { MAX_NOTE_ASK_CHARS } from "../../src/shared/noteAsk";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";

function instantRunner(prompts: string[], fullBytes?: number[]): OwnAiRunner {
  return {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client: string) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      prompts.push(request.prompt);
      if (fullBytes) {
        fullBytes.push(
          new TextEncoder().encode(formatAcpFirstPrompt(request.instructions, request.prompt))
            .length,
        );
      }
      request.started?.();
      return { kind: "finished", reply: "Done." };
    },
  };
}

async function setupCore(client: "claude-code" | "antigravity" = "claude-code") {
  const dataDir = await createTempDataFolder();
  const prompts: string[] = [];
  const fullBytes: number[] = [];
  const core = startCore(dataDir, {
    ownAi: instantRunner(prompts, fullBytes),
    agents: {
      socketPath: agentSocketPath(dataDir),
      launcher: { command: process.execPath, args: [] },
      version: "0.0.0-test",
    },
  });
  const folder = await core.createLibraryGroup({ name: "Audit", description: "" });
  const mind = await core.createMind({ title: "Audit Note", folderId: folder.id });
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: client === "antigravity" ? "Antigravity" : "Claude Code",
    client,
    folderIds: [folder.id],
    propose: true,
  });
  await core.allowDataFlow("agents", `agent:${pairing.id}`);
  await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
  return { core, dataDir, folder, pairing, mind, prompts, fullBytes };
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

function makeQuote300(index: number, language: "en" | "zh-CN"): string {
  const prefix =
    language === "en"
      ? `Quote #${index + 1} [Q-${index + 1}]: `
      : `引文第${index + 1}条[Q-${index + 1}]：`;
  const fill =
    language === "en"
      ? "audited consolidated revenue and operating margin schedule "
      : "经审计合并营业收入及营业利润率附表明细数据记录";
  const body = fill.repeat(Math.ceil(300 / fill.length));
  const full = `${prefix}${body}`;
  return `${full.slice(0, 294)}END${String(index + 1).padStart(3, "0")}`;
}

function makeFlaggedSentences(count: number, language: "en" | "zh-CN"): AskedSentence[] {
  return Array.from({ length: count }, (_, index) => {
    const quote = makeQuote300(index, language);
    return language === "en"
      ? {
          sentence: `Sentence ${index + 1} reports consolidated quarterly revenue of $${120 + index}.4 million across regional subsidiaries [S-${index + 1}].`,
          verdict: index % 2 === 0 ? "contradicted" : "overstated",
          checkId: `check-${index + 1}`,
          quote,
        }
      : {
          sentence: `第 ${index + 1} 句称合并季度营业收入为 ${120 + index}.4 亿元且各地区子公司毛利率同比提升 [S-${index + 1}]。`,
          verdict: index % 2 === 0 ? "contradicted" : "overstated",
          checkId: `check-zh-${index + 1}`,
          quote,
        };
  });
}

describe("Note conversation request length limits (#822)", () => {
  // protects=Fix all with 132 flagged English sentences each carrying a 300-character quote delivers every sentence and every quote whole to the AI program (#822); fails_when=fix all is refused for length, truncated to 30 sentences, or clips any sentence or quote
  it("sends Fix all with 132 English sentences and 300-character quotes whole", async () => {
    const { core, mind, pairing, prompts } = await setupCore("claude-code");
    try {
      const sentences = makeFlaggedSentences(132, "en");
      for (const each of sentences) expect(each.quote?.length).toBe(300);

      await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        words: "",
        fixAsk: true,
        fix: { sentences, language: "en" },
      });
      expect(prompts).toHaveLength(1);
      const delivered = prompts[0] ?? "";
      for (const each of sentences) {
        expect(delivered).toContain(each.sentence);
        expect(delivered).toContain(each.quote ?? "");
      }
    } finally {
      core.close();
    }
  });

  // protects=Fix all with 132 flagged Chinese sentences each carrying a 300-character quote delivers every sentence and every quote whole to the AI program (#822); fails_when=Chinese fix all is refused for length, truncated to 30 sentences, or clips any sentence or quote
  it("sends Fix all with 132 Chinese sentences and 300-character quotes whole", async () => {
    const { core, mind, pairing, prompts } = await setupCore("claude-code");
    try {
      const sentences = makeFlaggedSentences(132, "zh-CN");
      for (const each of sentences) expect(each.quote?.length).toBe(300);

      await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        words: "",
        fixAsk: true,
        fix: { sentences, language: "zh-CN" },
      });
      expect(prompts).toHaveLength(1);
      const delivered = prompts[0] ?? "";
      for (const each of sentences) {
        expect(delivered).toContain(each.sentence);
        expect(delivered).toContain(each.quote ?? "");
      }
    } finally {
      core.close();
    }
  });

  // protects=app-composed web search, citation update, and meeting notes send 5,000-character sentences, quotes, and titles whole without cutting (#822); fails_when=any composed request is refused or truncated
  it("sends web search, citation update, and meeting notes with 5,000-character parts whole", async () => {
    const { core, mind, pairing, prompts } = await setupCore("claude-code");
    try {
      const longSentence = `START-S ${"consolidated financial statement sentence ".repeat(125)}END-S`;
      const longQuote = `START-Q ${"updated source passage wording ".repeat(162)}END-Q`;
      const longTitle = `START-T ${"Quarterly Board Audit Review ".repeat(175)}END-T`;
      expect(longSentence.length).toBeGreaterThan(5000);
      expect(longQuote.length).toBeGreaterThan(5000);
      expect(longTitle.length).toBeGreaterThan(5000);

      await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        words: "",
        composed: { kind: "web-search", sentence: longSentence, language: "en" },
      });
      expect(prompts[0]).toContain(longSentence);

      await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        words: "",
        fixAsk: true,
        purpose: { kind: "update-citation" },
        composed: {
          kind: "update-citation",
          sentence: longSentence,
          documentName: longTitle,
          newQuote: longQuote,
          language: "en",
        },
      });
      expect(prompts[1]).toContain(longSentence);
      expect(prompts[1]).toContain(longTitle);
      expect(prompts[1]).toContain(longQuote);

      await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        words: "",
        purpose: { kind: "meeting-notes" },
        composed: {
          kind: "meeting-notes",
          memo: false,
          templateTitle: longTitle,
          language: "en",
        },
      });
      expect(prompts[2]).toContain(longTitle);
    } finally {
      core.close();
    }
  });

  // protects=Change Card follow-up measures only the User's typed words against 20,000 while sending app-composed summary whole (#822); fails_when=long summary triggers error.noteAsk.tooLong or typed text over 20,000 is accepted
  it("keeps Change Card follow-up summary whole and checks only typed text against 20,000", async () => {
    const { core, mind, pairing, prompts } = await setupCore("claude-code");
    try {
      const longSummary = `SUMMARY-START ${"proposed rewrite detail ".repeat(220)}SUMMARY-END`;
      expect(longSummary.length).toBeGreaterThan(5000);
      const exact20k = `${"t".repeat(MAX_NOTE_ASK_CHARS - 3)}END`;
      expect(exact20k.length).toBe(MAX_NOTE_ASK_CHARS);

      await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        words: "",
        composed: {
          kind: "card-followup",
          change: longSummary,
          request: exact20k,
          language: "en",
        },
      });
      expect(prompts[0]).toContain(longSummary);
      expect(prompts[0]).toContain(exact20k);

      await expect(
        core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "",
          composed: {
            kind: "card-followup",
            change: "Short change",
            request: "u".repeat(MAX_NOTE_ASK_CHARS + 1),
            language: "en",
          },
        }),
      ).rejects.toThrow(InvalidInputError);
    } finally {
      core.close();
    }
  });

  // protects=User-typed Note requests pin the literal 20,000-character limit (20,000 sent whole, 20,001 refused with error.noteAsk.tooLong max=20000) and selection quotes refuse 20,001 with error.agent.selectionTooLong (#822); fails_when=the limit reverts to 4,000, 20,000 is refused, or 20,001 is accepted
  it("pins literal 20,000 limit: accepts 20,000 typed characters whole and refuses 20,001", async () => {
    expect(MAX_NOTE_ASK_CHARS).toBe(20_000);
    const { core, mind, pairing, prompts } = await setupCore("claude-code");
    try {
      const exact = `HEAD-${"a".repeat(19_991)}-END`;
      expect(exact.length).toBe(20_000);
      await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        words: exact,
      });
      expect(prompts[0]).toContain(exact);

      let caught: unknown;
      try {
        await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "a".repeat(20_001),
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(InvalidInputError);
      expect((caught as InvalidInputError).wording).toEqual({
        key: "error.noteAsk.tooLong",
        values: { max: 20_000 },
      });

      let quoteErr: unknown;
      try {
        await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "Explain this.",
          quote: "q".repeat(20_001),
        });
      } catch (error) {
        quoteErr = error;
      }
      expect(quoteErr).toBeInstanceOf(InvalidInputError);
      expect((quoteErr as InvalidInputError).wording).toEqual({
        key: "error.agent.selectionTooLong",
      });
    } finally {
      core.close();
    }
  });

  // protects=a composed request over the connected program's host request bound (Antigravity 160,000 UTF-8 bytes) is refused before sending with plain words, nothing sent and nothing cut (#822); fails_when=the oversized request is sent, cut, or creates a turn
  it("refuses a composed request over the program's bound before sending, with nothing sent", async () => {
    const { core, mind, pairing, prompts } = await setupCore("antigravity");
    try {
      // 170 Chinese sentences with 300-char Chinese quotes (~183 kB UTF-8 with instructions)
      // exceed Antigravity's 160,000-byte whole-request bound.
      const tooManyZh = makeFlaggedSentences(170, "zh-CN");
      let fixErr: unknown;
      try {
        await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "",
          fixAsk: true,
          fix: { sentences: tooManyZh, language: "zh-CN" },
        });
      } catch (error) {
        fixErr = error;
      }
      expect(fixErr).toBeInstanceOf(InvalidInputError);
      expect((fixErr as InvalidInputError).wording).toEqual({
        key: "error.noteAsk.fixAllTooMuchForProgram",
        values: { agent: "Antigravity" },
      });
      expect(prompts).toHaveLength(0);
      expect(await core.noteTurnsForMind(mind.id)).toHaveLength(0);

      // Non-fix-all composed request over 160,000 bytes also refuses cleanly before sending.
      const hugeSentence = "a".repeat(160_000);
      let webErr: unknown;
      try {
        await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "",
          composed: { kind: "web-search", sentence: hugeSentence, language: "en" },
        });
      } catch (error) {
        webErr = error;
      }
      expect(webErr).toBeInstanceOf(InvalidInputError);
      expect((webErr as InvalidInputError).wording).toEqual({
        key: "error.noteAsk.tooMuchForProgram",
        values: { agent: "Antigravity" },
      });
      expect(prompts).toHaveLength(0);
      expect(await core.noteTurnsForMind(mind.id)).toHaveLength(0);
    } finally {
      core.close();
    }
  });

  // protects=host request bound measures the actual prompt sent including Folder parts and Note Search scope so no accepted request crosses Antigravity's 160,000-byte bound (#822); fails_when=folder/scope lines push an accepted request past 160,000 bytes
  it("measures folder and scope parts against Antigravity's 160,000-byte bound", async () => {
    const { core, dataDir, folder, pairing, prompts, fullBytes } = await setupCore("antigravity");
    try {
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(
          dataDir,
          "Annual Financial Audit Schedule With Long Descriptive Title.txt",
          "Audited annual consolidated revenue was $125.4 million in FY2025.",
        ),
      ]);
      if (!doc) throw new Error("Expected processed Document");
      await core.moveToFolder({ documentIds: [doc.id], mindIds: [], folderId: folder.id });
      const scopedMind = await core.createMind({
        title: "Scoped Audit Note",
        folderId: folder.id,
        scope: { folderIds: [folder.id], tagIds: [], documentIds: [doc.id] },
      });

      // Measure baseline overhead with a short request first, then build one that would fit
      // without folder/scope (~159,900 B) yet crosses 160,000 B with them.
      await askAndLand(core, {
        mindId: scopedMind.id,
        pairingId: pairing.id,
        words: "",
        composed: { kind: "web-search", sentence: "x", language: "en" },
      });
      const baseBytes = fullBytes[0] ?? 0;
      expect(baseBytes).toBeGreaterThan(0);

      // Exact ceiling: 1 byte under 160,000 must succeed and arrive strictly under 160,000 bytes.
      const maxFittingLen = 160_000 - baseBytes;
      await askAndLand(core, {
        mindId: scopedMind.id,
        pairingId: pairing.id,
        words: "",
        composed: { kind: "web-search", sentence: "x".repeat(maxFittingLen), language: "en" },
      });
      expect(fullBytes[1]).toBe(159_999);

      // 1 byte over (would fit bare prompt without folder/scope) must refuse before sending.
      const beforeCount = prompts.length;
      let err: unknown;
      try {
        await core.askInNote({
          mindId: scopedMind.id,
          pairingId: pairing.id,
          words: "",
          composed: {
            kind: "web-search",
            sentence: "x".repeat(maxFittingLen + 1),
            language: "en",
          },
        });
      } catch (error) {
        err = error;
      }
      expect(err).toBeInstanceOf(InvalidInputError);
      expect((err as InvalidInputError).wording).toEqual({
        key: "error.noteAsk.tooMuchForProgram",
        values: { agent: "Antigravity" },
      });
      expect(prompts).toHaveLength(beforeCount);
    } finally {
      core.close();
    }
  });
});
