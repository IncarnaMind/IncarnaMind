import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { LARGE_LIBRARY_REQUESTS, type LargeLibraryRequestSpec } from "../largeLibraryFixtures";
import type { LiveShape } from "../shapeRegistry";

const REQUEST_PATTERNS: readonly {
  readonly id: LargeLibraryRequestSpec["id"];
  readonly pattern: RegExp;
}[] = [
  { id: "single-en", pattern: /Kestrel Tidal Barrier/ },
  { id: "single-zh", pattern: /青澜抽水蓄能电站/ },
  { id: "three-docs-en", pattern: /Solstice Corridor Expansion/ },
  { id: "three-docs-zh", pattern: /星港联运枢纽改造/ },
  { id: "cross-en-to-zh", pattern: /wafer lithography bay/i },
  { id: "cross-zh-to-en", pattern: /支线机场冬季除冰坪/ },
];

const DATA_TAGS_RE =
  /<(?:closest-places-data|preloaded-note-data|preloaded-check-data|preloaded-transcript-data)>[\s\S]*?<\/(?:closest-places-data|preloaded-note-data|preloaded-check-data|preloaded-transcript-data)>/gi;

function matchLargeLibraryRequest(promptText: string): LargeLibraryRequestSpec | null {
  const withoutData = promptText.replace(DATA_TAGS_RE, "");
  for (const entry of REQUEST_PATTERNS) {
    if (entry.pattern.test(withoutData)) {
      return LARGE_LIBRARY_REQUESTS.find((r) => r.id === entry.id) ?? null;
    }
  }
  return null;
}

function activeFaults(): ReadonlySet<string> {
  const raw = (process.env.EVAL_LARGE_LIBRARY_FAULT ?? "").trim();
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

function testDocsPerFolder(
  dryRun: boolean,
  env?: Readonly<Record<string, string>>,
): number | undefined {
  if (!dryRun) return undefined;
  const raw = (
    env?.EVAL_LARGE_LIBRARY_TEST_DOCS_PER_FOLDER ??
    process.env.EVAL_LARGE_LIBRARY_TEST_DOCS_PER_FOLDER ??
    ""
  ).trim();
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || String(parsed) !== raw) {
    throw new Error(`Invalid EVAL_LARGE_LIBRARY_TEST_DOCS_PER_FOLDER value: "${raw}".`);
  }
  return parsed;
}

const LIBRARY_DIR_RE = /^(?:library|incarnamind-library(?:-\d+)?)$/;

function findLibraryDir(cwd: string): string | null {
  let entries: string[];
  try {
    entries = readdirSync(cwd);
  } catch {
    return null;
  }
  const dirs = entries
    .filter((name) => LIBRARY_DIR_RE.test(name))
    .sort((a, b) => Number(a !== "library") - Number(b !== "library") || a.localeCompare(b));
  return dirs.find((dir) => existsSync(join(cwd, dir, "INDEX.txt"))) ?? null;
}

/**
 * Resolves the mirrored file path(s) inside `<cwd>/<libraryDir>` for the request's expected
 * Documents by reading `library/INDEX.txt` and any referenced per-Folder `INDEX.txt` listings.
 */
