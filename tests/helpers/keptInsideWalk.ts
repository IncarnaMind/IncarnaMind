/**
 * Seeded random walk over the work-wall promise ("Keep this Folder's work inside it"):
 * Phase 1 checks built-in check, connected AI check, Note conversation, and Word exports
 * across random Library/Note mutations, plus reverse checks inside own walls and open Documents.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import {
  ALL_SHARED_ID,
  CITATION_NODE,
  MIND_SETTINGS_FIELD,
  type SearchScope,
} from "../../src/core/api";
import { setMindScope } from "../../src/shared/mindScope";
import { NO_SCOPE } from "../../src/shared/searchScope";
import { connectLegacyAgent } from "./agents";
import { isCheckRun, sentenceOf, unsupportedReply } from "./checks";
import { type Agent, setupCoreWithFiles, waitTurnEnded } from "./conversationFiles";
import { filesUnder } from "./conversationFilesWorld";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "./documents";
import { unzip } from "./docx";
import {
  citationAttrs,
  docContent,
  type DocKey,
  type ForbiddenSecret,
  KeptInsideWorld,
  type TrackedDoc,
  type TrackedNote,
} from "./keptInsideWorld";
import { connectToMind } from "./mindClient";
import { readMind, writeMind } from "./minds";
import { type ModelCall, scriptedModel } from "./models";
import { random } from "./random";

export interface LeakFinding {
  seed: number;
  step: string;
  note: string;
  surface: string;
  token: string;
  kind: ForbiddenSecret["kind"];
  source: string;
  excerpt: string;
}

export interface KeptInsideWalkResult {
  seed: number;
  nested: boolean;
  steps: string[];
  leaks: LeakFinding[];
  reverseFaults: string[];
}

const excerptAround = (haystack: string, token: string): string => {
  const at = haystack.indexOf(token);
  if (at < 0) return "";
  return haystack.slice(Math.max(0, at - 60), at + token.length + 60).replace(/\s+/g, " ");
};

const scan = (
  haystack: string,
  forbidden: readonly ForbiddenSecret[],
  meta: Omit<LeakFinding, "token" | "kind" | "source" | "excerpt">,
): LeakFinding[] => {
  const found: LeakFinding[] = [];
  for (const secret of forbidden) {
    if (haystack.includes(secret.token)) {
      found.push({
        ...meta,
        token: secret.token,
        kind: secret.kind,
        source: secret.source,
        excerpt: excerptAround(haystack, secret.token),
      });
    }
  }
  return found;
};

/** Inspects all XML and rels parts inside a zipped Office file. */
const docxText = (bytes: Uint8Array): string => {
  const parts = unzip(bytes);
  const chunks: string[] = [];
  for (const [name, data] of parts) {
    if (name.endsWith(".xml") || name.endsWith(".rels")) {
      chunks.push(`--- ${name} ---\n${data.toString("utf8")}`);
    }
  }
  return chunks.join("\n");
};

