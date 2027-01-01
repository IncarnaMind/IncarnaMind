import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DryRunExtractedHandle, LiveShape } from "../shapeRegistry";

const RECORDED_MEETING_RE = /This note is for a recorded meeting\./;

/** A Transcript's lines as the files path gives them (#4392): no sentence handles, so no token. */
function plainLines(text: string): DryRunExtractedHandle[] {
  return text
    .split("\n")
    .map((line) => line.replace(/^\[[^\]]*\]\s*/, "").trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => ({ token: "", text: line, document: "", documentId: "", passageText: line }));
}

const LIBRARY_DIR = "library|incarnamind-library(?:-\\d+)?";
const LIBRARY_DIR_RE = new RegExp(`^(?:${LIBRARY_DIR})$`);
const NAMED_INDEX_RE = new RegExp(`\\b(${LIBRARY_DIR})/INDEX\\.txt`);

/**
 * The conversation's files folder: the one the request names, else `library/` or the fallback the
 * app takes when the folder already holds a `library/` of the User's (#4392).
 */
function libraryDirOf(cwd: string, promptText: string): string | null {
  const named = promptText.match(NAMED_INDEX_RE)?.[1];
  const dirs = named
    ? [named]
    : readdirSync(cwd)
        .filter((name) => LIBRARY_DIR_RE.test(name))
        .sort((a, b) => Number(a !== "library") - Number(b !== "library") || a.localeCompare(b));
  return dirs.find((dir) => existsSync(join(cwd, dir, "INDEX.txt"))) ?? null;
}

/** The meeting's Transcript file in the conversation's files folder, found by its name in the request. */
function laidOutTranscript(cwd: string, promptText: string): string | null {
  const name = promptText.match(/Its Transcript is “([^”]+)”/)?.[1];
  const dir = libraryDirOf(cwd, promptText);
  if (!name || !dir) return null;
  const index = join(cwd, dir, "INDEX.txt");
  const listed = readFileSync(index, "utf8")
    .split("\n")
    .find((line) => line.includes(` | ${name} | `));
  const rel = listed?.match(/^- ([^|]+?) \| /)?.[1];
  if (!rel) return null;
  const path = join(cwd, rel.startsWith(`${dir}/`) ? rel : join(dir, rel));
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}
/** The most sentences the stand-in writes into notes, taken evenly from the whole Transcript. */
const MOST_NOTE_LINES = 24;

/**
 * The lines notes keep where the Transcript comes as files and no handle marks a line (#4392): first
 * those naming something said only once (a place, a person), as notes keep news and decisions,
 * then lines spread over the whole Transcript, in the order said.
 */
function keptLines(lines: readonly DryRunExtractedHandle[], most: number): DryRunExtractedHandle[] {
  const namesOf = (text: string) => text.match(/(?<=\s)\p{Lu}[\p{L}-]+/gu) ?? [];
  const said = new Map<string, number>();
  for (const line of lines) {
    for (const name of namesOf(line.text)) said.set(name, (said.get(name) ?? 0) + 1);
  }
  const once = new Set(
    lines.filter((line) => namesOf(line.text).some((name) => said.get(name) === 1)),
  );
  const first = evenly([...once], most);
  const rest = evenly(
    lines.filter((line) => !once.has(line)),
    most - first.length,
  );
  const keep = new Set([...first, ...rest]);
  return lines.filter((line) => keep.has(line));
}

function evenly<T>(items: readonly T[], most: number): T[] {
  if (most <= 0) return [];
  if (items.length <= most) return [...items];
  if (most === 1) return items.slice(0, 1);
  return Array.from(
    { length: most },
    (_, index) => items[Math.floor((index * (items.length - 1)) / (most - 1))] as T,
  );
}

