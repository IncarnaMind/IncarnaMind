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
import { replyBlocks } from "../../src/shared/replyBlocks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

function extractSearchHandle(raw: unknown): string {
  const text =
    (raw as { content?: Array<{ text?: string }> })?.content
      ?.map((item) => item.text ?? "")
      .join("\n") ?? "";
  const match = text.match(/\[:[1-9]\d*\.[1-9]\d*[a-z]{2}\]/);
  if (!match?.[0]) {
    throw new Error(`Expected [:P.Sxx] handle in tool result, got: ${text.slice(0, 400)}`);
  }
  return match[0];
}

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
    expect(trimIncompleteCitationTail("Code `[:1.2a")).toBe("Code `[:1.2a");
    expect(trimIncompleteCitationTail("```txt\n[:1.2a")).toBe("```txt\n[:1.2a");
    expect(trimIncompleteCitationTail("Line one  [:1.2a")).toBe("Line one  ");
  });
});

describe("Note conversation chat reply streaming through core", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("streams English and Simplified Chinese replies with verified-only Citations, zero raw handles, and identical final blocks", async () => {
    let language: "en" | "zh" = "en";
    const ticks = () => new Promise<void>((resolve) => setTimeout(resolve, 70));

    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      async purge() {
        return true;
      },
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const found = await agent.callTool({
          name: "search",
          arguments: {
            query: language === "en" ? "Harborview excursions" : "青湾保税冷库",
            cited: true,
          },
        });
        const goodHandle = extractSearchHandle(found);
        const badHandle = "[:999.99zz]";

        const chunks =
          language === "en"
            ? [
                "Harborview recorded ",
                "19 cold-room excursions ",
                goodHandle.slice(0, 4),
                goodHandle.slice(4, -1),
                `${goodHandle.slice(-1)}. `,
                `Bogus ${badHandle.slice(0, 5)}`,
                `${badHandle.slice(5)} stays clean.`,
              ]
            : [
                "青湾保税冷库累计发生",
                "27次温控偏差",
                goodHandle.slice(0, 4),
                goodHandle.slice(4, -1),
                `${goodHandle.slice(-1)}，`,
                `无效引用${badHandle.slice(0, 5)}`,
                `${badHandle.slice(5)}已清理。`,
              ];

        let acc = "";
        for (const chunk of chunks) {
          acc += chunk;
          request.progress?.({ kind: "said", text: acc });
          await ticks();
        }
        return { kind: "finished", reply: acc };
      },
    };

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });

    const sources = await createSourceFolder();
    const [enDoc, zhDoc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Harborview.md",
        "# Harborview\n\nHarborview depot recorded 19 cold-room excursions in 2025.\n",
      ),
      await writeSourceFile(
        sources,
        "青湾冷库.md",
        "# 青湾保税冷库\n\n青湾保税冷库累计发生27次温控偏差，电费同比上升28.7%。\n",
      ),
    ]);
    if (!enDoc || !zhDoc) throw new Error("Documents were not added.");

    const folder = await core.createLibraryGroup({ name: "Field Study", description: "" });
    await core.assignDocumentGroup(enDoc.id, folder.id);
    await core.assignDocumentGroup(zhDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });

    const mind = await core.createMind({ title: "Streaming test", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Working note.")]);
    await client.settled();

    let conversationId: string | undefined;
    for (const lang of ["en", "zh"] as const) {
      language = lang;
      const events: NoteTurnEvent[] = [];
      const stopListening = core.on("agents.noteTurn", (event) => events.push(event));
      try {
        const started = await core.askInNote({
          mindId: mind.id,
          words: lang === "en" ? "Summarize Harborview." : "总结青湾冷库情况。",
          ...(conversationId ? { conversationId } : {}),
        });
        expect(started.kind).toBe("started");
        if (started.kind !== "started") throw new Error("Expected started");
        conversationId = started.conversationId;

        await expect
          .poll(() => events.find((e) => e.turnId === started.turnId && e.state === "landed"), {
            timeout: 15_000,
          })
          .toBeDefined();

        const turnEvents = events.filter((e) => e.turnId === started.turnId);
        const workingWithText = turnEvents.filter(
          (e) => e.state === "working" && e.reply.trim() !== "",
        );
        const landed = turnEvents.find((e) => e.state === "landed");
        expect(landed).toBeDefined();
        expect(workingWithText.length).toBeGreaterThanOrEqual(4);

        // No raw `[:` handle fragment or unverified handle ever reaches the UI while streaming.
        for (const ev of workingWithText) {
          expect(ev.reply).not.toContain("[:");
          expect(ev.reply).not.toContain("999.99");
          for (const c of ev.citations) {
            expect(c.citation.check).toBe("found");
          }
        }

        // First visible chunk appears before citations arrive, then verified citation chip appears
        // while still working, and bogus handle never adds a second citation.
        expect(workingWithText[0]?.citations).toHaveLength(0);
        const withVerifiedCite = workingWithText.filter((e) => e.citations.length === 1);
        expect(withVerifiedCite.length).toBeGreaterThan(0);
        expect(workingWithText.every((e) => e.citations.length <= 1)).toBe(true);

        // Last streamed state produces the EXACT same ProseMirror blocks as the final landed reply.
        const lastStreamed = workingWithText.at(-1);
        expect(lastStreamed).toBeDefined();
        if (lastStreamed && landed) {
          const streamedBlocks = replyBlocks(lastStreamed.reply, lastStreamed.citations, {
            streaming: true,
          });
          const landedBlocks = replyBlocks(landed.reply, landed.citations);
          expect(streamedBlocks).toEqual(landedBlocks);
        }
      } finally {
        stopListening();
      }
    }
  }, 60_000);
});
