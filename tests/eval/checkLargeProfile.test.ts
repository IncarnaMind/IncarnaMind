/**
 * Offline dry-run, trace-metrics, and timeout tests for `check-large` (#4036):
 * - Runs `check-large` through `eval/ownAiLive/profile.ts --dry-run` on both a Note-conversation
 *   program (`antigravity`) and a background-Check program (`claude-code`).
 * - Verifies `readCheckTraceMetrics` captures draw-0 sentence count and bytes from
 *   `<preloaded-check-data>` in `program.send` as well as from `check_mind_yourself` tool calls.
 * - Verifies timeout + stop on both paths still reports marks that landed before time-out and
 *   prints which path ran in the report header.
 */
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  CHECK_LARGE_SENTENCES,
  type CheckLargeReport,
  renderCheckLargeMarkdown,
  runCheckLargeCase,
} from "../../eval/ownAiLive/checkLarge";
import { readCheckTraceMetrics } from "../../eval/ownAiLive/checkMarkMetrics";
import type { LiveCoreHost } from "../../eval/ownAiLive/hostTypes";
import {
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  type Document,
  MIND_CONTENT_FIELD,
  type NoteTurnEvent,
  type OwnAiCheckEnd,
} from "../../src/core/api";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(__dirname, "../..");

async function runCheckLargeProfile(
  args: string[],
): Promise<{ ok: boolean; stdout: string; report: CheckLargeReport; markdown: string }> {
  const temp = await mkdtemp(join(tmpdir(), "im-cl-"));
  const outMd = join(temp, "report.md");
  const outJson = join(temp, "report.json");
  try {
    let ok = true;
    let stdout = "";
    try {
      const res = await execFileAsync(
        process.execPath,
        [
          "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
          "--import",
          "./eval/ownAiLive/tsLoader.mjs",
          "eval/ownAiLive/profile.ts",
          ...args,
          "--dry-run",
          "--data-dir",
          temp,
          "--out",
          outMd,
        ],
        {
          cwd: REPO_ROOT,
          timeout: 180_000,
          maxBuffer: 10 * 1024 * 1024,
        },
      );
      stdout = res.stdout;
    } catch (err) {
      ok = false;
      stdout =
        String((err as { stdout?: string; stderr?: string }).stdout ?? "") +
        String((err as { stderr?: string }).stderr ?? "");
    }
    const markdown = await readFile(outMd, "utf8");
    const report = JSON.parse(await readFile(outJson, "utf8")) as CheckLargeReport;
    return { ok, stdout, report, markdown };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

function makeFakeTimeoutHost(options: { sealedCheck: boolean; onStop: () => void }): LiveCoreHost {
  const ydoc = new Y.Doc();
  const folderId = "folder-1";
  const mindId = "mind-1";
  const conversationId = "conv-1";
  const turnId = "turn-1";
  const docs: Document[] = [];
  let onOwnCheckListener: ((end: OwnAiCheckEnd) => void) | null = null;
  let onNoteTurnListener: ((ev: NoteTurnEvent) => void) | null = null;
  let onMindUpdateListener: ((ev: { mindId: string }) => void) | null = null;
  let chosenMode: "default" | "auto" | "plan" = "default";

  const writeSupportedMarks = (count: number) => {
    const fragment = ydoc.getXmlFragment(MIND_CONTENT_FIELD);
    let marked = 0;
    for (const child of fragment.toArray()) {
      if (marked >= count) break;
      if (!(child instanceof Y.XmlElement) || child.nodeName !== "paragraph") continue;
      const first = child.get(0);
      if (!(first instanceof Y.XmlText)) continue;
      const text = String(first.toString());
      const attrs: ClaimCheckAttributes = {
        id: `chk-${marked + 1}`,
        request: "req-1",
        action: "check-against-documents",
        state: "supported",
        reason: null,
        detail: null,
        providerId: null,
        modelId: null,
        text,
        evidence: null,
        says: "Confirmed by the register.",
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        scope: { folderId, widened: false },
        versions: [],
        excluded: [],
        checkedAt: new Date().toISOString(),
        outside: true,
      };
      ydoc.transact(() => {
        first.format(0, first.length, { [CLAIM_CHECK_MARK]: attrs });
      });
      marked += 1;
    }
    onMindUpdateListener?.({ mindId });
  };

  const makeTurnEvent = (state: NoteTurnEvent["state"]): NoteTurnEvent => ({
    conversationId,
    mindId,
    turnId,
    pairingId: "pairing-agy",
    state,
    doing: null,
    problem: null,
    reply: "",
    startedAt: new Date().toISOString(),
    applied: [],
    waiting: [],
    made: [],
    fresh: true,
    renewed: false,
    quiet: false,
    model: null,
    steps: [],
    documentsFound: 0,
    questions: [],
    mode: chosenMode,
    modeNew: false,
    queued: [],
    held: [],
    askedIn: null,
    citations: [],
    checkDoc: null,
  });

  const unimplemented = (name: string) => () => {
    throw new Error(`Unexpected fake host call: ${name}`);
  };

  return {
    addDocuments: async (paths) => {
      const ids: string[] = [];
      for (const p of paths) {
        const id = `doc-${docs.length + 1}`;
        const name = p.split("/").at(-1) ?? id;
        docs.push({
          id,
          name,
          kind: "markdown",
          status: "ready",
          contentHash: `hash-${docs.length + 1}`,
          sizeBytes: 100,
          pageCount: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          groupId: folderId,
          tags: [],
          origin: "copied",
        } as unknown as Document);
        ids.push(id);
      }
      return ids;
    },
    addLinkedFolder: unimplemented("addLinkedFolder"),
    listDocuments: async () => docs,
    readDocumentText: unimplemented("readDocumentText"),
    recheckCitation: unimplemented("recheckCitation"),
    createFolder: async () => folderId,
    assignDocumentGroup: async () => undefined,
    setAgentsEnabled: async () => undefined,
    setOwnAiProgram: async () => undefined,
    setCustomAcpCommand: async () => undefined,
    listNoteAgents: async () =>
      [
        {
          id: "pairing-agy",
          name: "Antigravity",
          client: "antigravity",
        },
      ] as unknown as Awaited<ReturnType<LiveCoreHost["listNoteAgents"]>>,
    noteModels: async () =>
      ({
        models: [],
        mode: chosenMode,
        chosen: true,
      }) as unknown as Awaited<ReturnType<LiveCoreHost["noteModels"]>>,
    createMind: async () => mindId,
    chooseNoteMode: async (_mindId, _convId, mode) => {
      if (mode) chosenMode = mode;
    },
    chooseNoteModel: async () => undefined,
    setLanguage: async () => undefined,
    askInNote: unimplemented("askInNote"),
    stopInNote: async () => {
      options.onStop();
      setTimeout(() => onNoteTurnListener?.(makeTurnEvent("stopped")), 10);
    },
    answerInNote: async () => undefined,
    noteTurnNow: async () => makeTurnEvent("working"),
    readMindSnapshot: async () =>
      ({
        mindId,
        state: Y.encodeStateAsUpdate(ydoc),
        version: 1,
      }) as unknown as Awaited<ReturnType<LiveCoreHost["readMindSnapshot"]>>,
    readFileCheckState: async () => null,
    applyMindUpdate: async (_id, update) => {
      Y.applyUpdate(ydoc, update);
    },
    onNoteTurn: async (listener) => {
      onNoteTurnListener = listener;
      return () => {
        onNoteTurnListener = null;
      };
    },
    searchPassages: async () => [],
    checkItem: async () => {
      setTimeout(() => writeSupportedMarks(2), 15);
      if (options.sealedCheck) {
        return {
          kind: "own-ai",
          start: { kind: "started", pairing: { id: "pairing-cc", name: "Claude Code" } },
        } as unknown as Awaited<ReturnType<LiveCoreHost["checkItem"]>>;
      }
      setTimeout(() => onNoteTurnListener?.(makeTurnEvent("working")), 10);
      return {
        kind: "own-ai",
        start: {
          kind: "started",
          pairing: { id: "pairing-agy", name: "Antigravity" },
          conversationId,
          turnId,
        },
      } as unknown as Awaited<ReturnType<LiveCoreHost["checkItem"]>>;
    },
    stopItemCheck: async () => {
      options.onStop();
      setTimeout(
        () =>
          onOwnCheckListener?.({
            mindId,
            pairing: { id: "pairing-cc", name: "Claude Code" },
            outcome: "stopped",
            problem: null,
          } as unknown as OwnAiCheckEnd),
        10,
      );
    },
    checkSentences: unimplemented("checkSentences"),
    cancelCheck: async () => undefined,
    onOwnCheck: async (listener) => {
      onOwnCheckListener = listener;
      return () => {
        onOwnCheckListener = null;
      };
    },
    onMindUpdate: async (listener) => {
      onMindUpdateListener = listener;
      return () => {
        onMindUpdateListener = null;
      };
    },
    close: async () => {
      ydoc.destroy();
    },
  };
}

describe("eval:live:profile --shapes check-large (#4036)", () => {
  // protects=check-large runs whole-Note Check on a program without background Check (antigravity) through the Note's conversation in both EN and ZH and reports first-mark timing, draw-0 metrics, and graded marks; fails_when=antigravity fails immediately as requiring a sealed background Check, omits draw-0 stats, or leaves sentences unreported
  it("runs check-large on antigravity in the Note's conversation (en and zh) against dryRunFake", async () => {
    const { ok, stdout, report, markdown } = await runCheckLargeProfile([
      "--program",
      "antigravity",
      "--mode",
      "acts",
      "--shapes",
      "check-large",
      "--langs",
      "en,zh",
      "--first-draw",
      "3",
    ]);
    expect(ok, stdout).toBe(true);
    expect(report.checkPath).toBe("note-conversation");
    expect(report.mode).toBe("acts");
    expect(markdown).toContain("- Path: in the Note's conversation (mode: `acts`)");
    expect(report.runs).toHaveLength(2);
    for (const run of report.runs) {
      expect(run.endStatus, run.lang).toBe("ended");
      expect(run.errors, run.lang).toEqual([]);
      expect(run.firstMarkMs, run.lang).not.toBeNull();
      expect(run.firstDrawSentences, run.lang).toBe(3);
      expect(run.firstDrawBytes ?? 0, run.lang).toBeGreaterThan(0);
      expect(run.requestsByTool.report_check ?? 0, run.lang).toBeGreaterThan(0);
      expect(run.right + run.wrong + run.neverReported, run.lang).toBe(CHECK_LARGE_SENTENCES);
      expect(run.neverReported, run.lang).toBe(0);
      expect(run.right, run.lang).toBeGreaterThan(0);
    }
  }, 180_000);

  // protects=--first-draw sweeps draw 0 on the Note-conversation path just like on the background Check (#4036); fails_when=antigravity ignores --first-draw and keeps a fixed draw-0 size
  it("sweeps --first-draw on antigravity in the Note's conversation", async () => {
    const { ok, stdout, report } = await runCheckLargeProfile([
      "--program",
      "antigravity",
      "--mode",
      "acts",
      "--shapes",
      "check-large",
      "--langs",
      "en",
      "--first-draw",
      "2,1",
    ]);
    expect(ok, stdout).toBe(true);
    expect(report.checkPath).toBe("note-conversation");
    expect(
      report.runs.map((r) => ({ firstDraw: r.firstDraw, drawn: r.firstDrawSentences })),
    ).toEqual([
      { firstDraw: 2, drawn: 2 },
      { firstDraw: 1, drawn: 1 },
    ]);
    for (const run of report.runs) {
      expect(run.endStatus).toBe("ended");
      expect(run.errors).toEqual([]);
      expect(run.neverReported).toBe(0);
      expect(run.right + run.wrong).toBe(CHECK_LARGE_SENTENCES);
    }
  }, 180_000);

  // protects=--first-draw-first-session-only is refused on the Note-conversation check-large path with a one-line explanation so sweeps do not measure the same thing twice (#4036); fails_when=antigravity accepts the flag and runs a redundant conversation sweep
  it("refuses --first-draw-first-session-only on check-large for a Note-conversation program with one line saying why", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-cl-fso-"));
    const outMd = join(temp, "report.md");
    try {
      let ok = true;
      let output = "";
      try {
        const res = await execFileAsync(
          process.execPath,
          [
            "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
            "--import",
            "./eval/ownAiLive/tsLoader.mjs",
            "eval/ownAiLive/profile.ts",
            "--program",
            "antigravity",
            "--mode",
            "acts",
            "--shapes",
            "check-large",
            "--langs",
            "en",
            "--first-draw",
            "3",
            "--first-draw-first-session-only",
            "--dry-run",
            "--data-dir",
            temp,
            "--out",
            outMd,
          ],
          { cwd: REPO_ROOT, timeout: 60_000, maxBuffer: 10 * 1024 * 1024 },
        );
        output = res.stdout;
      } catch (err) {
        ok = false;
        output =
          String((err as { stdout?: string; stderr?: string }).stdout ?? "") +
          String((err as { stderr?: string; stderrBuf?: string }).stderr ?? "");
      }
      expect(ok).toBe(false);
      expect(output).toContain("--first-draw-first-session-only has no effect on antigravity");
      expect(output).toContain("Note's conversation");
      await expect(access(outMd)).rejects.toThrow();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 60_000);

  // protects=the sealed background-Check path of check-large stays intact alongside the new conversation path; fails_when=claude-code breaks, drops firstDraw=3, or stops reporting the background Check path in the header
  it("keeps check-large working on claude-code through the background Check", async () => {
    const { ok, stdout, report, markdown } = await runCheckLargeProfile([
      "--program",
      "claude-code",
      "--shapes",
      "check-large",
      "--langs",
      "en",
      "--first-draw",
      "3",
    ]);
    expect(ok, stdout).toBe(true);
    expect(report.checkPath).toBe("background-check");
    expect(markdown).toContain("- Path: background Check");
    expect(report.runs).toHaveLength(1);
    const run = report.runs[0];
    expect(run?.endStatus).toBe("ended");
    expect(run?.errors).toEqual([]);
    expect(run?.firstMarkMs).not.toBeNull();
    expect(run?.firstDrawSentences).toBe(3);
    expect(run?.firstDrawBytes ?? 0).toBeGreaterThan(0);
    expect(run?.requestsByTool.check_mind_yourself ?? 0).toBeGreaterThan(0);
    expect(run?.requestsByTool.report_check ?? 0).toBeGreaterThan(0);
    expect((run?.right ?? 0) + (run?.wrong ?? 0) + (run?.neverReported ?? 0)).toBe(
      CHECK_LARGE_SENTENCES,
    );
    expect(run?.neverReported).toBe(0);
    expect(run?.right ?? 0).toBeGreaterThan(0);
  }, 180_000);

  // protects=both paths stop cleanly on timeout and still report the marks that landed before time ran out; fails_when=a timed-out run skips stopping the check, drops partial marks, or omits the path header
  for (const sealedCheck of [true, false] as const) {
    it(`stops on timeout and reports landed marks (${sealedCheck ? "background Check" : "Note's conversation"})`, async () => {
      const temp = await mkdtemp(join(tmpdir(), "im-cl-to-"));
      let stopped = false;
      const host = makeFakeTimeoutHost({
        sealedCheck,
        onStop: () => {
          stopped = true;
        },
      });
      try {
        const run = await runCheckLargeCase({
          repeat: 1,
          firstDraw: 3,
          lang: "en",
          host,
          programId: sealedCheck ? "claude-code" : "antigravity",
          sealedCheck,
          ...(sealedCheck ? {} : { mode: "acts" as const }),
          corpusDir: join(temp, "corpus"),
          runDataDir: join(temp, "data"),
          timeoutMs: 120,
        });
        expect(stopped).toBe(true);
        expect(run.endStatus).toBe("time-limit");
        expect(run.endDetail).toContain("timeout");
        expect(run.firstMarkMs).not.toBeNull();
        expect(run.right).toBe(2);
        expect(run.neverReported).toBe(CHECK_LARGE_SENTENCES - 2);

        const md = renderCheckLargeMarkdown({
          program: sealedCheck ? "claude-code" : "antigravity",
          title: sealedCheck ? "Claude Code" : "Antigravity CLI",
          checkPath: sealedCheck ? "background-check" : "note-conversation",
          ...(sealedCheck ? {} : { mode: "acts" as const }),
          host: "source",
          dryRun: true,
          repeats: 1,
          firstDraws: [3],
          firstDrawFirstSessionOnly: false,
          langs: ["en"],
          sentenceCount: CHECK_LARGE_SENTENCES,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          runs: [run],
        });
        expect(md).toContain(
          sealedCheck ? "- Path: background Check" : "- Path: in the Note's conversation",
        );
        expect(md).toContain("- End detail: eval timeout");
      } finally {
        await host.close();
        await rm(temp, { recursive: true, force: true });
      }
    }, 30_000);
  }

  // protects=readCheckTraceMetrics captures draw-0 sentence count and bytes from preloaded-check-data in program.send as well as prefixed report_check tool calls; fails_when=Note-conversation traces report null draw-0 stats
  it("reads draw-0 sentences and bytes from preloaded-check-data in program.send", async () => {
    const temp = await mkdtemp(join(tmpdir(), "im-cl-trace-"));
    try {
      const traceDir = join(temp, "request-traces");
      await mkdir(traceDir, { recursive: true });
      const payload = JSON.stringify({
        mindId: "mind-1",
        task: "t1.1",
        sentences: [
          { n: 1, text: "First sentence." },
          { n: 2, text: "Second sentence." },
          { n: 3, text: "Third sentence." },
        ],
      });
      const prompt = `Check this note.\n<preloaded-check-data>\n${payload}\n</preloaded-check-data>`;
      const lines = [
        JSON.stringify({
          at: "2026-12-14T12:00:01.000Z",
          event: "program.send",
          data: { method: "session/prompt", params: { prompt: [{ type: "text", text: prompt }] } },
        }),
        JSON.stringify({
          at: "2026-12-14T12:00:03.500Z",
          event: "tool.end",
          data: { name: "mcp__incarnamind__report_check", ok: true },
        }),
      ];
      await writeFile(join(traceDir, "run.jsonl"), `${lines.join("\n")}\n`, "utf8");

      const metrics = await readCheckTraceMetrics(
        temp,
        "2026-12-14T12:00:00.000Z",
        Date.parse("2026-12-14T12:00:00.000Z"),
      );
      expect(metrics.firstDrawSentences).toBe(3);
      expect(metrics.firstDrawBytes).toBe(Buffer.byteLength(payload, "utf8"));
      expect(metrics.reportCheckEndMs).toEqual([3500]);
      expect(metrics.requestsByTool).toEqual({ mcp__incarnamind__report_check: 1 });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
});
