/**
 * Seeded random walk over what an AI's edits (`read_mind` + `propose_changes`) do to a User's
 * Note in the real editor.
 *
 * Default CI runs 60 seeds in seconds (`1:60`); Nightly and sweeps use `AI_EDIT_WALK="<first>:<count>"`.
 */
import { writeFileSync } from "node:fs";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { beforeAll, describe, expect, test } from "vitest";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import {
  MIND_COMMENTS_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  type ProposalRequest,
} from "../../src/core/api";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import {
  decideProposals,
  pendingProposals,
  recordProposalRequest,
} from "../../src/shared/proposals";
import { optionsWith } from "../helpers/agentChanges";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import {
  checkAfterPropose,
  type NoteSnapshot,
  snapshotNote,
  type WalkFault,
} from "../helpers/aiEditWalkChecks";
import { parseNamedRead, planModelEdit } from "../helpers/aiEditWalkEdits";
import { buildSeedNote } from "../helpers/aiEditWalkNote";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { boundEditor, typeText } from "../helpers/editor";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { random } from "../helpers/random";

interface ToolAnswer {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
}

const DEFAULT_FIRST = 1;
const DEFAULT_COUNT = 60;
const [FIRST = DEFAULT_FIRST, COUNT = DEFAULT_COUNT] = (
  process.env.AI_EDIT_WALK ?? `${DEFAULT_FIRST}:${DEFAULT_COUNT}`
)
  .split(":")
  .map(Number);
if (!(Number.isSafeInteger(FIRST) && Number.isSafeInteger(COUNT) && FIRST >= 1 && COUNT >= 1)) {
  throw new Error('AI_EDIT_WALK must be "<first>:<count>" with positive integers');
}
const COLLECT_PATH = process.env.AI_EDIT_WALK_COLLECT ?? "";
const TRACE = process.env.AI_EDIT_WALK_TRACE === "1";
const EXPLICIT_SEEDS = process.env.AI_EDIT_WALK_SEEDS
  ? process.env.AI_EDIT_WALK_SEEDS.split(",").map(Number).filter(Number.isSafeInteger)
  : null;

type KnownIssueKey = "undoAfterMixedEdits" | "tableSortRowFormatting";

interface KnownIssueSpec {
  readonly issue: string;
  readonly description: string;
  /** Exact unique-seed count on the default CI range (1:60) so both regressions and fixes turn red. */
  readonly expectedInDefault: number;
  /** Upper bound per 100 seeds on random Nightly ranges. */
  readonly maxPer100: number;
  readonly matches: (fault: WalkFault) => boolean;
}

const KNOWN_ISSUES: Record<KnownIssueKey, KnownIssueSpec> = {
  undoAfterMixedEdits: {
    issue: "#5465",
    description: "Undo after AI replaces a User-edited Block or sequential AI edits",
    expectedInDefault: 2,
    maxPer100: 10,
    matches: (f) => f.check === "C1_undo_mismatch" && f.editKind === "unwind_undo",
  },
  tableSortRowFormatting: {
    issue: "#5465",
    description: "Table row add+sort loses cell highlight and User ownership on moved rows",
    expectedInDefault: 1,
    maxPer100: 4,
    matches: (f) =>
      f.editKind === "table_add_sort_row" &&
      (f.check === "C3_mark_lost" ||
        f.check === "C3_user_word_marked_ai" ||
        f.check === "C3_amount_marked_ai"),
  },
};

function classifyKnownIssue(fault: WalkFault): KnownIssueKey | null {
  for (const [key, spec] of Object.entries(KNOWN_ISSUES) as [KnownIssueKey, KnownIssueSpec][]) {
    if (spec.matches(fault)) return key;
  }
  return null;
}

const NAMED_PLAIN = { citation: () => null, waiting: "", busy: "" };

type UndoEntry =
  | { kind: "agentApplied"; step: string }
  | { kind: "agentWaiting"; addedIds: ReadonlySet<string> }
  | { kind: "editor" };

function stopEditorCapture(editor: Editor): void {
  yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();
}

function firstDiff(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  const start = Math.max(0, i - 60);
  return `at ${i}: expected=${a.slice(start, i + 120)} | actual=${b.slice(start, i + 120)}`;
}

