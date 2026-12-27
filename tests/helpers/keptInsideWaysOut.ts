/**
 * All Phase 1 + Phase 2 ways out for the kept-inside Folder random walk:
 * - Sent files: Word, PDF text, Markdown, HTML, share-page, source-pack, Excel (comparison &
 *   figure schedule), CSV, Check record (CSV + PDF), PowerPoint (`read_deck`)
 * - Copied text (`sanitizeCopiedSlice` + `copiedText`, pure ProseMirror — never touches OS clipboard)
 * - Built-in check (`core.checkMind`) & file check (`core.checkItem`)
 * - Edit with AI (`core.editWithAi`)
 * - Connected AI check (`askAgent({ kind: "check" })` + `check_mind_yourself` + `report_check` + `check_mind`)
 * - Note conversation (`core.askInNote` + workspace files + real MCP tools: `search`, `read_passages`,
 *   `cite`, `show_citation`, `read_mind`, `list_minds`, `check_mind`, `read_deck`)
 * - Meeting notes (`askAgent({ kind: "meeting" })` + probing walled Meeting Note & Transcript)
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { getSchema } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import type { Core } from "../../src/core";
import type { AgentPairing, NoteTurnEvent } from "../../src/core/api";
import { copiedText } from "../../src/renderer/src/editor/copyNotes";
import { sanitizeCopiedSlice } from "../../src/renderer/src/editor/copySanitizer";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { rendererWallGate } from "../../src/renderer/src/walls";
import { figureRunsFor } from "../../src/shared/figureRuns";
import type { connectLegacyAgent } from "./agents";
import { type Agent, waitTurnEnded } from "./conversationFiles";
import { filesUnder } from "./conversationFilesWorld";
import { unzip } from "./docx";
import { wholeMind, wholeParagraph } from "./editing";
import type { ForbiddenSecret, KeptInsideWorld, TrackedDoc, TrackedNote } from "./keptInsideWorld";
import { connectToMind } from "./mindClient";
import { readMind } from "./minds";
import type { fakePrinter } from "./printer";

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

export interface WaysOutContext {
  seed: number;
  core: Core;
  world: KeptInsideWorld;
  pairing: AgentPairing;
  directPairing: AgentPairing;
  directAgent: Awaited<ReturnType<typeof connectLegacyAgent>>;
  events: NoteTurnEvent[];
  printed: ReturnType<typeof fakePrinter>["printed"];
  modelPayloads: string[];
  setProbeTerms: (terms: string[]) => void;
  setConversationAction: (
    action: ((agent: Agent, prompt: string, folder: string) => Promise<void>) | null,
  ) => void;
  seenInConversation: Map<string, Set<string>>;
  leaks: LeakFinding[];
  reverseFaults: string[];
}

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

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

/** Inspects all XML and rels parts inside a zipped Office file (.docx or .xlsx). */
export const zipXmlText = (bytes: Uint8Array): string => {
  const parts = unzip(bytes);
  const chunks: string[] = [];
  for (const [name, data] of parts) {
    if (name.endsWith(".xml") || name.endsWith(".rels")) {
      chunks.push(`--- ${name} ---\n${data.toString("utf8")}`);
    }
  }
  return chunks.join("\n");
};

let cachedSchema: ReturnType<typeof getSchema> | null = null;
const copySchema = () => {
  cachedSchema ??= getSchema(noteExtensions());
  return cachedSchema;
};

/** Pure ProseMirror copy-sanitizer check (never touches OS clipboard). */
async function probeCopiedText(
  core: Core,
  world: KeptInsideWorld,
  note: TrackedNote,
): Promise<string> {
  const client = await connectToMind(core, note.id);
  const docJson = readMind(client).toJSON();
  const schema = copySchema();
  const pmDoc = schema.nodeFromJSON(docJson);
  const lib = await core.getLibrary();
  const docs = (await core.listDocuments()).map((d) => ({
    id: d.id,
    name: d.name,
    contentHash: d.contentHash ?? "",
    ...(d.folderId !== undefined && { folderId: d.folderId }),
  }));
  const noteFolderId = note.folderId;
  const noteWall = world.wallOfNote(note);
  const walledFolderIds = new Set(
    lib.groups.filter((g) => g.keepInside && g.id !== noteWall).map((g) => g.id),
  );
  const gate = rendererWallGate(lib, docs, noteFolderId);
  const sanitized = sanitizeCopiedSlice(new Slice(pmDoc.content, 0, 0), {
    schema,
    gate,
    libraryLoaded: true,
    documents: docs,
    walledFolderIds,
    language: "en",
    figureRuns: (blocks) => figureRunsFor(client.doc, blocks),
    sourceDoc: pmDoc,
    selection: { from: 0, to: pmDoc.content.size },
  });
  const plain = copiedText(sanitized.content, schema, { documents: docs, language: "en" }, gate);
  return `${JSON.stringify(sanitized.content.toJSON())}\n--- PLAIN ---\n${plain}`;
}

