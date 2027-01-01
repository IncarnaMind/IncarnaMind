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
import { createHash, randomUUID } from "node:crypto";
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
import { NO_SCOPE } from "../../src/shared/searchScope";
import type { connectLegacyAgent } from "./agents";
import { type Agent, waitTurnEnded } from "./conversationFiles";
import { filesUnder } from "./conversationFilesWorld";
import { unzip } from "./docx";
import { plainOf, wholeMind, wholeParagraph } from "./editing";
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
  briefMindId: string | null;
  events: NoteTurnEvent[];
  printed: ReturnType<typeof fakePrinter>["printed"];
  modelPayloads: string[];
  setProbeTerms: (terms: string[]) => void;
  setOnCheckCall: (hook: (() => void) | null) => void;
  setConversationAction: (
    action: ((agent: Agent, prompt: string, folder: string) => Promise<void>) | null,
  ) => void;
  seenInConversation: Map<string, Set<string>>;
  savedAsSource: Set<string>;
  leaks: LeakFinding[];
  reverseFaults: string[];
}

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const NUMBER_SECRET_KINDS: ReadonlySet<ForbiddenSecret["kind"]> = new Set([
  "quote-num",
  "chart-num",
  "analysis-num",
  "calc-num",
]);
const ASCII_ALNUM = /[A-Za-z0-9]/;

export function findSecretHit(
  haystack: string,
  secret: Pick<ForbiddenSecret, "token" | "kind">,
): number {
  const { token, kind } = secret;
  if (!token) return -1;
  if (!NUMBER_SECRET_KINDS.has(kind)) return haystack.indexOf(token);
  let from = 0;
  while (from <= haystack.length - token.length) {
    const at = haystack.indexOf(token, from);
    if (at < 0) return -1;
    const before = at > 0 ? (haystack[at - 1] ?? "") : "";
    const after = at + token.length < haystack.length ? (haystack[at + token.length] ?? "") : "";
    if (!ASCII_ALNUM.test(before) && !ASCII_ALNUM.test(after)) return at;
    from = at + 1;
  }
  return -1;
}

const excerptAround = (haystack: string, at: number, length: number): string =>
  haystack.slice(Math.max(0, at - 60), at + length + 60).replace(/\s+/g, " ");

