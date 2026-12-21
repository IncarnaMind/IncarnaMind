import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DOMParser } from "linkedom";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import {
  antigravityDocLayout,
  lineByteOffsets,
  parseAntigravityReadHeader,
  resolveAntigravityRead,
} from "../../src/core/agents/antigravityReadCoverage";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { FILE_READ_EVENT_CLIENTS } from "../../src/core/agents/readCoverage";
import type { NoteTurnReading } from "../../src/core/api";
import { addDocToFolder, setupCoreWithFiles, waitTurnEnded } from "../helpers/conversationFiles";
import { createSourceFolder, writeSourceFile } from "../helpers/documents";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const bridge = new Proxy(
  {
    on: () => () => undefined,
    listApprovalRequests: () => Promise.resolve([]),
    listUserQuestions: () => Promise.resolve([]),
  },
  {
    get: (target, prop) =>
      prop in target ? target[prop as keyof typeof target] : () => Promise.resolve(undefined),
  },
);
vi.stubGlobal("window", Object.assign(page.defaultView ?? {}, { incarnamind: bridge }));
vi.stubGlobal("document", page);

function emitRead(
  progress: ((step: import("../../src/core/adapters").OwnAiProgress) => void) | undefined,
  id: string,
  relPath: string,
  state: "done" | "failed" | "refused",
  output?: string,
) {
  progress?.({
    kind: "own",
    id,
    action: { kind: "read", value: relPath, inFolder: true },
    state: "going",
  });
  progress?.({
    kind: "own",
    id,
    action: { kind: "read", value: relPath, inFolder: true },
    state,
    ...(output !== undefined && { output }),
  });
}

async function renderReadingLine(reading: NoteTurnReading, language: "en" | "zh-CN") {
  const { ReadingLine } = await import("../../src/renderer/src/components/noteAsk/ReadingLine");
  const { useAppStore } = await import("../../src/renderer/src/store");
  const prevSettings = useAppStore.getState().settings;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    useAppStore.setState({ settings: { ...(prevSettings as object), language } as never });
    flushSync(() => {
      root.render(createElement(ReadingLine, { reading }));
    });
    const summaryText = host.textContent ?? "";
    const button = host.querySelector("button");
    let popoverText = "";
    if (button) {
      flushSync(() => {
        button.click();
      });
      popoverText = host.textContent ?? "";
    }
    return { summaryText, popoverText, hasButton: button !== null };
  } finally {
    flushSync(() => {
      root.unmount();
    });
    host.remove();
    useAppStore.setState({ settings: prevSettings });
  }
}