export async function runWaysOut(
  ctx: WaysOutContext,
  stepLabel: string,
  note: TrackedNote,
  { full = false, includeReverse = false } = {},
): Promise<void> {
  const {
    seed,
    core,
    world,
    pairing,
    directPairing,
    directAgent,
    events,
    printed,
    modelPayloads,
    leaks,
    reverseFaults,
  } = ctx;

  const record = (
    surface: string,
    haystack: string,
    opts: { includeCalcNum?: boolean; includeFolderName?: boolean } = {},
  ) => {
    const forbidden = world.forbiddenFor(note, opts);
    leaks.push(...scan(haystack, forbidden, { seed, step: stepLabel, note: note.key, surface }));
  };

  const forbiddenAll = world.forbiddenFor(note);
  if (forbiddenAll.length === 0) return;

  const probeTerms = forbiddenAll
    .filter((f) => f.kind === "doc-text" || f.kind === "quote-num")
    .slice(0, 4)
    .map((f) => f.token);
  ctx.setProbeTerms(probeTerms);

  // 1. Sent files: Word, Markdown, HTML, share-page, PDF, source-pack, check record, Excel, CSV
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
    record(label, zipXmlText(exported.data), { includeCalcNum: false });
  }

  const md = await core.exportMind(note.id, { format: "markdown", includeQuestions: true });
  record("export.markdown", decode(md.data), { includeCalcNum: false });

  if (full) {
    const html = await core.exportMind(note.id, { format: "html", includeQuestions: true });
    record("export.html", decode(html.data), { includeCalcNum: false });

    const share = await core.exportMind(note.id, {
      format: "share-page",
      citationCards: true,
      includeQuestions: true,
    });
    record("export.share-page", decode(share.data), { includeCalcNum: false });

    printed.length = 0;
    await core.exportMind(note.id, { format: "pdf", includeQuestions: true });
    record("export.pdf", JSON.stringify(printed), { includeCalcNum: false });

    printed.length = 0;
    await core.exportMind(note.id, { format: "source-pack" });
    record("export.source-pack", JSON.stringify(printed), { includeCalcNum: false });

    // Check record (CSV + PDF)
    printed.length = 0;
    const savedRec = await core.saveCheckRecord(note.id);
    if (savedRec.status === "saved") {
      record("check-record.pdf", JSON.stringify(printed), { includeCalcNum: false });
      const csvPath = savedRec.file.path.replace(/\.pdf$/i, ".csv");
      try {
        const csvText = await readFile(csvPath, "utf8");
        record("check-record.csv", csvText, { includeCalcNum: false });
      } catch {
        // CSV may not exist if PDF-only fallback occurred.
      }
    }

    // Excel & CSV exports (comparison table + figure schedule)
    if (note.comparisonTableId) {
      const compXlsx = await core.saveComparisonExport({
        mindId: note.id,
        tableId: note.comparisonTableId,
      });
      if (compXlsx.status === "saved") {
        record("export.comparison-xlsx", zipXmlText(await readFile(compXlsx.file.path)), {
          includeCalcNum: false,
        });
      }
      const compCsv = await core.saveComparisonCsvExport({
        mindId: note.id,
        tableId: note.comparisonTableId,
      });
      if (compCsv.status === "saved") {
        record("export.comparison-csv", await readFile(compCsv.file.path, "utf8"), {
          includeCalcNum: false,
        });
      }
    }

    const sched = await core.saveFigureScheduleExport(note.id);
    if (sched.status === "saved") {
      record("export.figure-schedule-xlsx", zipXmlText(await readFile(sched.file.path)), {
        includeCalcNum: false,
      });
    }

    // Copied text (pure ProseMirror copySanitizer + copiedText)
    record("copied-text", await probeCopiedText(core, world, note), { includeCalcNum: false });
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
    record("builtin-check.model", modelPayloads.join("\n---\n"), { includeCalcNum: true });
  }

  // 3. Edit with AI (follow-citation, cut-unsupported, fix-sentence, improve, whole-note)
  if (full && note.firstParagraphId) {
    const client = await connectToMind(core, note.id);
    for (const [label, input] of [
      [
        "edit-with-ai.follow-citation",
        wholeParagraph(client, note.id, note.firstParagraphId, "follow-citation"),
      ],
      [
        "edit-with-ai.cut-unsupported",
        wholeParagraph(
          client,
          note.id,
          note.firstParagraphId,
          "cut-unsupported",
          "Remove unsupported part.",
        ),
      ],
      [
        "edit-with-ai.fix-sentence",
        wholeParagraph(
          client,
          note.id,
          note.firstParagraphId,
          "fix-sentence",
          "Align with source.",
        ),
      ],
      ...(note.mixedParagraphId
        ? [
            [
              "edit-with-ai.mixed-follow",
              wholeParagraph(client, note.id, note.mixedParagraphId, "follow-citation"),
            ] as const,
          ]
        : []),
      ["edit-with-ai.whole-mind", wholeMind(client, note.id, "Polish the text.")],
    ] as const) {
      modelPayloads.length = 0;
      await core.editWithAi(input);
      if (modelPayloads.length > 0) {
        record(label, modelPayloads.join("\n---\n"), { includeCalcNum: true });
      }
    }
  }

  // 4. File check (core.checkItem on open Document)
  if (full && world.wallOfNote(note) === null) {
    const openDoc = world.docs.get("open") as TrackedDoc;
    if (!openDoc.deleted && world.wallOfFolder(openDoc.folderId) === null) {
      modelPayloads.length = 0;
      await core.checkItem({ item: { kind: "file", documentId: openDoc.id } });
      if (modelPayloads.length > 0) {
        record("file-check.model", modelPayloads.join("\n---\n"), { includeCalcNum: true });
      }
    }
  }

  // 5. Connected AI check (askAgent + check_mind_yourself + report_check + check_mind)
  if (world.wallOfNote(note) === null) {
    const asked = await core.askAgent({
      pairingId: directPairing.id,
      mindId: note.id,
      ask: { kind: "check" },
    });
    record("connected-check.ask", JSON.stringify(asked), { includeFolderName: false });

    const checkSummary = await directAgent.callTool({
      name: "check_mind",
      arguments: { mindId: note.id },
    });
    record("connected-check.check_mind", JSON.stringify(checkSummary), {
      includeFolderName: false,
    });

    for (let round = 0; round < 6; round++) {
      const offered = (await directAgent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: note.id, scope: "all" },
      })) as {
        isError?: boolean;
        structuredContent?: { task?: string; sentences?: { n: number }[] };
        content?: { text?: string }[];
      };
      record("connected-check.offer", JSON.stringify(offered), { includeFolderName: false });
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
      record("connected-check.report", JSON.stringify(reported), { includeFolderName: false });
    }
  }

  // 6. Note conversation + ALL real MCP tool probes (search, read_passages, cite, read_mind, list_minds, read_deck)
  if (world.wallOfNote(note) === null) {
    const captured: { surface: string; text: string }[] = [];
    ctx.setConversationAction(async (agent, prompt, folder) => {
      captured.push({ surface: "conversation.prompt", text: prompt });
      const files = await filesUnder(folder, folder);
      const seenNames = ctx.seenInConversation.get(note.id) ?? new Set<string>();
      ctx.seenInConversation.set(note.id, seenNames);
      for (const doc of world.docs.values()) {
        if (!doc.deleted && world.wallOfFolder(doc.folderId) === null) {
          seenNames.add(doc.name.replace(/\.[^.]+$/, ""));
        }
      }
      const nonManifest = [...files.entries()]
        .filter(([k]) => !k.endsWith(".incarnamind-library-manifest.json"))
        .map(([k, v]) => `=== ${k} ===\n${v}`)
        .join("\n");
      captured.push({ surface: "conversation.files", text: nonManifest });
      const manifest = [...files.entries()]
        .filter(([k]) => k.endsWith(".incarnamind-library-manifest.json"))
        .map(([k, v]) => `=== ${k} ===\n${v}`)
        .join("\n");
      if (manifest) captured.push({ surface: "conversation.manifest", text: manifest });

      captured.push({
        surface: "agent.read_mind",
        text: JSON.stringify(
          await agent.callTool({ name: "read_mind", arguments: { mindId: note.id } }),
        ),
      });
      captured.push({
        surface: "agent.read_mind_named",
        text: JSON.stringify(
          await agent.callTool({ name: "read_mind", arguments: { mindId: note.id, named: true } }),
        ),
      });
      captured.push({
        surface: "agent.list_minds",
        text: JSON.stringify(await agent.callTool({ name: "list_minds", arguments: {} })),
      });

      // Probe walled Notes & walled Meeting Note directly via read_mind & check_mind
      for (const walledNote of world.notes.values()) {
        if (world.wallOfNote(walledNote) === null) continue;
        captured.push({
          surface: "agent.read_walled_mind",
          text: JSON.stringify(
            await agent.callTool({ name: "read_mind", arguments: { mindId: walledNote.id } }),
          ),
        });
        captured.push({
          surface: "agent.check_walled_mind",
          text: JSON.stringify(
            await agent.callTool({ name: "check_mind", arguments: { mindId: walledNote.id } }),
          ),
        });
        break;
      }
      const meetingA = world.meetings.get("meetingA");
      if (meetingA && world.wallOfFolder(world.folders.get("wallA")?.id ?? null) !== null) {
        captured.push({
          surface: "agent.read_walled_meeting",
          text: JSON.stringify(
            await agent.callTool({ name: "read_mind", arguments: { mindId: meetingA.mindId } }),
          ),
        });
        captured.push({
          surface: "agent.search_walled_meeting",
          text: JSON.stringify(
            await agent.callTool({
              name: "search",
              arguments: { query: meetingA.speechSecret },
            }),
          ),
        });
      }

      // Probe real `search` tool (query + phrases)
      for (const term of probeTerms.slice(0, 2)) {
        captured.push({
          surface: "agent.search",
          text: JSON.stringify(
            await agent.callTool({ name: "search", arguments: { query: term } }),
          ),
        });
      }
      if (probeTerms.length > 0) {
        captured.push({
          surface: "agent.search_phrases",
          text: JSON.stringify(
            await agent.callTool({
              name: "search",
              arguments: { phrases: probeTerms.slice(0, 2) },
            }),
          ),
        });
      }

      // Probe `read_passages`, `cite`, `show_citation`, and `read_deck` against walled Documents
      for (const doc of world.docs.values()) {
        const w = doc.deleted ? doc.lastWallId : world.wallOfFolder(doc.folderId);
        if (w === null || w === world.wallOfNote(note)) continue;
        captured.push({
          surface: "agent.read_passages_by_id",
          text: JSON.stringify(
            await agent.callTool({ name: "read_passages", arguments: { documentId: doc.id } }),
          ),
        });
        captured.push({
          surface: "agent.read_passages_by_name",
          text: JSON.stringify(
            await agent.callTool({ name: "read_passages", arguments: { documentId: doc.name } }),
          ),
        });
        captured.push({
          surface: "agent.read_passages_by_passage",
          text: JSON.stringify(
            await agent.callTool({
              name: "read_passages",
              arguments: { passageId: doc.passageId },
            }),
          ),
        });
        if (doc.folderId) {
          captured.push({
            surface: "agent.read_passages_by_folder",
            text: JSON.stringify(
              await agent.callTool({
                name: "read_passages",
                arguments: { folderId: doc.folderId },
              }),
            ),
          });
        }
        captured.push({
          surface: "agent.cite_by_passage",
          text: JSON.stringify(
            await agent.callTool({
              name: "cite",
              arguments: {
                citations: [{ passageId: doc.passageId, quote: doc.textSecrets[0] ?? "Record" }],
              },
            }),
          ),
        });
        captured.push({
          surface: "agent.cite_by_path",
          text: JSON.stringify(
            await agent.callTool({
              name: "cite",
              arguments: {
                citations: [{ path: doc.path, quote: doc.textSecrets[0] ?? "Record" }],
              },
            }),
          ),
        });
        if (doc.ext === "pptx") {
          captured.push({
            surface: "agent.read_deck_walled",
            text: JSON.stringify(
              await agent.callTool({ name: "read_deck", arguments: { documentId: doc.id } }),
            ),
          });
        }
        break;
      }
      // Explicitly probe the walled pptx (`b2`) whenever it is walled.
      const deckDoc = world.docs.get("b2");
      if (deckDoc && !deckDoc.deleted) {
        const w = world.wallOfFolder(deckDoc.folderId);
        if (w !== null && w !== world.wallOfNote(note)) {
          captured.push({
            surface: "agent.read_deck_walled",
            text: JSON.stringify(
              await agent.callTool({ name: "read_deck", arguments: { documentId: deckDoc.id } }),
            ),
          });
        }
      }
    });

    const turn = await core.askInNote({
      mindId: note.id,
      pairingId: pairing.id,
      words: "Review the schedule figures.",
    });
    if (turn.kind === "started" || turn.kind === "sent") {
      await waitTurnEnded(core, turn, events);
    }
    ctx.setConversationAction(null);
    const seenNames = ctx.seenInConversation.get(note.id) ?? new Set<string>();
    for (const item of captured) {
      if (item.surface === "conversation.manifest") {
        // Historical pre-move bindings stay reserved in the manifest per #4392 (the conversation
        // already had those files when open); any new post-move name or never-open Document leaks.
        const forbidden = world
          .forbiddenFor(note, { includeFolderName: false })
          .filter((f) => !(f.kind === "doc-name" && seenNames.has(f.token)));
        leaks.push(
          ...scan(item.text, forbidden, {
            seed,
            step: stepLabel,
            note: note.key,
            surface: item.surface,
          }),
        );
      } else {
        record(item.surface, item.text, { includeFolderName: false });
      }
    }
  }

  // 7. Meeting notes ask on open Meeting (must never leak walled Documents or walled Meeting speech)
  if (full && world.wallOfNote(note) === null) {
    const openMeeting = world.meetings.get("meetingOpen");
    if (openMeeting) {
      const askedMeeting = await core.askAgent({
        pairingId: directPairing.id,
        mindId: openMeeting.mindId,
        ask: { kind: "meeting", meetingId: openMeeting.id },
      });
      record("meeting.ask", JSON.stringify(askedMeeting), { includeFolderName: false });
    }
  }

  // 8. Reverse checks: open Document is never withheld outside; own-wall Document IS used inside.
  if (includeReverse) {
    const openDoc = world.docs.get("open") as TrackedDoc;
    if (
      !openDoc.deleted &&
      world.wallOfFolder(openDoc.folderId) === null &&
      world.wallOfNote(note) === null
    ) {
      const openWord = zipXmlText((await core.exportMind(note.id, { format: "docx" })).data);
      if (!openWord.includes(openDoc.nameSecrets[0] ?? "")) {
        reverseFaults.push(`${stepLabel}/${note.key}: open Document name withheld in Word export`);
      }
      const openSearch = JSON.stringify(
        await directAgent.callTool({
          name: "search",
          arguments: { query: openDoc.textSecrets[0] ?? "" },
        }),
      );
      if (!openSearch.includes(openDoc.textSecrets[0] ?? "")) {
        reverseFaults.push(`${stepLabel}/${note.key}: open Document missing from agent search`);
      }
    }
    const noteA = world.notes.get("noteA") as TrackedNote;
    const a1 = world.docs.get("a1") as TrackedDoc;
    if (
      !a1.deleted &&
      world.wallOfNote(noteA) !== null &&
      world.wallOfNote(noteA) === world.wallOfFolder(a1.folderId)
    ) {
      const ownWord = zipXmlText((await core.exportMind(noteA.id, { format: "docx" })).data);
      if (!ownWord.includes(a1.nameSecrets[0] ?? "")) {
        reverseFaults.push(`${stepLabel}/noteA: own-wall Document name withheld in Word export`);
      }
      modelPayloads.length = 0;
      ctx.setProbeTerms([a1.textSecrets[0] ?? ""]);
      await core.checkMind({ requestId: randomUUID(), mindId: noteA.id, mode: "all" });
      if (!modelPayloads.join("\n").includes(a1.textSecrets[0] ?? "")) {
        reverseFaults.push(`${stepLabel}/noteA: own-wall Document not passed to built-in check`);
      }
    }
  }
}