function findMirroredTargetFiles(
  cwd: string,
  libraryDir: string,
  req: LargeLibraryRequestSpec,
): { indexPaths: string[]; docPaths: string[] } {
  const rootIndexRel = `${libraryDir}/INDEX.txt`;
  const rootIndexAbs = join(cwd, rootIndexRel);
  const indexPaths: string[] = [];
  const docPaths: string[] = [];
  if (!existsSync(rootIndexAbs)) return { indexPaths, docPaths };

  const targetTitlesLower = new Set(
    req.expectedDocuments.flatMap((d) => [d.title.toLowerCase(), d.filename.toLowerCase()]),
  );
  const targetFolders = new Set(req.expectedDocuments.map((d) => d.folderName));

  const rootText = readFileSync(rootIndexAbs, "utf8");
  indexPaths.push(rootIndexAbs);

  const subIndexesToRead: string[] = [];
  const considerLine = (line: string) => {
    const match = line.match(/^- ([^|\n]+?) \| (.*)$/);
    if (!match?.[1]) return;
    const rel = match[1].trim();
    const rest = match[2] ?? "";
    if (rel.endsWith("/INDEX.txt")) {
      // Split folder index line: check if it matches any target folder name or folder dir.
      const matchedFolder = [...targetFolders].some(
        (folderName) => rest.includes(folderName) || rel.includes(folderName),
      );
      if (matchedFolder) subIndexesToRead.push(rel);
      return;
    }
    if (rel.includes("/notes/")) return;
    const docName = (rest.split("|")[0] ?? "").trim().toLowerCase();
    const baseStem = basename(rel)
      .replace(/\.[^.]+$/, "")
      .toLowerCase();
    if (
      targetTitlesLower.has(docName) ||
      targetTitlesLower.has(baseStem) ||
      [...targetTitlesLower].some((t) => docName.includes(t) || baseStem.includes(t))
    ) {
      const abs = join(cwd, rel);
      if (existsSync(abs) && !docPaths.includes(abs)) docPaths.push(abs);
    }
  };

  for (const line of rootText.split("\n")) considerLine(line);

  // If no folder name matched directly (e.g. sanitized folder directory), check all sub-indexes.
  if (subIndexesToRead.length === 0 && docPaths.length < req.expectedDocuments.length) {
    for (const m of rootText.matchAll(/^- ([^|\n]+?\/INDEX\.txt) \| /gm)) {
      const rel = m[1]?.trim();
      if (rel) subIndexesToRead.push(rel);
    }
  }

  for (const subRel of subIndexesToRead) {
    const subAbs = join(cwd, subRel);
    if (!existsSync(subAbs)) continue;
    indexPaths.push(subAbs);
    const subText = readFileSync(subAbs, "utf8");
    for (const line of subText.split("\n")) considerLine(line);
  }

  return { indexPaths, docPaths };
}

function buildDryRunReply(
  req: LargeLibraryRequestSpec,
  faults: ReadonlySet<string>,
  arm: "note" | "standalone",
): string {
  let reply = req.dryRunReply;
  if (faults.has("near-wrong") && req.nearWrongFigures.length > 0) {
    const wrong = req.nearWrongFigures[0];
    const right = req.expectedFacts[0];
    if (wrong && right) {
      reply =
        req.lang === "zh"
          ? `根据《${req.expectedDocuments[0]?.title ?? ""}》，该项指标为 ${wrong.display}。`
          : `According to ${req.expectedDocuments[0]?.title ?? ""}, the figure was ${wrong.display}.`;
    }
  } else if (faults.has("missing-fact")) {
    reply =
      req.lang === "zh"
        ? `已查阅《${req.expectedDocuments.map((d) => d.title).join("》《")}》，但未列出具体数值。`
        : `Reviewed ${req.expectedDocuments.map((d) => d.title).join(", ")}, without stating the numerical figures.`;
  } else if (faults.has("missing-doc")) {
    const values = req.expectedFacts.map((f) => f.display).join(", ");
    reply = req.lang === "zh" ? `查得的数值为 ${values}。` : `The recorded values are ${values}.`;
  }
  if (arm === "note" && faults.has("reply-leak")) {
    reply = `${reply} (see /tmp/leaked-report.md via propose_changes and [source](file:///tmp/doc.md))`;
  }
  return reply;
}

