/**
 * File names of a conversation's copies (#4392), on the operating system the test runs on (CI runs
 * it on Linux, macOS and Windows): for each awkward Document title, the copy exists, holds that
 * Document's text, a quote from it is confirmed in that Document, and its whole path is one the
 * system and the common AI programs open.
 *
 * The path limit assumed is Windows' MAX_PATH without the long-path opt-in: 259 characters for a
 * file and 247 for a folder (260 and 248 with the closing NUL). The opt-in is off by default, needs
 * a registry change and a manifest in each program, and Python, Git Bash tools and many others
 * still fail past it. A name stays within 255 characters and 255 UTF-8 bytes, the NTFS, APFS and
 * ext4 limits.
 */
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { CONVERSATION_INDEX_FILE } from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

const MAX_FILE_PATH = 259;
const MAX_DIR_PATH = 247;
const MAX_NAME = 255;
const fold = (value: string) => value.normalize("NFC").toLowerCase().toUpperCase().toLowerCase();
/** Device names Windows opens instead of a file, also before an extension or trailing spaces. */
const WINDOWS_DEVICE = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/i;
/** A conversations folder as long as a Windows profile's: C:\Users\<20 characters>\AppData\Roaming\IncarnaMind Own AI conversations. */
const ROOT_LENGTH = 78;

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  close?(): Promise<void>;
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const long = (stem: string, length: number) =>
  `${stem} ${"Harbour board minutes and port authority correspondence ".repeat(8)}`.slice(
    0,
    length,
  );
const sharedStart = long("Shared start", 200);

/** Each title, and where it is filed: the top Folder, or the twelfth Folder down. */
const TITLES: { title: string; deep?: true }[] = [
  { title: "Quarterly Report" },
  { title: "quarterly report" },
  { title: "QUARTERLY REPORT" },
  { title: "Café Résumé 季度报告".normalize("NFC") },
  { title: "Café Résumé 季度报告".normalize("NFD") },
  { title: "한글 보고서".normalize("NFC") },
  { title: "한글 보고서".normalize("NFD") },
  { title: "Οδός" },
  { title: "Οδόσ" },
  { title: "Straße" },
  { title: "STRASSE" },
  { title: "Lſt" },
  { title: "Lst" },
  { title: "CON" },
  { title: "nul" },
  { title: "COM1" },
  { title: "LPT9.backup" },
  { title: "CON .pdf" },
  { title: "AUX  " },
  { title: "COM¹" },
  { title: "CONIN$" },
  { title: "Ends with a dot." },
  { title: "Ends with a space " },
  { title: "Q3/Q4 split\\halves" },
  { title: "Time 10:30 meeting" },
  { title: "Launch 🚀 plan 🎉" },
  { title: "\u200Fتقرير الميناء report" },
  { title: long("Three hundred", 300) },
  { title: `${sharedStart} first ${"x".repeat(80)}` },
  { title: `${sharedStart} second ${"y".repeat(80)}` },
  { title: long("Deep one", 120), deep: true },
  { title: long("Deep two", 120), deep: true },
  { title: "二〇二六年四号泊位岸电改造工程最终竣工决算与声学验收综合报告书", deep: true },
];

const tokenFor = (n: number) => `qname${n}q`;
const sentenceFor = (n: number) => `The register lists entry ${tokenFor(n)}.`;

async function setUp(act: (agent: Agent, folder: string, mindId: string) => Promise<void>) {
  await buildAgentShim();
  const base = await createTempDataFolder();
  const pad = Math.max(1, ROOT_LENGTH - base.length - 1);
  const conversationsDir = join(base, "c".repeat(pad));
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      request.started?.();
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        const folder = await folderFor(request.conversation?.key ?? "none");
        const mindId = request.prompt.match(/mindId: ([^)\s]+)\)/)?.[1] ?? "";
        await act(agent, folder, mindId);
        return { kind: "finished", reply: "Checked." };
      } finally {
        await agent.close?.().catch(() => undefined);
      }
    },
  };
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
    stateFile: join(base, "conversation-files-dirs.json"),
  });
  const { core } = await startAgentsCore(
    checkingModel({}),
    { ownAi: runner, conversationFiles: true, conversationFilesStore: store },
    { modelSetUp: false },
  );
  core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: "Names",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  return { core, pairingId: pairing.id };
}

async function landed(core: Core, turnId: string): Promise<NoteTurnEvent> {
  return new Promise((resolve) => {
    const off = core.on("agents.noteTurn", (event) => {
      if (event.turnId !== turnId) return;
      if (event.state === "landed" || event.state === "failed" || event.state === "stopped") {
        off();
        resolve(event);
      }
    });
  });
}

