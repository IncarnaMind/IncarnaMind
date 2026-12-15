/**
 * App-composed requests sent into a Note's conversation must fit the 4,000-character limit on
 * their own so the User is never asked to shorten text the app wrote (#822).
 */
import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import { type AskedSentence, MAX_ASKED_SENTENCES, type NoteTurnEvent } from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { fixRequestWords, updateCitationRequestWords } from "../../src/shared/fixRequest";
import { MAX_NOTE_ASK_CHARS } from "../../src/shared/noteAsk";
import { createTempDataFolder, startCore } from "../helpers/core";

function instantRunner(prompts: string[]): OwnAiRunner {
  return {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client: string) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      prompts.push(request.prompt);
      request.started?.();
      return { kind: "finished", reply: "Done." };
    },
  };
}

async function setupCore() {
  const dataDir = await createTempDataFolder();
  const prompts: string[] = [];
  const core = startCore(dataDir, {
    ownAi: instantRunner(prompts),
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
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  await core.allowDataFlow("agents", `agent:${pairing.id}`);
  await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
  return { core, pairing, mind, prompts };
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

function makeFlaggedSentences(count: number, language: "en" | "zh-CN"): AskedSentence[] {
  return Array.from({ length: count }, (_, index) =>
    language === "en"
      ? {
          sentence: `Sentence ${index + 1} reports consolidated quarterly revenue of $${120 + index}.4 million across regional subsidiaries after intercompany eliminations and tax adjustments.`,
          verdict: index % 2 === 0 ? "contradicted" : "overstated",
          checkId: `check-${index + 1}`,
          quote: `In Table ${index + 1} of the audited financial statements, regional revenue for segment ${index + 1} totaled $${100 + index}.2 million prior to one-time restructuring charges.`,
        }
      : {
          sentence: `第 ${index + 1} 句称合并季度营业收入为 ${120 + index}.4 亿元，且各地区子公司在内部抵销与税务调整后的毛利率同比提升五个百分点并保持稳定增长。`,
          verdict: index % 2 === 0 ? "contradicted" : "overstated",
          checkId: `check-zh-${index + 1}`,
          quote: `经审计财务报表附注第 ${index + 1} 节显示，该分部在一次性重组费用之前的营业收入为 ${100 + index}.2 亿元，毛利率较上年同期略有下降。`,
        },
  );
}

describe("Note conversation request length limits (#822)", () => {
  // protects=app-composed Fix all requests with up to 30 flagged sentences from a large Note fit within MAX_NOTE_ASK_CHARS and never fail with error.noteAsk.tooLong (#822); fails_when=fixRequestWords or core.askInNote rejects a 30-sentence fix request for length
  it("accepts Fix all for 30 flagged English sentences from a large Note within 4,000 characters", async () => {
    const { core, mind, pairing } = await setupCore();
    try {
      const sentences = makeFlaggedSentences(MAX_ASKED_SENTENCES, "en");
      const words = fixRequestWords(sentences, "en");
      expect(words.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);

      const start = await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        words,
        fixAsk: true,
        fix: { sentences, language: "en" },
      });
      const turns = await core.noteTurnsForMind(mind.id);
      const turn = turns.find((each) => each.id === start.turnId);
      expect(turn).toBeDefined();
      expect(turn?.request.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
      expect(turn?.request).toContain("30");
    } finally {
      await core.close();
    }
  });

  // protects=app-composed Fix all requests in Chinese fit within MAX_NOTE_ASK_CHARS (#822); fails_when=Chinese Fix all request exceeds 4,000 characters or core refuses it
  it("accepts Fix all for 30 flagged Chinese sentences within 4,000 characters", async () => {
    const { core, mind, pairing } = await setupCore();
    try {
      const sentences = makeFlaggedSentences(MAX_ASKED_SENTENCES, "zh-CN");
      const words = fixRequestWords(sentences, "zh-CN");
      expect(words.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);

      const start = await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        words,
        fixAsk: true,
        fix: { sentences, language: "zh-CN" },
      });
      const turns = await core.noteTurnsForMind(mind.id);
      const turn = turns.find((each) => each.id === start.turnId);
      expect(turn?.request.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
      expect(turn?.request).toContain("30");
    } finally {
      await core.close();
    }
  });

  // protects=a single flagged 6,000-character sentence (e.g. a table row or long paragraph) is clipped cleanly by fixRequestWords and accepted by parseFixRequest (#822); fails_when=parseFixRequest or formatFixRequest throws error.noteAsk.tooLong on a sentence longer than 4,000 characters
  it("accepts Fix one for a 6,000-character table sentence with a quote", async () => {
    const { core, mind, pairing } = await setupCore();
    try {
      const longSentence = `Table summary: ${"Row entry with revenue and margin figures. ".repeat(150)}`;
      expect(longSentence.length).toBeGreaterThan(6000);
      const one: AskedSentence = {
        sentence: longSentence,
        verdict: "contradicted",
        checkId: "check-table",
        quote: "Audited source table states revenue was $42.1M. ".repeat(10),
      };
      const words = fixRequestWords([one], "en");
      expect(words.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
      expect(words).toContain("…");

      const start = await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        words,
        fixAsk: true,
        fix: { sentences: [one], language: "en" },
      });
      const turns = await core.noteTurnsForMind(mind.id);
      const turn = turns.find((each) => each.id === start.turnId);
      expect(turn?.request.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
      expect(turn?.request).toContain("…");
    } finally {
      await core.close();
    }
  });

  // protects=core.askInNote derives fix requests from input.fix rather than refusing raw input.words for length (#822); fails_when=core refuses a fix payload because input.words exceeded MAX_NOTE_ASK_CHARS
  it("derives fix turn text from input.fix without refusing oversized raw input.words", async () => {
    const { core, mind, pairing } = await setupCore();
    try {
      const sentences = makeFlaggedSentences(25, "en");
      const start = await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        words: "x".repeat(MAX_NOTE_ASK_CHARS + 500),
        fixAsk: true,
        fix: { sentences, language: "en" },
      });
      const turns = await core.noteTurnsForMind(mind.id);
      const turn = turns.find((each) => each.id === start.turnId);
      expect(turn?.request.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
    } finally {
      await core.close();
    }
  });

  // protects=the 4,000-character limit for User-typed requests stays unchanged in this PR (#822); fails_when=a plain User-typed request over 4,000 characters is accepted by core.askInNote
  it("keeps refusing plain User-typed requests over 4,000 characters", async () => {
    const { core, mind, pairing } = await setupCore();
    try {
      await expect(
        core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          words: "a".repeat(MAX_NOTE_ASK_CHARS + 1),
        }),
      ).rejects.toThrow(InvalidInputError);
    } finally {
      await core.close();
    }
  });

  // protects=updateCitationRequestWords strictly bounds its output even when the Document name itself is huge (#822); fails_when=a very long documentName pushes updateCitationRequestWords over 4,000 characters
  it("bounds updateCitationRequestWords even with a 4,000-character Document name", () => {
    const hugeName = `${"Annual-Consolidated-Financial-Report-".repeat(120)}.pdf`;
    const en = updateCitationRequestWords(
      {
        sentence: "Revenue grew 12% year over year. ".repeat(20),
        documentName: hugeName,
        newQuote: "Revenue grew 8% year over year. ".repeat(20),
      },
      "en",
    );
    const zh = updateCitationRequestWords(
      {
        sentence: "全年营收同比增长百分之十二。".repeat(30),
        documentName: hugeName,
        newQuote: "全年营收同比增长百分之八。".repeat(30),
      },
      "zh-CN",
    );
    expect(en.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
    expect(zh.length).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
  });
});