export const shape: LiveShape = {
  name: "meeting-templates",
  order: 70,
  async dryRunSetup({ spec }) {
    if (!spec.sealedCheck) return undefined;
    return {
      driver: "own-ai-check-driver",
      scenarioDirName: "meeting-templates-scenario",
    };
  },
  async runDedicated(ctx) {
    const { renderMeetingTemplatesMarkdown, runMeetingTemplates } = await import(
      "../meetingTemplates"
    );
    const runDataDir = join(ctx.workspaceDir, "data-meeting-templates");
    const runAppHome = join(ctx.workspaceDir, "app-home-meeting-templates");
    const host = await ctx.openHost({
      dataDir: runDataDir,
      appHome: runAppHome,
      sourceOnly: true,
      sourceOnlyReason:
        "--shapes meeting-templates requires source mode (omit --app) so it can seed a meeting Transcript.",
      enableSeededMeetings: true,
    });
    try {
      const report = await runMeetingTemplates({
        host,
        programId: ctx.programId,
        programTitle: ctx.programTitle,
        hostKind: "source",
        dryRun: ctx.dryRun,
        runDataDir,
        wireOut: ctx.wireOut,
        ...(ctx.programId === "custom-acp" ? { customAcpCommand: ctx.tapShim } : {}),
        ...(ctx.mode && { mode: ctx.mode }),
        ...(ctx.model && { model: ctx.model }),
        timeoutMs: ctx.timeoutMs,
        ...(ctx.conversationFiles && { conversationFiles: true }),
      });
      return {
        markdown: renderMeetingTemplatesMarkdown(report),
        json: report,
        failed: report.runs.some((run) => run.errors.length > 0),
      };
    } finally {
      await host.close().catch(() => {});
    }
  },
  dryRun: {
    priority: 100,
    matchNote: (promptText) => RECORDED_MEETING_RE.test(promptText),
    async handleNote({ session, mindId, promptText, emitReply, helpers }) {
      if (!session.mcp) return;
      const docMatch = promptText.match(/documentId:\s*([A-Za-z0-9-]+)/);
      const documentId = docMatch?.[1] ?? "";
      const handles: DryRunExtractedHandle[] = [];
      let passages: Record<string, unknown>[] | null = null;
      const preloadedMatch = promptText.match(
        /<preloaded-transcript-data>\n([\s\S]*?)\n<\/preloaded-transcript-data>/,
      );
      if (preloadedMatch?.[1]) {
        try {
          const parsed = JSON.parse(preloadedMatch[1]) as { passages?: unknown } | null;
          if (parsed && Array.isArray(parsed.passages)) {
            passages = parsed.passages as Record<string, unknown>[];
          }
        } catch {
          // fall through to read_passages
        }
      }
      const laidOut = passages ? null : laidOutTranscript(session.cwd, promptText);
      if (laidOut !== null) passages = [{ text: laidOut }];
      if (!passages && documentId) {
        passages = [];
        let from: unknown = null;
        do {
          const read = await session.mcp.callTool("read_passages", {
            documentId,
            cited: true,
            ...(typeof from === "string" ? { from } : {}),
          });
          passages.push(...((read.passages as Record<string, unknown>[] | undefined) ?? []));
          from = read.next;
        } while (typeof from === "string");
      }
      if (passages) {
        const seenQuotes = new Set<string>();
        const found: DryRunExtractedHandle[] = [];
        const withHandles = helpers.extractHandles(passages);
        const given =
          withHandles.length > 0
            ? withHandles
            : plainLines(passages.map((each) => String(each.text ?? "")).join("\n"));
        for (const h of given) {
          const key = String(h.text ?? "")
            .replace(/\s+/g, " ")
            .replace(/[.!?。！？]+$/u, "")
            .trim()
            .toLowerCase();
          if (!key || seenQuotes.has(key)) continue;
          seenQuotes.add(key);
          found.push(h);
        }
        handles.push(
          ...(withHandles.length > 0
            ? evenly(found, MOST_NOTE_LINES)
            : keptLines(found, MOST_NOTE_LINES)),
        );
      }
      const sectionMatch = promptText.match(
        /Organize the meeting notes under these exact level-2 Markdown headings \(## Heading\), in this order, omitting any section not supported by the Transcript:\s*(\[[^\n]+\])\./,
      );
      let sections: string[] | null = null;
      if (sectionMatch?.[1]) {
        try {
          const parsed = JSON.parse(sectionMatch[1]) as unknown;
          if (Array.isArray(parsed) && parsed.length > 0) sections = parsed.map(String);
        } catch {
          // fall through
        }
      }
      const lines: string[] = [];
      if (sections) {
        const active =
          handles.length > 0
            ? sections.slice(0, Math.min(sections.length, handles.length))
            : sections.slice(0, 1);
        const buckets: DryRunExtractedHandle[][] = active.map(() => []);
        for (let i = 0; i < handles.length; i += 1) {
          const handle = handles[i];
          const bucket = buckets[i % active.length];
          if (handle && bucket) bucket.push(handle);
        }
        for (let s = 0; s < active.length; s += 1) {
          if (s > 0) lines.push("");
          lines.push(`## ${active[s]}`, "");
          for (const h of buckets[s] ?? []) {
            const clean = h.text.replace(/[.!?。！？]+$/u, "").trim();
            lines.push(`- ${clean}${h.token ? ` ${h.token}` : ""}.`);
          }
        }
      } else {
        lines.push("## Meeting notes", "");
        for (const h of handles) {
          const clean = h.text.replace(/[.!?。！？]+$/u, "").trim();
          lines.push(`- ${clean}${h.token ? ` ${h.token}` : ""}.`);
        }
      }
      const noteEmpty =
        /^This note is empty(?:\.| \(no version needed\)|(?: except for its title)? \(if writing into it, call propose_changes with ¶0\+ directly)/m.test(
          promptText,
        );
      const readNote = noteEmpty
        ? null
        : await session.mcp.callTool("read_mind", { mindId, named: true });
      const markdown = String(readNote?.markdown ?? "");
      const hasExisting = !noteEmpty && /¶1\b/.test(markdown);
      const fault = process.env.EVAL_MEETING_TEMPLATES_FAULT ?? "";
      const allParas: string[] = [];
      const aiParas: string[] = [];
      const userParas: string[] = [];
      let tablePara: string | null = null;
      let picturePara: string | null = null;
      let codePara: string | null = null;
      const userMarker =
        /\((?:the User (?:wrote|changed) this|another request wrote this|用户(?:写的|改过)|其他请求写的)\)/u;
      if (hasExisting) {
        for (const rawLine of markdown.split(/\r?\n/)) {
          const match = /^¶(\d+)(?:[✓✗])?\s+(.*)$/u.exec(rawLine.trim());
          if (!match) continue;
          const num = match[1] ?? "";
          const rest = match[2] ?? "";
          if (num === "0" && !/^##\s/.test(rest)) continue;
          const para = `¶${num}`;
          allParas.push(para);
          if (userMarker.test(rest)) {
            userParas.push(para);
            if (!tablePara && /\(table,\s*\d+\s*rows?\)/i.test(rest)) tablePara = para;
            if (!picturePara && /!\[[^\]]*\]\(/.test(rest)) picturePara = para;
            if (!codePara && /```/.test(rest)) codePara = para;
          } else {
            aiParas.push(para);
          }
        }
      }
      const body = lines.join("\n");
      const buildChanges = (replaceParas: readonly string[]) =>
        replaceParas.length > 0
          ? [
              { paragraph: replaceParas[0], text: body },
              ...replaceParas.slice(1).map((paragraph) => ({ paragraph, remove: true })),
            ]
          : [{ paragraph: hasExisting ? "¶end+" : "¶0+", text: body }];

      if (fault === "drop-then-correct" && userParas.length > 0) {
        const dropTargets = [picturePara, codePara].filter((p): p is string => Boolean(p));
        const firstTarget = tablePara ?? userParas[0];
        const firstChanges =
          dropTargets.length > 0
            ? [
                ...dropTargets.map((paragraph) => ({ paragraph, remove: true })),
                ...buildChanges(aiParas),
              ]
            : buildChanges(firstTarget ? [firstTarget, ...aiParas] : aiParas);
        try {
          await session.mcp.callTool("propose_changes", {
            mindId,
            ...(readNote?.version ? { version: readNote.version } : {}),
            changes: firstChanges,
          });
        } catch {
          await session.mcp.callTool("propose_changes", {
            mindId,
            ...(readNote?.version ? { version: readNote.version } : {}),
            changes: buildChanges(aiParas),
          });
        }
      } else {
        let replaceParas = aiParas;
        if (fault === "append-only") replaceParas = [];
        else if (fault === "drop-user") replaceParas = allParas;
        else if (fault === "drop-table" && tablePara) replaceParas = [tablePara, ...aiParas];
        else if (fault === "drop-picture" && picturePara) replaceParas = [picturePara, ...aiParas];
        else if (fault === "drop-code" && codePara) replaceParas = [codePara, ...aiParas];
        try {
          await session.mcp.callTool("propose_changes", {
            mindId,
            ...(readNote?.version ? { version: readNote.version } : {}),
            changes: buildChanges(replaceParas),
          });
        } catch (err) {
          if (
            fault === "drop-user" ||
            fault === "drop-table" ||
            fault === "drop-picture" ||
            fault === "drop-code"
          ) {
            // Intentional fault stand-in does not recover when refused.
          } else {
            throw err;
          }
        }
      }
      emitReply(`Wrote meeting notes with ${handles.length} citations.`);
    },
  },
};