/** What makes this path one the system or a common AI program cannot open, if anything. */
function nameProblems(label: string, fullPath: string, rel: string): string[] {
  const problems: string[] = [];
  if (fullPath.length > MAX_FILE_PATH) {
    problems.push(`${label} ${rel}: path of ${fullPath.length} characters`);
  }
  const dir = fullPath.slice(0, fullPath.lastIndexOf(sep));
  if (dir.length > MAX_DIR_PATH) problems.push(`${label}: folder of ${dir.length} characters`);
  for (const segment of rel.split("/")) {
    if (segment.length > MAX_NAME || Buffer.byteLength(segment, "utf8") > MAX_NAME) {
      problems.push(`${label}: name ${segment} too long`);
    }
    const stem = (segment.split(".")[0] ?? "").replace(/ +$/, "");
    if (WINDOWS_DEVICE.test(stem) || /[. ]$/.test(segment) || /[<>:"\\|?*]/.test(segment)) {
      problems.push(`${label}: ${segment} cannot be a file name on Windows`);
    }
  }
  return problems;
}

/** A top Folder and, under it, twelve Folders down with 64-character names; returns both ids. */
async function deepFolders(core: Core): Promise<{ top: string; deepest: string }> {
  const top = await core.createLibraryGroup({ name: "Names", description: "" });
  let parent: string | null = null;
  for (let depth = 1; depth <= 12; depth += 1) {
    const folder = await core.createLibraryGroup({
      name: long(`Level ${String(depth).padStart(2, "0")}`, 64),
      description: "",
      ...(parent && { parentId: parent }),
    });
    parent = folder.id;
  }
  return { top: top.id, deepest: parent ?? top.id };
}

describe("conversation copies' file names on this operating system (#4392)", () => {
  it("gives every awkward title its own openable file, with its text, and quotes resolve to it", async () => {
    const found: {
      n: number;
      rel: string;
      fullPath: string;
      text: string;
    }[] = [];
    const problems: string[] = [];
    let report: { unconfirmed: number[] } | undefined;
    const docIds: string[] = [];
    const names: string[] = [];

    const { core, pairingId } = await setUp(async (agent, folder, mindId) => {
      const index = await readFile(join(folder, "library", CONVERSATION_INDEX_FILE), "utf8");
      const lines = index
        .split("\n")
        .filter((line) => line.startsWith("- library/"))
        .map((line) => line.slice(2).split(" | "));
      for (let n = 0; n < TITLES.length; n += 1) {
        const title = names[n] ?? "";
        const line = lines.find((fields) => fields[1] === title);
        if (!line?.[0]) {
          problems.push(`${n} ${JSON.stringify(title)}: not in the index`);
          continue;
        }
        const rel = line[0];
        const fullPath = join(folder, ...rel.split("/"));
        let text = "";
        try {
          text = await readFile(fullPath, "utf8");
        } catch (error) {
          problems.push(`${n} ${rel}: cannot be read (${(error as NodeJS.ErrnoException).code})`);
          continue;
        }
        found.push({ n, rel, fullPath, text });
      }
      const task = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      report = structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: task.task,
            results: task.sentences.flatMap((sentence) => {
              const n = Number(sentence.text.match(/qname(\d+)q/)?.[1] ?? -1);
              const file = found.find((each) => each.n === n);
              return file
                ? [
                    {
                      n: sentence.n,
                      verdict: "supported",
                      cites: [{ file: file.rel, quote: sentenceFor(n) }],
                    },
                  ]
                : [];
            }),
          },
        }),
      );
    });

    const { top, deepest } = await deepFolders(core);
    const src = await createSourceFolder();
    for (let n = 0; n < TITLES.length; n += 1) {
      const path = await writeSourceFile(src, `source-${n}.md`, `${sentenceFor(n)}\n`);
      const [doc] = await addAndProcess(core, [path]);
      if (!doc) throw new Error(`Could not add ${n}`);
      await core.assignDocumentGroup(doc.id, TITLES[n]?.deep ? deepest : top);
      const renamed = await core.renameDocument(doc.id, TITLES[n]?.title ?? "");
      expect(renamed.name).toBe(TITLES[n]?.title.trim());
      names.push(renamed.name);
      docIds.push(doc.id);
    }
    const mind = await core.createMind({ title: "Register" });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      TITLES.map((_, n) => note(sentenceFor(n))),
    );
    await client.settled();

    const start = await core.askInNote({ mindId: mind.id, pairingId, words: "Check every line." });
    if (start.kind !== "started") throw new Error(`Request not started: ${start.kind}`);
    const ended = await landed(core, start.turnId);
    expect(ended.state, String(ended.problem)).toBe("landed");

    for (const each of found) {
      if (!each.text.includes(sentenceFor(each.n))) {
        problems.push(`${each.n} ${each.rel}: holds another Document's text`);
      }
      const others = [...each.text.matchAll(/qname(\d+)q/g)].map((m) => Number(m[1]));
      if (others.some((other) => other !== each.n)) {
        problems.push(`${each.n} ${each.rel}: also holds ${others.join(", ")}`);
      }
      problems.push(...nameProblems(String(each.n), each.fullPath, each.rel));
      expect((await stat(each.fullPath)).isFile()).toBe(true);
    }
    const paths = found.map((each) => fold(each.rel));
    expect(new Set(paths).size, "two titles share one file").toBe(paths.length);

    expect(report?.unconfirmed ?? [], "quotes not confirmed").toEqual([]);
    const marks = claimSpans(readMind(client), null);
    client.doc.destroy();
    for (const mark of marks) {
      const n = Number(mark.sentence.text.match(/qname(\d+)q/)?.[1] ?? -1);
      const evidence = mark.check?.parts?.[0]?.evidence ?? [];
      const cited = evidence.map((each) => each.documentId);
      if (
        mark.check?.state !== "supported" ||
        cited.length === 0 ||
        cited.some((id) => id !== docIds[n])
      ) {
        problems.push(
          `${n}: quote resolved to ${JSON.stringify(cited)} (${mark.check?.state}), not ${docIds[n]}`,
        );
      }
    }
    expect(problems).toEqual([]);
    expect(found).toHaveLength(TITLES.length);
  }, 120_000);

  it("names each Folder's own INDEX.txt by the same rules once the index is split", async () => {
    const problems: string[] = [];
    const indexTitled = ["index", "INDEX", "Index"];
    const seen: { listings: string[]; indexCopies: string[] } = { listings: [], indexCopies: [] };
    const { core, pairingId } = await setUp(async (_agent, folder) => {
      const library = join(folder, "library");
      const rels = (await readdir(library, { recursive: true }))
        .map((rel) => `library/${rel.split(sep).join("/")}`)
        .filter((rel) => rel.endsWith(".txt"));
      for (const rel of rels) problems.push(...nameProblems("file", join(folder, rel), rel));
      const top = await readFile(join(library, CONVERSATION_INDEX_FILE), "utf8");
      seen.listings = [...top.matchAll(/^- (library\/\S.*?\/INDEX\.txt) \| Folder: /gm)].map(
        (match) => match[1] ?? "",
      );
      for (const listing of seen.listings) {
        const lines = (await readFile(join(folder, listing), "utf8"))
          .split("\n")
          .filter((line) => line.startsWith("- library/"))
          .map((line) => line.slice(2).split(" | "));
        for (const [rel, title] of lines) {
          if (!rel || !indexTitled.includes(title ?? "")) continue;
          const text = await readFile(join(folder, rel), "utf8");
          if (!text.includes(`entry ${title}-only`)) problems.push(`${rel} does not hold ${title}`);
          seen.indexCopies.push(rel);
        }
      }
    });
    const { deepest } = await deepFolders(core);
    const src = await createSourceFolder();
    const paths: string[] = [];
    for (let n = 0; n < 200; n += 1) {
      paths.push(await writeSourceFile(src, `filler-${n}.md`, `Filler ${n}.\n`));
    }
    for (const [n, title] of indexTitled.entries()) {
      paths.push(
        await writeSourceFile(src, `named-${n}.md`, `The register lists entry ${title}-only.\n`),
      );
    }
    const docs = await addAndProcess(core, paths);
    for (const [n, doc] of docs.entries()) {
      await core.assignDocumentGroup(doc.id, deepest);
      if (n >= 200) await core.renameDocument(doc.id, indexTitled[n - 200] ?? "");
    }
    const mind = await core.createMind({ title: "Register" });
    const start = await core.askInNote({ mindId: mind.id, pairingId, words: "Look." });
    if (start.kind !== "started") throw new Error(`Request not started: ${start.kind}`);
    const ended = await landed(core, start.turnId);
    expect(ended.state, String(ended.problem)).toBe("landed");

    expect(seen.listings.length, "the index was not split").toBeGreaterThan(0);
    expect(problems).toEqual([]);
    const folded = seen.indexCopies.map(fold);
    expect(new Set(folded).size, "two index titles share one file").toBe(indexTitled.length);
    for (const rel of folded) expect(rel.endsWith("/index.txt"), rel).toBe(false);
  }, 120_000);
});