describe("Antigravity read_file header parser and laid-out byte mapping (#4883)", () => {
  it("recognises the three recorded Antigravity 1.6.1 header forms and rejects unrecognised or invalid ones", () => {
    expect(FILE_READ_EVENT_CLIENTS.has("antigravity")).toBe(true);

    expect(parseAntigravityReadHeader("Showing lines 1-16 of 16\nbody")).toEqual({
      kind: "lines",
      startLine: 1,
      endLine: 16,
      totalLines: 16,
    });
    expect(parseAntigravityReadHeader("Showing lines 1-800 of 1199\nline 1")).toEqual({
      kind: "lines",
      startLine: 1,
      endLine: 800,
      totalLines: 1199,
    });
    expect(
      parseAntigravityReadHeader(
        "Partial read (lines 1-398 of 398). Showing bytes 0-46080 of 51298 in this line range, truncated at 46080 bytes.\nbody",
      ),
    ).toEqual({
      kind: "bytes",
      startLine: 1,
      endLine: 398,
      totalLines: 398,
      byteStart: 0,
      byteEnd: 46080,
      rangeBytes: 51298,
    });
    expect(
      parseAntigravityReadHeader(
        "Partial read (lines 1-398 of 398). Showing bytes 46080-51298 of 51298 in this line range",
      ),
    ).toEqual({
      kind: "bytes",
      startLine: 1,
      endLine: 398,
      totalLines: 398,
      byteStart: 46080,
      byteEnd: 51298,
      rangeBytes: 51298,
    });

    for (const bad of [
      undefined,
      "",
      "IncarnaMind Library index",
      "Showing lines 0-0 of 0",
      "Showing lines 20-10 of 20",
      "Showing lines 1-17 of 16",
      "Showing lines 1-16 of 16 (truncated)",
      "Lines 1-16 of 16",
      "Partial read (lines 1-398 of 398). Showing bytes 0-60000 of 51298 in this line range",
      "Partial read (lines 1-398 of 398). Showing bytes 50000-46080 of 51298 in this line range",
      "Partial read (lines 1-398 of 398). Showing bytes 0-0 of 0 in this line range",
    ]) {
      expect(parseAntigravityReadHeader(bad)).toBeNull();
    }
  });

  it("maps UTF-8 multibyte, trailing-newline, and CRLF laid-out files consistently across line and byte reads", () => {
    const text = "中文一行\n表情😀\nplain";
    const { offsets, eolBytes } = lineByteOffsets(text);
    // "中文一行\n" = 12 + 1 = 13 bytes; "表情😀\n" = 6 + 4 + 1 = 11 bytes (24); "plain" = 5 bytes (29).
    expect(offsets).toEqual([0, 13, 24, 29]);
    expect(eolBytes).toEqual([1, 1, 0]);
    expect(offsets[3]).toBe(Buffer.byteLength(text, "utf8"));

    const withNl = lineByteOffsets("alpha\nbeta\n");
    expect(withNl.offsets).toEqual([0, 6, 11]);
    expect(withNl.eolBytes).toEqual([1, 1]);

    // Trailing newline stripped on rangeBytes still resolves end to rangeEnd.
    const layout = antigravityDocLayout("aaaa\nbbbb\ncccc");
    const partA = resolveAntigravityRead(
      parseAntigravityReadHeader(
        "Partial read (lines 1-2 of 3). Showing bytes 0-6 of 9 in this line range, truncated",
      ),
      layout,
      undefined,
    );
    expect(partA).toEqual({
      kind: "part",
      unit: "bytes",
      part: { position: 0, start: 0, end: 6, requiredStart: 0, requiredEnd: 14 },
    });
    const partB = resolveAntigravityRead(
      parseAntigravityReadHeader(
        "Partial read (lines 1-2 of 3). Showing bytes 6-9 of 9 in this line range",
      ),
      layout,
      "bytes",
    );
    expect(partB).toEqual({
      kind: "part",
      unit: "bytes",
      part: { position: 0, start: 6, end: 10, requiredStart: 0, requiredEnd: 14 },
    });

    // Mismatched line count or rangeBytes fails closed to "unknown".
    expect(
      resolveAntigravityRead(
        parseAntigravityReadHeader("Showing lines 1-2 of 4"),
        layout,
        undefined,
      ),
    ).toEqual({ kind: "unknown" });
    expect(
      resolveAntigravityRead(
        parseAntigravityReadHeader(
          "Partial read (lines 1-2 of 3). Showing bytes 0-6 of 50 in this line range",
        ),
        layout,
        undefined,
      ),
    ).toEqual({ kind: "unknown" });

    // CRLF file where program counts LF-normalized bytes.
    const crlfLayout = antigravityDocLayout("aaaa\r\nbbbb\r\ncccc");
    expect(
      resolveAntigravityRead(
        parseAntigravityReadHeader(
          "Partial read (lines 1-2 of 3). Showing bytes 0-6 of 9 in this line range, truncated",
        ),
        crlfLayout,
        undefined,
      ),
    ).toEqual({
      kind: "part",
      unit: "lf-bytes",
      part: { position: 0, start: 0, end: 6, requiredStart: 0, requiredEnd: 14 },
    });
  });
});