export async function walkKeptInside(seed: number): Promise<KeptInsideWalkResult> {
  const rng = random(seed);
  const steps: string[] = [];
  const leaks: LeakFinding[] = [];
  const reverseFaults: string[] = [];

  // Capture every prompt/tool payload handed to the scripted model.
  const modelPayloads: string[] = [];
  let probeTerms: string[] = [];
  const model = scriptedModel((call: ModelCall) => {
    modelPayloads.push(JSON.stringify({ system: call.system, prompt: call.options.prompt }));
    if (isCheckRun(call)) {
      if (call.results.length === 0) {
        const query = probeTerms.join(" ") || sentenceOf(call);
        return { calls: [{ tool: "search_documents", input: { query } }] };
      }
      return { text: unsupportedReply(call) };
    }
    // Claim sorter: ask to check every numbered sentence so none are skipped.
    const nums = [...call.prompt.matchAll(/^(\d+)\.\s/gm)].map((m) => `${m[1]}: check`);
    if (nums.length > 0) return { text: nums.join("\n") };
    return { text: "Done." };
  });

  let conversationAction: ((agent: Agent, prompt: string, folder: string) => Promise<void>) | null =
    null;
  const started = await setupCoreWithFiles(
    async (agent, request, folder) => {
      const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
      if (conversationAction) await conversationAction(agent, prompt, folder);
      return { kind: "finished", reply: "Reviewed." };
    },
    { checkModel: model, shareAll: true, propose: true },
  );
  const { core, pairing, events } = started;

  let directAgent: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
  try {
    const sourcesDir = await createSourceFolder();
    const world = new KeptInsideWorld(seed, rng, core, sourcesDir);
    await world.init();

    const directConn = await core.connectAgent({
      name: "DirectWallProbe",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    directAgent = await connectLegacyAgent(directConn.launch);

    const recordLeaks = (
      stepLabel: string,
      note: TrackedNote,
      surface: string,
      haystack: string,
      includeCalcNum = true,
    ) => {
      const forbidden = world.forbiddenFor(note, { includeCalcNum });
      leaks.push(
        ...scan(haystack, forbidden, {
          seed,
          step: stepLabel,
          note: note.key,
          surface,
        }),
      );
    };

    const checkWaysOut = async (stepLabel: string, note: TrackedNote, includeReverse: boolean) => {
      const forbidden = world.forbiddenFor(note);
      if (forbidden.length === 0) return;

      probeTerms = forbidden
        .filter((f) => f.kind === "doc-text" || f.kind === "quote-num")
        .slice(0, 4)
        .map((f) => f.token);

      // 1. Word file export (default + comments/questions + clean copy)
      for (const [label, opts] of [
        ["word.default", { format: "docx" as const }],
        [
          "word.full",
          {
            format: "docx" as const,
            includeQuestions: true,
            commentFailedChecks: true,
            includeMyComments: true,
            markAiText: true,
          },
        ],
        ["word.clean", { format: "docx" as const, cleanCopy: true }],
      ] as const) {
        const exported = await core.exportMind(note.id, opts);
        recordLeaks(stepLabel, note, label, docxText(exported.data), false);
      }

      // 2. Built-in check (core.checkMind)
      modelPayloads.length = 0;
      await core.checkMind({
        requestId: randomUUID(),
        mindId: note.id,
        mode: "all",
        allDocuments: true,
      });
      if (modelPayloads.length > 0) {
        recordLeaks(stepLabel, note, "builtin-check.model", modelPayloads.join("\n---\n"), true);
      }

      // 3. Connected AI check (askAgent + check_mind_yourself + report_check)
      if (directAgent && world.wallOfNote(note) === null) {
        const asked = await core.askAgent({
          pairingId: directConn.pairing.id,
          mindId: note.id,
          ask: { kind: "check" },
        });
        recordLeaks(stepLabel, note, "connected-check.ask", JSON.stringify(asked), true);
        for (let round = 0; round < 6; round++) {
          const offered = (await directAgent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: note.id, scope: "all" },
          })) as {
            isError?: boolean;
            structuredContent?: { task?: string; sentences?: { n: number }[] };
            content?: { text?: string }[];
          };
          const raw = JSON.stringify(offered);
          recordLeaks(stepLabel, note, "connected-check.offer", raw, true);
          if (offered.isError) break;
          const parsed = offered.structuredContent ?? JSON.parse(offered.content?.[0]?.text ?? "{}");
          const sentences: { n: number }[] = parsed.sentences ?? [];
          if (sentences.length === 0 || !parsed.task) break;
          const reported = await directAgent.callTool({
            name: "report_check",
            arguments: {
              mindId: note.id,
              task: parsed.task,
              results: sentences.map((each) => ({ n: each.n, verdict: "not found" })),
            },
          });
          recordLeaks(stepLabel, note, "connected-check.report", JSON.stringify(reported), true);
        }
      }

      // 4. Request in the Note's conversation (askInNote + workspace files + agent tool probes)
      if (world.wallOfNote(note) === null) {
        const captured: { surface: string; text: string }[] = [];
        conversationAction = async (agent, prompt, folder) => {
          captured.push({ surface: "conversation.prompt", text: prompt });
          const files = await filesUnder(folder, folder);
          const dump = [...files.entries()].map(([k, v]) => `=== ${k} ===\n${v}`).join("\n");
          captured.push({ surface: "conversation.files", text: dump });
          const readPlain = await agent.callTool({
            name: "read_mind",
            arguments: { mindId: note.id },
          });
          captured.push({ surface: "conversation.read_mind", text: JSON.stringify(readPlain) });
          const readNamed = await agent.callTool({
            name: "read_mind",
            arguments: { mindId: note.id, named: true },
          });
          captured.push({
            surface: "conversation.read_mind_named",
            text: JSON.stringify(readNamed),
          });
          const listMinds = await agent.callTool({ name: "list_minds", arguments: {} });
          captured.push({ surface: "conversation.list_minds", text: JSON.stringify(listMinds) });
          for (const term of probeTerms.slice(0, 2)) {
            const searched = await agent.callTool({
              name: "search_documents",
              arguments: { query: term },
            });
            captured.push({ surface: "conversation.search", text: JSON.stringify(searched) });
          }
          for (const doc of world.docs.values()) {
            const w = doc.deleted ? doc.lastWallId : world.wallOfFolder(doc.folderId);
            if (w === null || w === world.wallOfNote(note)) continue;
            const readDoc = await agent.callTool({
              name: "read_document",
              arguments: { documentId: doc.id },
            });
            captured.push({ surface: "conversation.read_document", text: JSON.stringify(readDoc) });
            const foundDoc = await agent.callTool({
              name: "find_in_document",
              arguments: { documentId: doc.id, query: doc.textSecrets[0] ?? "Record" },
            });
            captured.push({
              surface: "conversation.find_in_document",
              text: JSON.stringify(foundDoc),
            });
            break;
          }
        };
        const turn = await core.askInNote({
          mindId: note.id,
          pairingId: pairing.id,
          words: "Review the schedule figures.",
        });
        if (turn.kind === "started" || turn.kind === "sent") {
          await waitTurnEnded(core, turn, events);
        }
        conversationAction = null;
        for (const item of captured) {
          recordLeaks(stepLabel, note, item.surface, item.text, true);
        }
      }

      // Reverse check: open Document is never withheld from an outside Note, and own-wall Document is used inside its wall.
      if (includeReverse) {
        const openDoc = world.docs.get("open") as TrackedDoc;
        if (!openDoc.deleted && world.wallOfFolder(openDoc.folderId) === null && world.wallOfNote(note) === null) {
          const openWord = docxText((await core.exportMind(note.id, { format: "docx" })).data);
          if (!openWord.includes(openDoc.textSecrets[0] ?? "")) {
            reverseFaults.push(`${stepLabel}/${note.key}: open Document text withheld in Word export`);
          }
        }
        const noteA = world.notes.get("noteA") as TrackedNote;
        const a1 = world.docs.get("a1") as TrackedDoc;
        if (
          !a1.deleted &&
          world.wallOfNote(noteA) !== null &&
          world.wallOfNote(noteA) === world.wallOfFolder(a1.folderId)
        ) {
          const ownWord = docxText((await core.exportMind(noteA.id, { format: "docx" })).data);
          if (!ownWord.includes(a1.textSecrets[0] ?? "")) {
            reverseFaults.push(`${stepLabel}/noteA: own-wall Document text withheld in Word export`);
          }
          modelPayloads.length = 0;
          probeTerms = [a1.textSecrets[0] ?? ""];
          await core.checkMind({
            requestId: randomUUID(),
            mindId: noteA.id,
            mode: "all",
          });
          if (!modelPayloads.join("\n").includes(a1.textSecrets[0] ?? "")) {
            reverseFaults.push(`${stepLabel}/noteA: own-wall Document not passed to built-in check`);
          }
        }
      }
    };

    // Initial check right after walls are turned on (outside Note + nested/cross-wall Note).
    const initialOutside = world.notes.get("noteOpen") as TrackedNote;
    await checkWaysOut("initial", initialOutside, true);
    const noteB = world.notes.get("noteB") as TrackedNote;
    await checkWaysOut("initial-wallB", noteB, false);

    // Random mutations (3 steps per seed to stay fast while hitting all transitions).
    const stepKinds = [
      "newer-version",
      "rename-doc",
      "move-doc",
      "delete-restore-doc",
      "toggle-wall",
      "move-note",
      "add-mixed-sentence",
      "change-scope",
    ] as const;

    const pickDoc = (keys: readonly DocKey[]): TrackedDoc =>
      world.docs.get(rng.pick(keys)) as TrackedDoc;

    for (let i = 0; i < 3 && leaks.length === 0; i++) {
      const kind = rng.pick(stepKinds);
      let label: string = kind;

      if (kind === "newer-version") {
        const doc = pickDoc(["a1", "a2", "b1", "b2"]);
        if (!doc.deleted) {
          doc.version++;
          const newText = `${doc.textSecrets[0]}V${doc.version}`;
          const newNum = String(Number(doc.quoteNums[0]) + doc.version * 1000);
          await writeSourceFile(
            sourcesDir,
            doc.path.split("/").at(-1) ?? `${doc.key}.${doc.ext}`,
            docContent(doc.ext, newText, newNum),
          );
          await core.reconcileDocuments();
          await waitForProcessing(core, [doc.id]);
          const refreshed = (await core.getLibrary()).documents.find((d) => d.id === doc.id);
          if (refreshed?.contentHash) doc.contentHash = refreshed.contentHash;
          const found = await core.searchPassages(newText, { documentIds: [doc.id] });
          if (found[0]?.passageId) doc.passageId = found[0].passageId;
          doc.textSecrets.push(newText);
          doc.quoteNums.push(newNum);
          label = `newer-version(${doc.key}:v${doc.version})`;
        }
      } else if (kind === "rename-doc") {
        const doc = pickDoc(["a1", "a2", "b1", "b2", "open"]);
        if (!doc.deleted) {
          const stem = `Renamed${doc.key.toUpperCase()}s${seed}r${i}`;
          const renamed = await core.renameDocument(doc.id, `${stem}.${doc.ext}`);
          doc.name = renamed.name;
          doc.nameSecrets.push(stem);
          label = `rename-doc(${doc.key})`;
        }
      } else if (kind === "move-doc") {
        const doc = pickDoc(["a1", "a2", "b1", "b2", "open", "unfiled"]);
        if (!doc.deleted) {
          const target = rng.pick([
            world.folders.get("wallA")?.id ?? null,
            world.folders.get("wallB")?.id ?? null,
            world.folders.get("openFolder")?.id ?? null,
            null,
          ]);
          await core.assignDocumentGroup(doc.id, target);
          doc.folderId = target;
          doc.lastWallId = world.wallOfFolder(target);
          label = `move-doc(${doc.key}->${world.folderById(target)?.key ?? "unfiled"})`;
        }
      } else if (kind === "delete-restore-doc") {
        const doc = pickDoc(["a1", "b1"]);
        if (!doc.deleted) {
          doc.lastWallId = world.wallOfFolder(doc.folderId);
          await core.deleteDocument(doc.id);
          doc.deleted = true;
          label = `delete-doc(${doc.key})`;
          // Half the time restore immediately after checking while deleted.
          if (rng.next() < 0.5) {
            await checkWaysOut(`${label}-while-deleted`, initialOutside, false);
            await core.restore([{ kind: "document", id: doc.id }]);
            doc.deleted = false;
            label = `delete-restore-doc(${doc.key})`;
          }
        } else {
          await core.restore([{ kind: "document", id: doc.id }]);
          doc.deleted = false;
          label = `restore-doc(${doc.key})`;
        }
      } else if (kind === "toggle-wall") {
        const wallKey = rng.pick(["wallA", "wallB"] as const);
        const folder = world.folders.get(wallKey);
        if (folder) {
          await world.setWall(wallKey, !folder.keepInside);
          if (!folder.keepInside && rng.next() < 0.6) {
            await world.setWall(wallKey, true);
            label = `toggle-wall(${wallKey}:off-on)`;
          } else {
            label = `toggle-wall(${wallKey}:${folder.keepInside ? "on" : "off"})`;
          }
        }
      } else if (kind === "move-note") {
        const note = world.notes.get(rng.pick(["noteOpen", "noteUnfiled", "noteB"] as const)) as TrackedNote;
        const target = rng.pick([
          world.folders.get("wallA")?.id ?? null,
          world.folders.get("wallB")?.id ?? null,
          world.folders.get("openFolder")?.id ?? null,
          null,
        ]);
        await core.moveToFolder({ mindIds: [note.id], folderId: target });
        note.folderId = target;
        label = `move-note(${note.key}->${world.folderById(target)?.key ?? "unfiled"})`;
      } else if (kind === "add-mixed-sentence") {
        const note = world.notes.get(rng.pick(["noteOpen", "noteUnfiled"] as const)) as TrackedNote;
        const walled = pickDoc(["a1", "b1"]);
        const open = world.docs.get("open") as TrackedDoc;
        const client = await connectToMind(core, note.id);
        const blocks = (readMind(client).toJSON().content ?? []) as JSONContent[];
        blocks.push({
          type: "paragraph",
          attrs: { id: randomUUID() },
          content: [
            { type: "text", text: "Mixed check sentence citing two files." },
            {
              type: CITATION_NODE,
              attrs: citationAttrs(
                walled,
                `Record ${walled.textSecrets.at(-1)} reports ${walled.quoteNums.at(-1)} units on schedule.`,
              ),
            },
            {
              type: CITATION_NODE,
              attrs: citationAttrs(
                open,
                `Record ${open.textSecrets.at(-1)} reports ${open.quoteNums.at(-1)} units on schedule.`,
              ),
            },
          ],
        });
        writeMind(client, blocks);
        await client.settled();
        label = `add-mixed-sentence(${note.key}:${walled.key}+open)`;
      } else if (kind === "change-scope") {
        const note = world.notes.get(rng.pick(["noteOpen", "noteUnfiled", "noteA"] as const)) as TrackedNote;
        const wallAId = world.folders.get("wallA")?.id ?? "";
        const openId = world.folders.get("openFolder")?.id ?? "";
        const a1 = world.docs.get("a1") as TrackedDoc;
        const open = world.docs.get("open") as TrackedDoc;
        const scopeChoice: SearchScope = rng.pick([
          NO_SCOPE,
          { folderIds: [openId], tagIds: [], documentIds: [] },
          { folderIds: [wallAId], tagIds: [], documentIds: [] },
          { folderIds: [], tagIds: [], documentIds: [a1.id, open.id] },
        ]);
        const client = await connectToMind(core, note.id);
        client.doc.transact(() => {
          setMindScope(client.doc.getMap(MIND_SETTINGS_FIELD), scopeChoice);
        });
        await client.settled();
        label = `change-scope(${note.key})`;
      }

      steps.push(label);
      const targetNote =
        [...world.notes.values()].find((n) => world.wallOfNote(n) === null) ??
        (world.notes.get("noteOpen") as TrackedNote);
      await checkWaysOut(label, targetNote, false);
    }
  } finally {
    await directAgent?.close();
    core.close();
  }

  return { seed, nested: rng.next() < 0.35, steps, leaks, reverseFaults };
}