function typeLetterInEditor(editor: Editor, rng: ReturnType<typeof random>, char: string): boolean {
  const candidates: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock || node.type.name !== "paragraph") return true;
    // Skip paragraphs holding a proposal or empty text
    const prop = node.attrs?.proposal as { kind?: string } | null | undefined;
    if (prop) return false;
    let hasProposalMark = false;
    let insertAt = -1;
    node.forEach((child, offset) => {
      if (
        child.marks.some(
          (m) => m.type.name === "proposalInsert" || m.type.name === "proposalDelete",
        )
      ) {
        hasProposalMark = true;
      }
      if (child.isText && child.text && child.text.length >= 2 && insertAt < 0) {
        insertAt = pos + 1 + offset + 1;
      }
    });
    if (!hasProposalMark && insertAt >= 0) candidates.push(insertAt);
    return false;
  });
  if (candidates.length === 0) return false;
  const at = rng.pick(candidates);
  stopEditorCapture(editor);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
  typeText(editor, char);
  stopEditorCapture(editor);
  return true;
}

function stagePreExistingWaiting(client: MindClient, seed: number): boolean {
  const note = namedNote(client.blocks, NAMED_PLAIN, { title: true });
  // Pick a plain non-title paragraph that isn't inside a table
  const tableBlockIds = new Set<string>();
  for (const [tableId, t] of note.tables) {
    tableBlockIds.add(tableId);
    for (const row of t.rows) {
      for (const cell of row.cells) {
        for (const at of cell.at) {
          const p = note.paragraphs[at];
          if (p) tableBlockIds.add(p.blockId);
        }
      }
    }
  }
  const targetIdx = note.paragraphs.findIndex(
    (p, idx) =>
      idx > 0 &&
      !p.heading &&
      !p.visual &&
      !p.whole &&
      !p.table &&
      !tableBlockIds.has(p.blockId) &&
      p.text.trim().length > 10 &&
      !/^\s*[-*>\d#]/.test(p.text),
  );
  if (targetIdx < 0) return false;
  const target = note.paragraphs[targetIdx];
  if (!target) return false;
  const reqId = `seed-${seed}-prewait`;
  const req: ProposalRequest = {
    source: "outside-agent",
    agent: "EarlierAI",
    pairingId: "earlier-pairing",
    createdAt: "2026-03-01T08:00:00.000Z",
  };
  let seq = 0;
  try {
    client.doc.transact(() => {
      proposeNamed(
        client.blocks,
        note,
        [{ kind: "rewrite", at: targetIdx, text: `${target.text} (earlier draft)` }],
        {
          ...optionsWith(() => `seed-${seed}-pw-${++seq}`),
          request: reqId,
        },
      );
      recordProposalRequest(client.doc, reqId, req);
    }, "seed-prewait");
    return pendingProposals(client.blocks).length > 0;
  } catch {
    return false;
  }
}

describe("AI edit random walk", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  test(`seeds ${FIRST}..${FIRST + COUNT - 1}`, async () => {
    const started = await startAgentsCore(replyingModel());
    const core = started.core;
    const folder = await core.createLibraryGroup({ name: "Walk", description: "AI edit walk" });
    const folderId = folder.id;
    const sourceDir = await createSourceFolder();
    const sourcePath = await writeSourceFile(
      sourceDir,
      "Baseline.md",
      "Quarterly baseline targets remain steady across regional operations.",
    );
    const [addedDoc] = await addAndProcess(core, [sourcePath]);
    if (!addedDoc) throw new Error("Walk source document was not added.");
    await core.assignDocumentGroup(addedDoc.id, folderId);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "WalkAgent",
      folderIds: [folderId],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    let freshCiteToken: string | undefined;
    const searchRes = (await agent.callTool({
      name: "search",
      arguments: { query: "Quarterly baseline targets" },
    })) as unknown as ToolAnswer;
    const firstPassageId = (
      searchRes.structuredContent?.passages as { passageId?: string }[] | undefined
    )?.[0]?.passageId;
    if (firstPassageId) {
      const citeRes = (await agent.callTool({
        name: "cite",
        arguments: {
          citations: [
            {
              passageId: firstPassageId,
              quote: "Quarterly baseline targets remain steady",
            },
          ],
        },
      })) as unknown as ToolAnswer;
      const token = (
        citeRes.structuredContent?.citations as { cite?: string | null }[] | undefined
      )?.[0]?.cite;
      if (typeof token === "string" && token.startsWith("[cite:")) freshCiteToken = token;
    }
    expect(freshCiteToken).toMatch(/^\[cite:/);
    const stepByMind = new Map<string, string[]>();
    const collectedFaults: WalkFault[] = [];
    const editKindCounts: Record<string, number> = {};
    const statusCounts: Record<string, number> = {};
    const seedErrors: { seed: number; error: string }[] = [];

    core.on("agents.noteChanged", (ev) => {
      if (ev.kind === "changed" && ev.step) {
        const list = stepByMind.get(ev.mindId) ?? [];
        list.push(ev.step);
        stepByMind.set(ev.mindId, list);
      }
    });

    async function runSeed(seed: number): Promise<WalkFault[]> {
      const rng = random(seed * 104729 + 31);
      const generated = buildSeedNote(seed);
      const mind = await core.createMind({ title: generated.title, folderId });
      let client = await connectToMind(core, mind.id);
      writeMind(client, generated.blocks);
      if (generated.comments.length > 0) {
        client.doc.transact(() => {
          const map = client.doc.getMap(MIND_COMMENTS_FIELD);
          for (const comment of generated.comments) map.set(comment.id, comment);
        }, "seed-comments");
      }
      await client.settled();

      let editor = boundEditor(client, [ProposalReview]);
      const faults: WalkFault[] = [];
      const cleanBaselineSnap: NoteSnapshot = snapshotNote(client.doc, editor);

      let hasPreExistingWaiting = false;
      if (generated.preExistingWaiting) {
        hasPreExistingWaiting = stagePreExistingWaiting(client, seed);
        await client.settled();
      }

      let sessionStartSnap: NoteSnapshot = snapshotNote(client.doc, editor);
      let reopenedOnce = false;
      const doneStack: UndoEntry[] = [];
      const undoneStack: UndoEntry[] = [];

      const readNamed = async () => {
        const res = (await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind.id, named: true },
        })) as unknown as ToolAnswer;
        if (res.isError) throw new Error(`read_mind failed: ${JSON.stringify(res.content)}`);
        const sc = res.structuredContent ?? {};
        const markdown = String(sc.markdown ?? "");
        const version = String(sc.version ?? "");
        return { markdown, version, parsed: parseNamedRead(markdown) };
      };

      try {
        const editCount = 1 + Math.floor(rng.next() * 5);

        for (let step = 1; step <= editCount; step++) {
          const read = await readNamed();
          const edit = planModelEdit(read.parsed, rng, generated.lang, undefined, freshCiteToken);
          if (!edit) break;
          editKindCounts[edit.kind] = (editKindCounts[edit.kind] ?? 0) + 1;

          const beforeSnap = snapshotNote(client.doc, editor);
          const beforePending = new Set(pendingProposals(client.blocks).map((p) => p.id));
          const namedBefore = namedNote(client.blocks, NAMED_PLAIN, { title: true });
          const nameToBlockId = new Map(namedBefore.paragraphs.map((p) => [p.name, p.blockId]));
          const stepsBefore = (stepByMind.get(mind.id) ?? []).length;

          if (TRACE) {
            console.log(
              `[TRACE seed=${seed} step=${step}] edit=${edit.kind} habits=${edit.habits.join(",")} changes=${JSON.stringify(edit.changes)}`,
            );
          }
          const res = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: read.version,
              changes: edit.changes,
            },
          })) as unknown as ToolAnswer;
          await client.settled();
          if (TRACE) {
            console.log(
              `[TRACE seed=${seed} step=${step}] isError=${String(res.isError)} sc=${JSON.stringify(res.structuredContent)}`,
            );
          }

          if (res.isError) {
            statusCounts.error = (statusCounts.error ?? 0) + 1;
            // A refused call must never partially mutate the Note
            const afterErrSnap = snapshotNote(client.doc, editor);
            if (afterErrSnap.json !== beforeSnap.json) {
              faults.push({
                seed,
                step,
                editKind: edit.kind,
                habits: edit.habits,
                check: "C2_untouched_block_changed",
                detail: `Refused propose_changes mutated the Note: ${JSON.stringify(res.content).slice(0, 180)}`,
              });
            }
            continue;
          }

          const sc = res.structuredContent ?? {};
          const status = String(sc.status ?? "");
          statusCounts[status || "unknown"] = (statusCounts[status || "unknown"] ?? 0) + 1;
          const afterSnap = snapshotNote(client.doc, editor);
          const afterPending = new Set(pendingProposals(client.blocks).map((p) => p.id));
          const addedPending = new Set([...afterPending].filter((id) => !beforePending.has(id)));
          const freshRead = await readNamed();

          const stepFaults = checkAfterPropose({
            seed,
            step,
            edit,
            beforeSnap,
            afterSnap,
            beforePendingCount: beforePending.size,
            nameToBlockId,
            response: sc,
            freshRead,
            blocks: client.blocks,
          });
          if (TRACE && stepFaults.length > 0) {
            console.log(
              `[TRACE-FAULT seed=${seed} step=${step}] faults=${JSON.stringify(stepFaults)}`,
            );
            const touchedIds = new Set(
              edit.changes
                .map((c) => nameToBlockId.get(c.paragraph.replace(/\+$/, "")))
                .filter((id): id is string => Boolean(id)),
            );
            const beforeNodes = (beforeSnap.doc.content ?? []).filter((n) =>
              touchedIds.has(String(n.attrs?.id ?? "")),
            );
            const afterNodes = (afterSnap.doc.content ?? []).filter(
              (n) =>
                touchedIds.has(String(n.attrs?.id ?? "")) ||
                !beforeSnap.doc.content?.some((b) => b.attrs?.id === n.attrs?.id),
            );
            console.log(`[TRACE-BEFORE seed=${seed} step=${step}] ${JSON.stringify(beforeNodes)}`);
            console.log(`[TRACE-AFTER  seed=${seed} step=${step}] ${JSON.stringify(afterNodes)}`);
          }
          faults.push(...stepFaults);

          const stepsNow = stepByMind.get(mind.id) ?? [];
          const newStep = stepsNow.length > stepsBefore ? stepsNow.at(-1) : undefined;

          if (status === "applied" && newStep) {
            doneStack.push({ kind: "agentApplied", step: newStep });
            undoneStack.length = 0;
          } else if (status === "waiting" && addedPending.size > 0) {
            // Check 1: Refusing every added waiting change restores exact pre-step Note
            stopEditorCapture(editor);
            resolveInEditor(editor, addedPending, "reject");
            await client.settled();
            const afterRejectSnap = snapshotNote(client.doc, editor);
            if (afterRejectSnap.json !== beforeSnap.json) {
              faults.push({
                seed,
                step,
                editKind: edit.kind,
                habits: edit.habits,
                check: "C1_reject_mismatch",
                detail: `Rejecting waiting change did not restore exact Note. ${firstDiff(beforeSnap.json, afterRejectSnap.json)}`,
              });
            }
            // Undo the reject so the waiting change remains active for the walk
            editor.commands.undo();
            await client.settled();
            const afterUndoRejectSnap = snapshotNote(client.doc, editor);
            if (afterUndoRejectSnap.json !== afterSnap.json) {
              faults.push({
                seed,
                step,
                editKind: edit.kind,
                habits: edit.habits,
                check: "C1_undo_mismatch",
                detail: `Undoing reject of waiting change did not restore exact waiting state. ${firstDiff(afterSnap.json, afterUndoRejectSnap.json)}`,
              });
            }
            doneStack.push({ kind: "agentWaiting", addedIds: addedPending });
            undoneStack.length = 0;
          }

          // Interleaved User action between edits (~45% chance)
          if (step < editCount && rng.next() < 0.45) {
            const actionRoll = rng.next();
            const currentPending = pendingProposals(client.blocks);
            if (actionRoll < 0.35) {
              // User types a letter in or beside a paragraph
              const ch = generated.lang === "zh" ? "测" : "q";
              if (typeLetterInEditor(editor, rng, ch)) {
                await client.settled();
                doneStack.push({ kind: "editor" });
                undoneStack.length = 0;
                if (TRACE) {
                  const um = yUndoPluginKey.getState(editor.state)?.undoManager;
                  console.log(
                    `[TRACE seed=${seed} after step=${step}] USER TYPE "${ch}" undoStackLen=${um?.undoStack.length}`,
                  );
                }
              }
            } else if (actionRoll < 0.55 && currentPending.length > 0) {
              // Accept or refuse one waiting change
              const picked = rng.pick(currentPending);
              const decision = rng.next() < 0.5 ? "accept" : "reject";
              stopEditorCapture(editor);
              resolveInEditor(editor, new Set([picked.id]), decision);
              await client.settled();
              doneStack.push({ kind: "editor" });
              undoneStack.length = 0;
              if (TRACE)
                console.log(
                  `[TRACE seed=${seed} after step=${step}] USER ${decision} ${picked.id}`,
                );
            } else if (actionRoll < 0.78 && doneStack.length > 0) {
              // Undo (and sometimes Redo right after)
              const top = doneStack.at(-1);
              if (top && top.kind !== "agentWaiting") {
                doneStack.pop();
                if (top.kind === "agentApplied") {
                  await core.undoAgentChange(top.step);
                } else {
                  editor.commands.undo();
                }
                await client.settled();
                undoneStack.push(top);
                if (TRACE)
                  console.log(`[TRACE seed=${seed} after step=${step}] USER UNDO ${top.kind}`);

                if (rng.next() < 0.55 && undoneStack.length > 0) {
                  const re = undoneStack.pop();
                  if (re) {
                    if (re.kind === "agentApplied") {
                      await core.redoAgentChange(re.step);
                    } else if (re.kind === "editor") {
                      editor.commands.redo();
                    }
                    await client.settled();
                    doneStack.push(re);
                    if (TRACE)
                      console.log(`[TRACE seed=${seed} after step=${step}] USER REDO ${re.kind}`);
                  }
                }
              }
            } else if (!reopenedOnce) {
              // Close and reopen Note: verify exact state persists across reload
              reopenedOnce = true;
              const beforeReopen = snapshotNote(client.doc, editor);
              editor.destroy();
              client.doc.destroy();
              await core.closeMind(mind.id);

              client = await connectToMind(core, mind.id);
              editor = boundEditor(client, [ProposalReview]);
              await client.settled();
              const afterReopen = snapshotNote(client.doc, editor);
              if (afterReopen.json !== beforeReopen.json) {
                faults.push({
                  seed,
                  step,
                  editKind: "reopen_note",
                  habits: [],
                  check: "C1_reopen_mismatch",
                  detail: `Closing and reopening Note changed its state. ${firstDiff(beforeReopen.json, afterReopen.json)}`,
                });
              }
              sessionStartSnap = afterReopen;
              doneStack.length = 0;
              undoneStack.length = 0;
            }
          }
        }

        // --- CHECK 1 (End of session): Unwind every step back to sessionStartSnap ---
        while (doneStack.length > 0) {
          const entry = doneStack.pop();
          if (!entry) break;
          if (entry.kind === "agentApplied") {
            const outcome = await core.undoAgentChange(entry.step);
            await client.settled();
            if (outcome !== "done") {
              faults.push({
                seed,
                step: 99,
                editKind: "unwind_undo",
                habits: [],
                check: "C1_undo_mismatch",
                detail: `core.undoAgentChange(${entry.step}) returned "${outcome}" instead of "done"`,
              });
              break;
            }
          } else if (entry.kind === "agentWaiting") {
            // Reject added waiting proposals without pushing onto editor's yUndo stack
            client.doc.transact(() => {
              decideProposals(client.blocks, (p) => entry.addedIds.has(p.id), "reject");
            }, "unwind-reject");
            await client.settled();
          } else {
            editor.commands.undo();
            await client.settled();
          }
        }

        const unwoundSnap = snapshotNote(client.doc, editor);
        const unwoundOk = unwoundSnap.json === sessionStartSnap.json;
        if (!unwoundOk) {
          faults.push({
            seed,
            step: 99,
            editKind: "unwind_undo",
            habits: [],
            check: "C1_undo_mismatch",
            detail: `Unwinding all steps did not restore exact start Note. ${firstDiff(sessionStartSnap.json, unwoundSnap.json)}`,
          });
        }

        // If pre-existing waiting proposal wasn't crossed by reopen, verify rejecting all restores cleanBaselineSnap
        if (
          unwoundOk &&
          hasPreExistingWaiting &&
          !reopenedOnce &&
          pendingProposals(client.blocks).length > 0
        ) {
          resolveInEditor(editor, "all", "reject");
          await client.settled();
          const afterRejectAll = snapshotNote(client.doc, editor);
          if (afterRejectAll.json !== cleanBaselineSnap.json) {
            faults.push({
              seed,
              step: 100,
              editKind: "reject_all_waiting",
              habits: [],
              check: "C1_reject_mismatch",
              detail: `Refusing all waiting changes did not restore exact clean Note. ${firstDiff(cleanBaselineSnap.json, afterRejectAll.json)}`,
            });
          }
        }
        void MIND_PROPOSAL_REQUESTS_FIELD;
      } finally {
        editor.destroy();
        client.doc.destroy();
        await core.closeMind(mind.id);
      }
      return faults;
    }

    const seedsToRun =
      EXPLICIT_SEEDS && EXPLICIT_SEEDS.length > 0
        ? EXPLICIT_SEEDS
        : Array.from({ length: COUNT }, (_, i) => FIRST + i);
    const knownSeeds: Record<KnownIssueKey, Set<number>> = {
      undoAfterMixedEdits: new Set(),
      tableSortRowFormatting: new Set(),
    };
    const isDefaultRange = !EXPLICIT_SEEDS && FIRST === DEFAULT_FIRST && COUNT === DEFAULT_COUNT;
    try {
      for (const seed of seedsToRun) {
        try {
          const faults = await runSeed(seed);
          if (COLLECT_PATH) {
            collectedFaults.push(...faults);
          } else if (faults.length > 0) {
            const unexpected: WalkFault[] = [];
            for (const f of faults) {
              const known = classifyKnownIssue(f);
              if (known) knownSeeds[known].add(seed);
              else unexpected.push(f);
            }
            if (unexpected.length > 0) {
              const preview = unexpected
                .slice(0, 5)
                .map(
                  (f) =>
                    `[seed=${f.seed} step=${f.step} ${f.editKind}${f.habits.length ? `+${f.habits.join(",")}` : ""}] ${f.check}: ${f.detail} ${f.responseSummary ?? ""}`,
                )
                .join("\n");
              expect(unexpected, `AI_EDIT_WALK="${seed}:1" failed:\n${preview}`).toEqual([]);
            }
          }
        } catch (err) {
          if (COLLECT_PATH) {
            seedErrors.push({ seed, error: err instanceof Error ? err.message : String(err) });
          } else {
            throw new Error(
              `AI_EDIT_WALK="${seed}:1" threw: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }
      if (!COLLECT_PATH && !EXPLICIT_SEEDS) {
        const succeededEdits = (statusCounts.applied ?? 0) + (statusCounts.waiting ?? 0);
        expect(
          succeededEdits,
          `Too few edits succeeded across ${COUNT} seeds (${JSON.stringify(statusCounts)})`,
        ).toBeGreaterThanOrEqual(Math.max(1, Math.floor(COUNT * 0.5)));
        expect(
          statusCounts.error ?? 0,
          `Too many refused propose_changes calls across ${COUNT} seeds (${JSON.stringify(statusCounts)})`,
        ).toBeLessThanOrEqual(Math.max(2, Math.ceil(COUNT * 0.02)));
        for (const [key, spec] of Object.entries(KNOWN_ISSUES) as [
          KnownIssueKey,
          KnownIssueSpec,
        ][]) {
          const seen = knownSeeds[key];
          if (isDefaultRange) {
            expect(
              seen.size,
              `Known issue ${spec.issue} (${key}: ${spec.description}) hit seeds [${[...seen].join(",")}] — update or remove its entry if fixed or regressed`,
            ).toBe(spec.expectedInDefault);
          } else {
            const cap = Math.max(2, Math.ceil((COUNT / 100) * spec.maxPer100));
            expect(
              seen.size,
              `Known issue ${spec.issue} (${key}: ${spec.description}) exceeded ${cap} seeds in ${COUNT} (${seen.size}: [${[...seen].slice(0, 10).join(",")}])`,
            ).toBeLessThanOrEqual(cap);
          }
        }
      }
    } finally {
      if (COLLECT_PATH) {
        const byCheck: Record<string, number> = {};
        const seedsByCheck: Record<string, Set<number>> = {};
        for (const f of collectedFaults) {
          byCheck[f.check] = (byCheck[f.check] ?? 0) + 1;
          const set = seedsByCheck[f.check] ?? new Set<number>();
          set.add(f.seed);
          seedsByCheck[f.check] = set;
        }
        const summary = {
          first: FIRST,
          count: COUNT,
          totalFaults: collectedFaults.length,
          seedErrors,
          statusCounts,
          editKindCounts,
          byCheck,
          uniqueSeedsByCheck: Object.fromEntries(
            Object.entries(seedsByCheck).map(([k, s]) => [k, s.size]),
          ),
          faults: collectedFaults,
        };
        writeFileSync(COLLECT_PATH, JSON.stringify(summary, null, 2), "utf8");
      }
      await agent.close();
      core.close();
    }
  }, 600_000);
});