describe("Antigravity Document read coverage end-to-end (#4883)", () => {
  // protects=Antigravity reading two whole files reports both Documents in English and Simplified Chinese rather than unknown; fails_when=Antigravity stays outside FILE_READ_EVENT_CLIENTS or whole reads report unknown
  it("reports two whole files read in English and Simplified Chinese and carries whole reads as earlier on the next turn", async () => {
    let scenario = "both";
    const { core, events, pairing } = await setupCoreWithFiles(
      async (_agent, request, folder) => {
        const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
        const rels = [...index.matchAll(/^- (library\/[^\s|]+)/gm)].map((m) => m[1] ?? "");
        const alphaRel = rels.find((r) => r.includes("Alpha")) ?? "";
        const betaRel = rels.find((r) => r.includes("Beta")) ?? "";
        if (scenario === "both") {
          const alphaLines =
            lineByteOffsets(await readFile(join(folder, alphaRel), "utf8")).offsets.length - 1;
          const betaLines =
            lineByteOffsets(await readFile(join(folder, betaRel), "utf8")).offsets.length - 1;
          emitRead(
            request.progress,
            "rf-1",
            alphaRel,
            "done",
            `Showing lines 1-${alphaLines} of ${alphaLines}\nAlpha body`,
          );
          emitRead(
            request.progress,
            "rf-2",
            betaRel,
            "done",
            `Showing lines 1-${betaLines} of ${betaLines}\nBeta body`,
          );
        } else if (scenario === "followup-beta") {
          const betaLines =
            lineByteOffsets(await readFile(join(folder, betaRel), "utf8")).offsets.length - 1;
          emitRead(
            request.progress,
            "rf-3",
            betaRel,
            "done",
            `Showing lines 1-${betaLines} of ${betaLines}\nBeta body`,
          );
        }
        return { kind: "finished", reply: "Read both Documents." };
      },
      { client: "antigravity" },
    );
    try {
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        core,
        await writeSourceFile(src, "Alpha.md", "Alpha berth depth is 11.4 metres.\nLine two."),
        folder.id,
      );
      await addDocToFolder(
        core,
        await writeSourceFile(src, "Beta.md", "Beta quay crane capacity is 45 tonnes.\nLine two."),
        folder.id,
      );
      const mind = await core.createMind({ title: "Harbour Note", folderId: folder.id });

      const s1 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Compare Alpha and Beta.",
      });
      const e1 = await waitTurnEnded(core, s1, events);
      expect(e1.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 2,
        readThisTurn: 2,
        partial: 0,
        untouched: 0,
      });
      expect(e1.reading?.documents.map((d) => [d.name, d.state])).toEqual([
        ["Alpha", "read"],
        ["Beta", "read"],
      ]);
      if (!e1.reading) throw new Error("Expected reading summary");

      const en = await renderReadingLine(e1.reading, "en");
      expect(en.summaryText).toContain("Read all 2 Documents");
      expect(en.hasButton).toBe(true);
      expect(en.popoverText).toContain("Alpha");
      expect(en.popoverText).toContain("Beta");

      const zh = await renderReadingLine(e1.reading, "zh-CN");
      expect(zh.summaryText).toContain("已完整阅读全部 2 个文档");
      expect(zh.hasButton).toBe(true);
      expect(zh.popoverText).toContain("Alpha");
      expect(zh.popoverText).toContain("Beta");

      // Follow-up turn in the same conversation remembers Alpha as "earlier" (matching other programs).
      scenario = "followup-beta";
      const s2 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: e1.conversationId,
        words: "Double-check Beta.",
      });
      const e2 = await waitTurnEnded(core, s2, events);
      expect(e2.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 2,
        readThisTurn: 1,
        readEarlier: 1,
        partial: 0,
      });
      expect(e2.reading?.documents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "Alpha", state: "earlier" }),
          expect.objectContaining({ name: "Beta", state: "read" }),
        ]),
      );
    } finally {
      await core.close();
    }
  });

  // protects=partial line reads (800-line cap) and partial byte reads (46,080-byte cap) count as partial until every part of the laid-out file is covered in any order, including mixed byte+line reads; fails_when=a single partial read counts as whole, gaps count as whole, or complete multi-part reads stay partial
  it("tracks 800-line and 46,080-byte partial reads, out-of-order completion, mixed byte+line reads, gaps, and cross-turn behavior", async () => {
    let scenario = "";
    let longLineCount = 0;
    let wideLineCount = 0;
    let wideByteCount = 0;
    let wideSplitLine = 0;
    let hugeLineCount = 0;
    let hugeFirst800Bytes = 0;

    const { core, events, pairing } = await setupCoreWithFiles(
      async (_agent, request, folder) => {
        const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
        const rels = [...index.matchAll(/^- (library\/[^\s|]+)/gm)].map((m) => m[1] ?? "");
        const longRel = rels.find((r) => r.includes("LongLines")) ?? "";
        const wideRel = rels.find((r) => r.includes("WideBytes")) ?? "";
        const hugeRel = rels.find((r) => r.includes("HugeBoth")) ?? "";

        if (longLineCount === 0) {
          const longText = await readFile(join(folder, longRel), "utf8");
          longLineCount = lineByteOffsets(longText).offsets.length - 1;
          const wideText = await readFile(join(folder, wideRel), "utf8");
          const wideLayout = lineByteOffsets(wideText);
          wideLineCount = wideLayout.offsets.length - 1;
          wideByteCount = wideLayout.offsets[wideLineCount] ?? 0;
          // Find the 1-based line containing byte 46080.
          wideSplitLine = wideLayout.offsets.findIndex((offset) => offset > 46080);
          const hugeText = await readFile(join(folder, hugeRel), "utf8");
          const hugeLayout = lineByteOffsets(hugeText);
          hugeLineCount = hugeLayout.offsets.length - 1;
          hugeFirst800Bytes = hugeLayout.offsets[800] ?? 0;
        }

        if (scenario === "lines-part-only") {
          emitRead(
            request.progress,
            "rf-l1",
            longRel,
            "done",
            `Showing lines 1-800 of ${longLineCount}\n...`,
          );
        } else if (scenario === "lines-rest-next-turn") {
          // Turn 2 reads only the second half: text partial reads do not carry over across turns on other programs.
          emitRead(
            request.progress,
            "rf-l2",
            longRel,
            "done",
            `Showing lines 801-${longLineCount} of ${longLineCount}\n...`,
          );
        } else if (scenario === "lines-reverse-complete") {
          emitRead(
            request.progress,
            "rf-lr1",
            longRel,
            "done",
            `Showing lines 801-${longLineCount} of ${longLineCount}\n...`,
          );
          emitRead(
            request.progress,
            "rf-lr2",
            longRel,
            "done",
            `Showing lines 1-800 of ${longLineCount}\n...`,
          );
        } else if (scenario === "lines-gap") {
          emitRead(
            request.progress,
            "rf-lg1",
            longRel,
            "done",
            `Showing lines 1-800 of ${longLineCount}\n...`,
          );
          emitRead(
            request.progress,
            "rf-lg2",
            longRel,
            "done",
            `Showing lines 802-${longLineCount} of ${longLineCount}\n...`,
          );
        } else if (scenario === "bytes-part-only") {
          emitRead(
            request.progress,
            "rf-b1",
            wideRel,
            "done",
            `Partial read (lines 1-${wideLineCount} of ${wideLineCount}). Showing bytes 0-46080 of ${wideByteCount} in this line range, truncated at 46080 bytes.\n...`,
          );
        } else if (scenario === "bytes-reverse-complete") {
          emitRead(
            request.progress,
            "rf-br1",
            wideRel,
            "done",
            `Partial read (lines 1-${wideLineCount} of ${wideLineCount}). Showing bytes 46080-${wideByteCount} of ${wideByteCount} in this line range.\n...`,
          );
          emitRead(
            request.progress,
            "rf-br2",
            wideRel,
            "done",
            `Partial read (lines 1-${wideLineCount} of ${wideLineCount}). Showing bytes 0-46080 of ${wideByteCount} in this line range, truncated.\n...`,
          );
        } else if (scenario === "bytes-then-lines-complete") {
          emitRead(
            request.progress,
            "rf-bm1",
            wideRel,
            "done",
            `Partial read (lines 1-${wideLineCount} of ${wideLineCount}). Showing bytes 0-46080 of ${wideByteCount} in this line range, truncated.\n...`,
          );
          emitRead(
            request.progress,
            "rf-bm2",
            wideRel,
            "done",
            `Showing lines ${wideSplitLine}-${wideLineCount} of ${wideLineCount}\n...`,
          );
        } else if (scenario === "bytes-then-lines-gap") {
          emitRead(
            request.progress,
            "rf-bg1",
            wideRel,
            "done",
            `Partial read (lines 1-${wideLineCount} of ${wideLineCount}). Showing bytes 0-46080 of ${wideByteCount} in this line range, truncated.\n...`,
          );
          emitRead(
            request.progress,
            "rf-bg2",
            wideRel,
            "done",
            `Showing lines ${wideSplitLine + 1}-${wideLineCount} of ${wideLineCount}\n...`,
          );
        } else if (scenario === "huge-both-mixed-order") {
          emitRead(
            request.progress,
            "rf-h1",
            hugeRel,
            "done",
            `Showing lines 801-${hugeLineCount} of ${hugeLineCount}\n...`,
          );
          emitRead(
            request.progress,
            "rf-h2",
            hugeRel,
            "done",
            `Partial read (lines 1-800 of ${hugeLineCount}). Showing bytes 46080-${hugeFirst800Bytes} of ${hugeFirst800Bytes} in this line range.\n...`,
          );
          emitRead(
            request.progress,
            "rf-h3",
            hugeRel,
            "done",
            `Partial read (lines 1-800 of ${hugeLineCount}). Showing bytes 0-46080 of ${hugeFirst800Bytes} in this line range, truncated.\n...`,
          );
        }
        return { kind: "finished", reply: "Checked." };
      },
      { client: "antigravity" },
    );

    try {
      const folder = await core.createLibraryGroup({ name: "LongDocs", description: "" });
      const src = await createSourceFolder();
      // 1,199+ lines, compact per line (hits 800-line limit).
      const longLinesBody = Array.from({ length: 1198 }, (_, i) => `Row ${i + 1}: 12`).join("\n");
      // 397 lines with Chinese UTF-8 text (~53KB, hits 46,080-byte limit while staying well under 800 lines).
      const wideBytesBody = Array.from(
        { length: 397 },
        (_, i) =>
          `第${String(i + 1).padStart(3, "0")}行：港口吞吐量与泊位核对记录数据内容补充说明条目数据长度测试段落样本附加核验文字记录`,
      ).join("\n");
      // >1,000 lines and >55KB in the first 800 lines (hits BOTH limits).
      const hugeBothBody = Array.from(
        { length: 1050 },
        (_, i) => `Line ${String(i + 1).padStart(4, "0")}: ${"berth-data ".repeat(7)}`,
      ).join("\n");

      await addDocToFolder(
        core,
        await writeSourceFile(src, "LongLines.md", longLinesBody),
        folder.id,
      );
      await addDocToFolder(
        core,
        await writeSourceFile(src, "WideBytes.md", wideBytesBody),
        folder.id,
      );
      await addDocToFolder(
        core,
        await writeSourceFile(src, "HugeBoth.md", hugeBothBody),
        folder.id,
      );
      const mind = await core.createMind({ title: "Long Note", folderId: folder.id });

      const run = async (name: string, conversationId: string | null = null) => {
        scenario = name;
        const started = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId,
          words: `Run ${name}`,
        });
        return waitTurnEnded(core, started, events);
      };

      // 1. First 800 lines only -> partial.
      const t1 = await run("lines-part-only");
      expect(longLineCount).toBeGreaterThanOrEqual(1199);
      expect(wideLineCount).toBeLessThan(800);
      expect(wideByteCount).toBeGreaterThan(46080);
      expect(hugeFirst800Bytes).toBeGreaterThan(46080);
      expect(t1.reading?.documents.find((d) => d.name === "LongLines")?.state).toBe("partial");
      expect(t1.reading).toMatchObject({ read: 0, partial: 1, untouched: 2 });

      // 2. Second half on the next turn stays partial (same as other programs' text reads).
      const t2 = await run("lines-rest-next-turn", t1.conversationId);
      expect(t2.reading?.documents.find((d) => d.name === "LongLines")?.state).toBe("partial");

      // 3. Reverse-order line halves in one turn -> read in full.
      const t3 = await run("lines-reverse-complete");
      expect(t3.reading?.documents.find((d) => d.name === "LongLines")?.state).toBe("read");

      // 4. Line gap (missing line 801) -> stays partial.
      const t4 = await run("lines-gap");
      expect(t4.reading?.documents.find((d) => d.name === "LongLines")?.state).toBe("partial");

      // 5. First 46,080 bytes only -> partial.
      const t5 = await run("bytes-part-only");
      expect(t5.reading?.documents.find((d) => d.name === "WideBytes")?.state).toBe("partial");

      // 6. Reverse-order byte halves -> read in full.
      const t6 = await run("bytes-reverse-complete");
      expect(t6.reading?.documents.find((d) => d.name === "WideBytes")?.state).toBe("read");

      // 7. Byte read followed by line read starting at the split line -> read in full.
      const t7 = await run("bytes-then-lines-complete");
      expect(t7.reading?.documents.find((d) => d.name === "WideBytes")?.state).toBe("read");

      // 8. Byte read followed by line read skipping the split line -> stays partial!
      const t8 = await run("bytes-then-lines-gap");
      expect(t8.reading?.documents.find((d) => d.name === "WideBytes")?.state).toBe("partial");

      // 9. Huge file hitting BOTH 800-line and 46,080-byte limits read in 3 parts out of order -> read in full.
      const t9 = await run("huge-both-mixed-order");
      expect(t9.reading?.documents.find((d) => d.name === "HugeBoth")?.state).toBe("read");
    } finally {
      await core.close();
    }
  });

  // protects=failed/refused reads count for nothing, command looks and unrecognised headers report unknown (never read), and incomplete Documents stay partial; fails_when=failed/refused reads count toward coverage, commands or unrecognised headers claim read, or incomplete copies claim read
  it("treats failed and refused reads as nothing, commands and unrecognised headers as unknown, and incomplete Documents as partial", async () => {
    let scenario = "";
    const { core, events, pairing } = await setupCoreWithFiles(
      async (_agent, request, folder) => {
        const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
        const rels = [...index.matchAll(/^- (library\/[^\s|]+)/gm)].map((m) => m[1] ?? "");
        const alphaRel = rels.find((r) => r.includes("Alpha")) ?? "";
        const betaRel = rels.find((r) => r.includes("Beta")) ?? "";
        const gammaRel = rels.find((r) => r.includes("Gamma")) ?? "";
        const alphaLines =
          lineByteOffsets(await readFile(join(folder, alphaRel), "utf8")).offsets.length - 1;

        if (scenario === "failed-and-refused") {
          emitRead(
            request.progress,
            "rf-ok",
            alphaRel,
            "done",
            `Showing lines 1-${alphaLines} of ${alphaLines}\nAlpha body`,
          );
          emitRead(request.progress, "rf-fail", betaRel, "failed", "Permission error");
          emitRead(request.progress, "rf-refuse", gammaRel, "refused");
        } else if (scenario === "partial-plus-failed") {
          emitRead(
            request.progress,
            "rf-p1",
            alphaRel,
            "done",
            `Showing lines 1-1 of ${alphaLines}\nLine 1`,
          );
          emitRead(
            request.progress,
            "rf-p2",
            alphaRel,
            "failed",
            `Showing lines 2-${alphaLines} of ${alphaLines}\nRest`,
          );
        } else if (scenario === "command-look") {
          emitRead(
            request.progress,
            "rf-c1",
            alphaRel,
            "done",
            `Showing lines 1-${alphaLines} of ${alphaLines}\nAlpha body`,
          );
          request.progress?.({
            kind: "own",
            id: "cmd-1",
            action: { kind: "command", value: `grep -n berth ${betaRel}` },
            state: "going",
          });
          request.progress?.({
            kind: "own",
            id: "cmd-1",
            action: { kind: "command", value: `grep -n berth ${betaRel}` },
            state: "done",
            output: "1:Beta quay crane capacity is 45 tonnes.",
          });
        } else if (scenario === "unrecognised-header") {
          emitRead(
            request.progress,
            "rf-u1",
            alphaRel,
            "done",
            "Unexpected header format v2\nAlpha body",
          );
        } else if (scenario === "missing-output") {
          emitRead(request.progress, "rf-m1", alphaRel, "done");
        }
        return { kind: "finished", reply: "Done." };
      },
      { client: "antigravity" },
    );
    try {
      const folder = await core.createLibraryGroup({ name: "Checks", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        core,
        await writeSourceFile(
          src,
          "Alpha.md",
          "Alpha berth depth is 11.4 metres.\nLine two.\nLine three.",
        ),
        folder.id,
      );
      await addDocToFolder(
        core,
        await writeSourceFile(src, "Beta.md", "Beta quay crane capacity is 45 tonnes."),
        folder.id,
      );
      await addDocToFolder(
        core,
        await writeSourceFile(src, "Gamma.md", "Gamma tidal window is 06:00 to 11:30."),
        folder.id,
      );
      const mind = await core.createMind({ title: "Check Note", folderId: folder.id });

      const run = async (name: string) => {
        scenario = name;
        const started = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: null,
          words: `Scenario ${name}`,
        });
        return waitTurnEnded(core, started, events);
      };

      // Failed and refused reads count for nothing and do not poison Alpha's valid read.
      const failedEnd = await run("failed-and-refused");
      expect(failedEnd.reading).toMatchObject({
        kind: "scope",
        total: 3,
        read: 1,
        partial: 0,
        untouched: 2,
      });
      expect(failedEnd.reading?.documents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "Alpha", state: "read" }),
          expect.objectContaining({ name: "Beta", state: "untouched" }),
          expect.objectContaining({ name: "Gamma", state: "untouched" }),
        ]),
      );

      // A failed read of the second part does not complete a partial read.
      const partialFailEnd = await run("partial-plus-failed");
      expect(partialFailEnd.reading?.documents.find((d) => d.name === "Alpha")?.state).toBe(
        "partial",
      );

      // A look by command turns the reading line into "unknown" (same as other programs).
      const cmdEnd = await run("command-look");
      expect(cmdEnd.reading?.kind).toBe("unknown");
      if (!cmdEnd.reading) throw new Error("Expected unknown reading");
      expect((await renderReadingLine(cmdEnd.reading, "en")).summaryText).toContain(
        "Couldn’t tell which Documents were read",
      );
      expect((await renderReadingLine(cmdEnd.reading, "zh-CN")).summaryText).toContain(
        "无法确定读取了哪些文档",
      );

      // Unrecognised first line -> "unknown", never "read".
      const unrecEnd = await run("unrecognised-header");
      expect(unrecEnd.reading?.kind).toBe("unknown");

      // Missing output on completed read -> "unknown", never "read".
      const missingEnd = await run("missing-output");
      expect(missingEnd.reading?.kind).toBe("unknown");

      // Incomplete Document stays "partial" even when its whole laid-out file was read.
      const { createRunReadTracker } = await import("../../src/core/agents/readCoverage");
      const { createAntigravityTurnReadCache, recordAntigravityDocumentRead } = await import(
        "../../src/core/agents/antigravityReadCoverage"
      );
      const tracker = createRunReadTracker();
      const recorded = recordAntigravityDocumentRead({
        tracker,
        cache: createAntigravityTurnReadCache(),
        documentId: "doc-inc",
        contentHash: "hash-inc",
        incomplete: true,
        output: "Showing lines 1-5 of 5\n[Not read: page 2]\nPage 1",
      });
      expect(recorded).toBe(true);
      const finalized = tracker.finalize({
        appScope: ["doc-inc"],
        resolveFolderDocuments: () => [],
        liveDocuments: () => ({
          readable: new Map([
            ["doc-inc", { id: "doc-inc", name: "Scan", contentHash: "hash-inc" }],
          ]),
          unreadable: new Map(),
        }),
      });
      expect(finalized.reading?.documents).toEqual([
        expect.objectContaining({ documentId: "doc-inc", state: "partial" }),
      ]);

      // Inconsistent totalLines across two calls for the same Document version fails closed.
      const mismatchTracker = createRunReadTracker();
      const mismatchCache = createAntigravityTurnReadCache();
      expect(
        recordAntigravityDocumentRead({
          tracker: mismatchTracker,
          cache: mismatchCache,
          documentId: "doc-m",
          contentHash: "hash-m",
          output: "Showing lines 1-800 of 1199\n...",
        }),
      ).toBe(true);
      expect(
        recordAntigravityDocumentRead({
          tracker: mismatchTracker,
          cache: mismatchCache,
          documentId: "doc-m",
          contentHash: "hash-m",
          output: "Showing lines 801-2000 of 2000\n...",
        }),
      ).toBe(false);
    } finally {
      await core.close();
    }
  });
});