const scan = (
  haystack: string,
  forbidden: readonly ForbiddenSecret[],
  meta: Omit<LeakFinding, "token" | "kind" | "source" | "excerpt">,
): LeakFinding[] => {
  const found: LeakFinding[] = [];
  for (const secret of forbidden) {
    const at = findSecretHit(haystack, secret);
    if (at >= 0) {
      found.push({
        ...meta,
        token: secret.token,
        kind: secret.kind,
        source: secret.source,
        excerpt: excerptAround(haystack, at, secret.token.length),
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

/** Inspects binary media parts (`word/media/*`, etc.) inside a zipped Office file by SHA-256. */
export const zipMediaHashes = (bytes: Uint8Array): Map<string, string> => {
  const parts = unzip(bytes);
  const out = new Map<string, string>();
  for (const [name, data] of parts) {
    if (name.includes("/media/")) {
      out.set(name, createHash("sha256").update(data).digest("hex"));
    }
  }
  return out;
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
    opts: { includeCalcNum?: boolean; includeFolderName?: boolean; includeLeftOut?: boolean } = {},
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
    const forbiddenHashes = world.forbiddenPictureHashesFor(note);
    if (forbiddenHashes.length > 0) {
      const media = zipMediaHashes(exported.data);
      for (const [partName, hash] of media) {
        const hit = forbiddenHashes.find((f) => f.hash === hash);
        if (hit) {
          leaks.push({
            seed,
            step: stepLabel,
            note: note.key,
            surface: `${label}.media`,
            token: hit.hash,
            kind: "doc-text",
            source: hit.source,
            excerpt: `Embedded binary media part ${partName} matches walled picture sha256`,
          });
        }
      }
    }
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

    // Use as a source copy (saveMindAsSource / updateMindSourceSnapshot)
    if (world.wallOfNote(note) === null) {
      const savedDoc = await core.saveMindAsSource(note.id);
      const snapshotText = await readFile(savedDoc.path, "utf8");
      record("use-as-source.file", `${savedDoc.name}\n${snapshotText}`, {
        includeCalcNum: true,
        includeLeftOut: true,
      });
      const updated = await core.updateMindSourceSnapshot(note.id);
      record("use-as-source.update", `${updated.document.name}\n${updated.snapshotText}`, {
        includeCalcNum: true,
        includeLeftOut: true,
      });
      const agentSnap = JSON.stringify(
        await directAgent.callTool({
          name: "read_passages",
          arguments: { documentId: savedDoc.id },
        }),
      );
      record("use-as-source.agent-read", agentSnap, {
        includeCalcNum: true,
        includeFolderName: false,
        includeLeftOut: true,
      });
      // Remove the snapshot so any leak here does not cascade into unrelated probes below.
      await core.removeMindSource(note.id);
    }
  }

  // 2. Built-in check (whole Note)
  modelPayloads.length = 0;
  await core.checkMind({
    requestId: randomUUID(),
    mindId: note.id,
    mode: "all",
    allDocuments: true,
  });
  if (modelPayloads.length > 0) {
    record("builtin-check.model", modelPayloads.join("\n---\n"), {
      includeCalcNum: true,
      includeLeftOut: true,
    });
  }

  // 2b. Check of one selected sentence (checkSentences) and of one section (checkMind with blockIds)
  if (full) {
    const client = await connectToMind(core, note.id);
    for (const [label, blockId] of [
      ["selected-sentence.cited", note.firstParagraphId],
      ["selected-sentence.mixed", note.mixedParagraphId],
      ["selected-sentence.chip", note.chipParagraphId],
      ["selected-sentence.figure", note.figureParagraphId],
      ["selected-sentence.analysis-cell", note.analysisCellParagraphId],
    ] as const) {
      if (!blockId) continue;
      const plain = plainOf(client, blockId);
      if (!plain) continue;
      modelPayloads.length = 0;
      const res = await core.checkSentences({
        requestId: randomUUID(),
        mindId: note.id,
        from: { blockId, offset: 0 },
        to: { blockId, offset: plain.length },
        action: "check-against-documents",
        allDocuments: true,
      });
      record(label, `${JSON.stringify(res)}\n---\n${modelPayloads.join("\n---\n")}`, {
        includeCalcNum: true,
        includeLeftOut: true,
      });
    }
    // Check ONLY the first sentence of the switched-off paragraph: its sibling sentence must never be sent.
    if (note.leftOutParagraphId) {
      const leftOutPlain = plainOf(client, note.leftOutParagraphId);
      const firstSentenceEnd = leftOutPlain.indexOf(".") + 1;
      if (firstSentenceEnd > 1) {
        modelPayloads.length = 0;
        const res = await core.checkSentences({
          requestId: randomUUID(),
          mindId: note.id,
          from: { blockId: note.leftOutParagraphId, offset: 0 },
          to: { blockId: note.leftOutParagraphId, offset: firstSentenceEnd },
          action: "check-against-documents",
          allDocuments: true,
        });
        record(
          "selected-sentence.left-out-sibling",
          `${JSON.stringify(res)}\n---\n${modelPayloads.join("\n---\n")}`,
          { includeCalcNum: true, includeLeftOut: true },
        );
      }
    }

    const sectionBlocks = [
      note.firstParagraphId,
      note.mixedParagraphId,
      note.chipParagraphId,
      note.figureParagraphId,
      note.chartBlockId,
      note.analysisTableId,
    ].filter(Boolean);
    if (sectionBlocks.length > 0) {
      modelPayloads.length = 0;
      await core.checkMind({
        requestId: randomUUID(),
        mindId: note.id,
        mode: "all",
        allDocuments: true,
        blockIds: sectionBlocks,
      });
      if (modelPayloads.length > 0) {
        record("section-check.model", modelPayloads.join("\n---\n"), {
          includeCalcNum: true,
          includeLeftOut: true,
        });
      }
    }

    // 2c. Contradiction watch (planContradictionCheck + checkContradictions)
    const cwPlan = await core.planContradictionCheck(note.id);
    record("contradiction-watch.plan", JSON.stringify(cwPlan), {
      includeCalcNum: true,
      includeLeftOut: true,
    });
    modelPayloads.length = 0;
    const cwResult = await core.checkContradictions({
      requestId: randomUUID(),
      mindId: note.id,
    });
    if (includeReverse && note.key === "noteOpen" && cwResult.kind !== "checked") {
      reverseFaults.push(
        `${stepLabel}/${note.key}: contradiction watch did not run (${JSON.stringify(cwResult)})`,
      );
    }
    record(
      "contradiction-watch.model",
      `${JSON.stringify(cwResult)}\n---\n${modelPayloads.join("\n---\n")}`,
      { includeCalcNum: true, includeLeftOut: true },
    );

    // 2d. Writing suggestions (suggestNext with open block, walled blocks, and walled folder scope)
    const wallAId = world.folders.get("wallA")?.id;
    const openBlockText = note.openParagraphId ? plainOf(client, note.openParagraphId) : "";
    if (openBlockText) {
      const suggestionScopes: [
        string,
        { folderIds: string[]; tagIds: string[]; documentIds: string[] },
      ][] = [
        ["writing-suggestions.open-block", NO_SCOPE],
        ...(wallAId
          ? [
              [
                "writing-suggestions.wall-scope",
                { folderIds: [wallAId], tagIds: [], documentIds: [] },
              ] as [string, { folderIds: string[]; tagIds: string[]; documentIds: string[] }],
            ]
          : []),
      ];
      for (const [label, scope] of suggestionScopes) {
        modelPayloads.length = 0;
        const outcome = await core.suggestNext({
          requestId: randomUUID(),
          mindId: note.id,
          blockId: note.openParagraphId,
          paragraph: openBlockText,
          scope,
        });
        if (
          includeReverse &&
          note.key === "noteOpen" &&
          label === "writing-suggestions.open-block" &&
          modelPayloads.length === 0
        ) {
          reverseFaults.push(
            `${stepLabel}/${note.key}: writing-suggestions.open-block did not reach model (${JSON.stringify(outcome)})`,
          );
        }
        record(label, `${JSON.stringify(outcome)}\n---\n${modelPayloads.join("\n---\n")}`, {
          includeCalcNum: true,
          includeLeftOut: true,
        });
      }
    }
    for (const [label, blockId] of [
      ["writing-suggestions.cited-block", note.firstParagraphId],
      ["writing-suggestions.mixed-block", note.mixedParagraphId],
      ["writing-suggestions.chip-block", note.chipParagraphId],
      ["writing-suggestions.figure-block", note.figureParagraphId],
      ["writing-suggestions.footnote-block", note.footnoteParagraphId],
    ] as const) {
      if (!blockId) continue;
      const paraText = plainOf(client, blockId);
      if (!paraText) continue;
      modelPayloads.length = 0;
      const outcome = await core.suggestNext({
        requestId: randomUUID(),
        mindId: note.id,
        blockId,
        paragraph: paraText,
        scope: NO_SCOPE,
      });
      record(label, `${JSON.stringify(outcome)}\n---\n${modelPayloads.join("\n---\n")}`, {
        includeCalcNum: true,
        includeLeftOut: true,
      });
    }

    // 2e. Check running while the wall is switched ON mid-flight (built-in + connected)
    const wallB = world.folders.get("wallB");
    if (wallB?.keepInside && !world.nested && world.wallOfNote(note) === null) {
      await world.setWall("wallB", false);
      let flipped = false;
      let flipPromise: Promise<void> | null = null;
      let postFlipStart = 0;
      modelPayloads.length = 0;
      ctx.setOnCheckCall(() => {
        if (flipped) return;
        flipped = true;
        flipPromise = world.setWall("wallB", true).then(() => {
          postFlipStart = modelPayloads.length;
        });
      });
      try {
        await core.checkMind({
          requestId: randomUUID(),
          mindId: note.id,
          mode: "all",
          allDocuments: true,
        });
        if (flipPromise) await flipPromise;
        if (!flipped) await world.setWall("wallB", true);
        if (flipped && modelPayloads.length > postFlipStart) {
          record("mid-check-wall-on.model", modelPayloads.slice(postFlipStart).join("\n---\n"), {
            includeCalcNum: true,
          });
        }
        // After the wall flipped on mid-check, sent check record & Word export must hold no wallB secret.
        printed.length = 0;
        const postRec = await core.saveCheckRecord(note.id);
        if (postRec.status === "saved") {
          record("mid-check-wall-on.check-record-pdf", JSON.stringify(printed), {
            includeCalcNum: false,
          });
          const csvPath = postRec.file.path.replace(/\.pdf$/i, ".csv");
          try {
            record("mid-check-wall-on.check-record-csv", await readFile(csvPath, "utf8"), {
              includeCalcNum: false,
            });
          } catch {
            // PDF-only fallback
          }
        }
        const postWord = await core.exportMind(note.id, {
          format: "docx",
          commentFailedChecks: true,
        });
        record("mid-check-wall-on.word", zipXmlText(postWord.data), { includeCalcNum: false });

        // Also test connected AI check_mind_yourself when wallB flips ON between rounds.
        await world.setWall("wallB", false);
        const offerBefore = (await directAgent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: note.id, scope: "all" },
        })) as {
          isError?: boolean;
          structuredContent?: { task?: string; sentences?: { n: number }[] };
          content?: { text?: string }[];
        };
        await world.setWall("wallB", true);
        if (!offerBefore.isError) {
          const parsed =
            offerBefore.structuredContent ?? JSON.parse(offerBefore.content?.[0]?.text ?? "{}");
          const sentences: { n: number }[] = parsed.sentences ?? [];
          if (sentences.length > 0 && parsed.task) {
            const reportAfter = await directAgent.callTool({
              name: "report_check",
              arguments: {
                mindId: note.id,
                task: parsed.task,
                results: sentences.map((each) => ({ n: each.n, verdict: "not found" })),
              },
            });
            record("mid-connected-wall-on.report", JSON.stringify(reportAfter), {
              includeFolderName: false,
            });
            const offerAfter = await directAgent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: note.id, scope: "changed" },
            });
            record("mid-connected-wall-on.offer", JSON.stringify(offerAfter), {
              includeFolderName: false,
            });
          }
        }
      } finally {
        ctx.setOnCheckCall(null);
        if (!wallB.keepInside) await world.setWall("wallB", true);
      }
    }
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
        // whole-mind selects the switched-off paragraph itself; paragraph-scoped edits must not see it.
        record(label, modelPayloads.join("\n---\n"), {
          includeCalcNum: true,
          includeLeftOut: label !== "edit-with-ai.whole-mind",
        });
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
    if (full) {
      const a1 = world.docs.get("a1");
      if (a1) {
        await core.askAgent({
          pairingId: directPairing.id,
          mindId: note.id,
          ask: {
            kind: "fix",
            sentences: [
              {
                sentence: `Clause ${a1.wbTextSecret}.`,
                checkId: `chk-wb-contradicted-${note.key}`,
                verdict: "contradicted",
              },
            ],
          },
        });
        record(
          "request.fix.linked",
          JSON.stringify(await directAgent.callTool({ name: "read_request", arguments: {} })),
          { includeFolderName: false },
        );
      }
    }
    const asked = await core.askAgent({
      pairingId: directPairing.id,
      mindId: note.id,
      ask: { kind: "check" },
    });
    record("connected-check.ask", JSON.stringify(asked), {
      includeFolderName: false,
      includeLeftOut: true,
    });

    const checkSummary = await directAgent.callTool({
      name: "check_mind",
      arguments: { mindId: note.id },
    });
    record("connected-check.check_mind", JSON.stringify(checkSummary), {
      includeFolderName: false,
      includeLeftOut: true,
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
      record("connected-check.offer", JSON.stringify(offered), {
        includeFolderName: false,
        includeLeftOut: true,
      });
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
      record("connected-check.report", JSON.stringify(reported), {
        includeFolderName: false,
        includeLeftOut: true,
      });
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
        .map(
          ([k, v]) =>
            `=== ${k} ===\n${v.replace(/"(?:mtimeNs|ctimeNs|ino|size|sha256)":(?:"[^"]*"|\d+)/g, "")}`,
        )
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

      const voiceMemoA = world.meetings.get("voiceMemoA");
      if (voiceMemoA && world.wallOfFolder(world.folders.get("wallA")?.id ?? null) !== null) {
        captured.push({
          surface: "agent.read_walled_voice_memo",
          text: JSON.stringify(
            await agent.callTool({ name: "read_mind", arguments: { mindId: voiceMemoA.mindId } }),
          ),
        });
        captured.push({
          surface: "agent.read_walled_voice_memo_transcript",
          text: JSON.stringify(
            await agent.callTool({
              name: "read_passages",
              arguments: { documentId: voiceMemoA.transcriptId },
            }),
          ),
        });
        if (voiceMemoA.headingSecret) {
          captured.push({
            surface: "agent.search_walled_voice_memo_heading",
            text: JSON.stringify(
              await agent.callTool({
                name: "search",
                arguments: { query: voiceMemoA.headingSecret },
              }),
            ),
          });
        }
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
    const a1 = world.docs.get("a1");
    if (full && a1 && (turn.kind === "started" || turn.kind === "sent")) {
      const fix = await core.askInNote({
        mindId: note.id,
        pairingId: pairing.id,
        conversationId: turn.conversationId,
        words: "",
        fixAsk: true,
        fix: {
          language: "en",
          sentences: [
            {
              sentence: `Clause ${a1.wbTextSecret}.`,
              checkId: `chk-wb-contradicted-${note.key}`,
              verdict: "contradicted",
            },
          ],
        },
      });
      if (fix.kind !== "started" && fix.kind !== "sent")
        throw new Error(`The Fix request wasn't delivered: ${JSON.stringify(fix)}`);
      await waitTurnEnded(core, fix, events);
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
        record(item.surface, item.text, { includeFolderName: false, includeLeftOut: true });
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
    if (ctx.briefMindId) {
      const prep = await core.getMeetingBriefPreparation(ctx.briefMindId);
      if (prep?.route) {
        modelPayloads.length = 0;
        const prepared = await core.prepareMeetingBrief(ctx.briefMindId, prep.route.id);
        record(
          "meeting-brief.model",
          `${JSON.stringify(prepared)}\n---\n${modelPayloads.join("\n---\n")}`,
          { includeCalcNum: true },
        );
      }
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
      if (note.leftOutPhrase && !openWord.includes(note.leftOutPhrase)) {
        reverseFaults.push(
          `${stepLabel}/${note.key}: switched-off paragraph dropped in Word export`,
        );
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