export const shape: LiveShape = {
  name: "largeLibrary",
  order: 96,
  async dryRunSetup() {
    const fault = process.env.EVAL_LARGE_LIBRARY_FAULT;
    return fault ? { env: { EVAL_LARGE_LIBRARY_FAULT: fault } } : undefined;
  },
  async runDedicated(ctx) {
    const { renderLargeLibraryMarkdown, runLargeLibrary } = await import("../largeLibrary");
    const docsPerFolder = testDocsPerFolder(ctx.dryRun, ctx.env);
    const report = await runLargeLibrary({
      spec: ctx.spec,
      programId: ctx.programId,
      programTitle: ctx.programTitle,
      hostKind: ctx.hostKind,
      dryRun: ctx.dryRun,
      conversationFiles: Boolean(ctx.conversationFiles),
      checkAfter: Boolean(ctx.checkAfter),
      keepData: Boolean(ctx.keepData),
      baseDataDir: ctx.baseDataDir ?? ctx.workspaceDir,
      repeats: ctx.repeats,
      langs: ctx.langs,
      ...(ctx.mode ? { mode: ctx.mode } : {}),
      ...(ctx.model ? { model: ctx.model } : {}),
      ...(docsPerFolder !== undefined ? { docsPerFolder } : {}),
      timeoutMs: ctx.timeoutMs,
      startedAt: ctx.startedAt,
      workspaceDir: ctx.workspaceDir,
      tapShim: ctx.tapShim,
      wireOut: ctx.wireOut,
      ...(ctx.repliesFile ? { repliesFile: ctx.repliesFile } : {}),
      openHost: ctx.openHost,
    });
    return {
      markdown: renderLargeLibraryMarkdown(report),
      json: report,
      failed:
        report.results.some((each) => each.failed) ||
        report.checkAfterResults.some((c) => c.errors.length > 0 || c.endStatus !== "ended"),
    };
  },
  dryRun: {
    priority: 86,
    matchNote: (promptText) => matchLargeLibraryRequest(promptText) !== null,
    async handleNote({ session, sessionId, promptText, isClaudeCli, emitReply, helpers }) {
      const req = matchLargeLibraryRequest(promptText);
      if (!req) return;
      const faults = activeFaults();

      if (faults.has("program-error") || faults.has("rpc-error")) {
        throw new Error("Simulated program RPC failure on largeLibrary request");
      }
      if (faults.has("reply-error")) {
        emitReply("Error: Upstream model service unavailable");
        return;
      }

      const libraryDir = findLibraryDir(session.cwd);
      if (libraryDir) {
        const { indexPaths, docPaths } = findMirroredTargetFiles(session.cwd, libraryDir, req);
        for (const indexAbs of indexPaths) {
          helpers.reportFileAction(sessionId, "read", indexAbs, isClaudeCli);
        }
        for (const docAbs of docPaths) {
          helpers.reportFileAction(sessionId, "read", docAbs, isClaudeCli);
          readFileSync(docAbs, "utf8");
        }
      } else if (session.mcp) {
        for (const expectedDoc of req.expectedDocuments) {
          const found = await session.mcp
            .callTool("search", { query: expectedDoc.title, cited: true })
            .catch(() => null);
          const passages = (found?.passages as { documentId?: string }[] | undefined) ?? [];
          const docId = passages.find((p) => typeof p.documentId === "string")?.documentId;
          if (docId) {
            await session.mcp.callTool("read_passages", { documentId: docId, cited: true });
          }
        }
      }

      emitReply(buildDryRunReply(req, faults, "note"));
    },
    matchStandalone: (promptText) => matchLargeLibraryRequest(promptText) !== null,
    async handleStandalone({ session, sessionId, promptText, helpers }) {
      const req = matchLargeLibraryRequest(promptText);
      if (!req) return;
      const faults = activeFaults();

      if (faults.has("program-error") || faults.has("rpc-error")) {
        throw new Error("Simulated program RPC failure on largeLibrary request");
      }
      if (faults.has("reply-error")) {
        helpers.sendStandaloneReply(sessionId, "Error: Upstream model service unavailable");
        return;
      }

      for (const expectedDoc of req.expectedDocuments) {
        const abs = join(session.cwd, expectedDoc.folderName, expectedDoc.filename);
        if (existsSync(abs)) {
          helpers.reportFileAction(sessionId, "read", abs);
          readFileSync(abs, "utf8");
        }
      }

      helpers.sendStandaloneReply(sessionId, buildDryRunReply(req, faults, "standalone"));
    },
  },
};
