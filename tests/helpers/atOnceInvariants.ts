import * as Y from "yjs";
import type { Core } from "../../src/core";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { versionsNow } from "../../src/shared/readAlike";
import { stableJson } from "../../src/shared/stableJson";
import type { connectLegacyAgent } from "./agents";
import { type AtOnceWindow, snapshotOfDoc, type WindowSnapshot } from "./atOnceWindow";
import { startCore } from "./core";
import { connectToMind } from "./mindClient";
import { readMind } from "./minds";

export type FaultCategory =
  | "convergence"
  | "fresh-start"
  | "lost-words"
  | "duplicate-words"
  | "undo-isolation"
  | "refused-write"
  | "stale-verdict"
  | "access-leak";

export interface AtOnceFault {
  seed: number;
  step: string;
  category: FaultCategory;
  detail: string;
}

export interface LiveToken {
  token: string;
  actor: "win1" | "win2" | "ai" | "outside";
  blockId?: string;
}

export interface CitedDocState {
  id: string;
  contentHash: string;
  deleted: boolean;
}

const STANDING_VERDICTS = new Set(["supported", "contradicted", "unsupported", "misquoted"]);

const normSentence = (text: string): string =>
  text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^\p{L}\p{N}%. ]+/gu, "")
    .trim();

export function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const at = haystack.indexOf(needle, pos);
    if (at < 0) break;
    count += 1;
    pos = at + needle.length;
  }
  return count;
}

/** Invariant 1a: Window 1, Window 2, and Core's stored state show the exact same Note. */
export async function checkConvergence(
  seed: number,
  step: string,
  core: Core,
  mindId: string,
  win1: AtOnceWindow,
  win2: AtOnceWindow,
): Promise<{ faults: AtOnceFault[]; snap: WindowSnapshot }> {
  const faults: AtOnceFault[] = [];
  await Promise.all([win1.settled(), win2.settled()]);
  const s1 = win1.snapshot();
  const s2 = win2.snapshot();

  const [stored] = await core.readMindContents([mindId]);
  if (!stored) {
    faults.push({
      seed,
      step,
      category: "convergence",
      detail: `core.readMindContents returned nothing for live Note ${mindId}`,
    });
    return { faults, snap: s1 };
  }
  const coreDoc = new Y.Doc();
  Y.applyUpdate(coreDoc, stored.state);
  const sCore = snapshotOfDoc(coreDoc);
  coreDoc.destroy();

  const j1 = stableJson(s1.json);
  const j2 = stableJson(s2.json);
  const jCore = stableJson(sCore.json);
  if (j1 !== j2) {
    faults.push({
      seed,
      step,
      category: "convergence",
      detail: `win1 and win2 diverged:\n  win1=${s1.allText.slice(0, 160)}\n  win2=${s2.allText.slice(0, 160)}`,
    });
  }
  if (j1 !== jCore) {
    faults.push({
      seed,
      step,
      category: "convergence",
      detail: `win1 and core diverged:\n  win1=${s1.allText.slice(0, 160)}\n  core=${sCore.allText.slice(0, 160)}`,
    });
  }
  if (stableJson(s1.comments) !== stableJson(s2.comments)) {
    faults.push({
      seed,
      step,
      category: "convergence",
      detail: `comments diverged between win1 (${s1.comments.length}) and win2 (${s2.comments.length})`,
    });
  }
  if (stableJson(s1.comments) !== stableJson(sCore.comments)) {
    faults.push({
      seed,
      step,
      category: "convergence",
      detail: `comments diverged between win1 (${s1.comments.length}) and core (${sCore.comments.length})`,
    });
  }
  if (stableJson(s1.pendingProposalIds) !== stableJson(s2.pendingProposalIds)) {
    faults.push({
      seed,
      step,
      category: "convergence",
      detail: `pending proposals diverged: win1=${s1.pendingProposalIds.join(",")} win2=${s2.pendingProposalIds.join(",")}`,
    });
  }
  return { faults, snap: s1 };
}

/** Invariant 1b: A fresh start of the app from disk shows the exact same Note. */
export async function checkFreshStart(
  seed: number,
  step: string,
  dataDir: string,
  mindId: string,
  expected: WindowSnapshot,
): Promise<AtOnceFault[]> {
  const faults: AtOnceFault[] = [];
  const reopened = startCore(dataDir);
  try {
    const client = await connectToMind(reopened, mindId);
    const actual = snapshotOfDoc(client.doc);
    client.doc.destroy();
    if (stableJson(actual.json) !== stableJson(expected.json)) {
      faults.push({
        seed,
        step,
        category: "fresh-start",
        detail: `fresh start Note differs from live windows:\n  live=${expected.allText.slice(0, 160)}\n  reopened=${actual.allText.slice(0, 160)}`,
      });
    }
    if (stableJson(actual.comments) !== stableJson(expected.comments)) {
      faults.push({
        seed,
        step,
        category: "fresh-start",
        detail: `fresh start comments differ: live=${expected.comments.length} reopened=${actual.comments.length}`,
      });
    }
  } finally {
    await reopened.close();
  }
  return faults;
}

/** Invariant 2: Each side's live words appear once — never lost, never duplicated. */
export function checkWordsPresentOnce(
  seed: number,
  step: string,
  snap: WindowSnapshot,
  liveTokens: ReadonlyMap<string, LiveToken>,
): AtOnceFault[] {
  const faults: AtOnceFault[] = [];
  for (const { token, actor } of liveTokens.values()) {
    const count = countOccurrences(snap.acceptedText, token);
    if (count === 0) {
      faults.push({
        seed,
        step,
        category: "lost-words",
        detail: `lost token ${token} (written by ${actor})`,
      });
    } else if (count > 1) {
      faults.push({
        seed,
        step,
        category: "duplicate-words",
        detail: `token ${token} (written by ${actor}) appeared ${count} times`,
      });
    }
  }
  return faults;
}

/** Invariant 4: A refused write tells the program why and leaves nothing half done. */
export function checkRefusedWrite(
  seed: number,
  step: string,
  answer: { isError?: boolean; content?: { text?: string }[] },
  proposedTokens: readonly string[],
  snapAfter: WindowSnapshot,
  expectedBeforeAllText?: string,
): AtOnceFault[] {
  const faults: AtOnceFault[] = [];
  if (!answer.isError) return faults;
  const msg = (answer.content?.[0]?.text ?? "").trim();
  if (!msg || /\bundefined\b|\[object \w+\]/.test(msg)) {
    faults.push({
      seed,
      step,
      category: "refused-write",
      detail: `refused write returned unusable reason: ${JSON.stringify(msg)}`,
    });
  }
  for (const token of proposedTokens) {
    if (snapAfter.allText.includes(token)) {
      faults.push({
        seed,
        step,
        category: "refused-write",
        detail: `refused write left token ${token} half-applied in Note`,
      });
    }
  }
  if (expectedBeforeAllText !== undefined && snapAfter.allText !== expectedBeforeAllText) {
    faults.push({
      seed,
      step,
      category: "refused-write",
      detail: "refused write mutated Note text despite returning an error",
    });
  }
  return faults;
}

/** Invariant 5: A verdict never stands beside a sentence it wasn't given for. */
export async function checkVerdictsTruthful(
  seed: number,
  step: string,
  core: Core,
  mindId: string,
  win1: AtOnceWindow,
  judgedDocsByCheckId: ReadonlyMap<string, ReadonlyMap<string, string>>,
): Promise<AtOnceFault[]> {
  const faults: AtOnceFault[] = [];
  const docs = await core.listDocuments();
  const versions = versionsNow(docs);
  const liveDocsById = new Map(docs.map((d) => [d.id, d]));
  const mind = (await core.listMinds()).find((m) => m.id === mindId);
  if (!mind) return faults;
  const judged = await core.judgedWithNow(mindId);
  const pmDoc = readMind(win1.client);

  for (const span of claimSpans(pmDoc, null)) {
    const shown = claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId: mind.folderId,
      scope: null,
      judgedWith: () => judged.lines[span.check.id] ?? null,
    });
    if (!STANDING_VERDICTS.has(shown.state)) continue;

    // 1. Standing verdict's sentence must match the text it was actually given for.
    const judgedFor = normSentence(span.check.text ?? "");
    const currentText = normSentence(span.sentence.text);
    if (judgedFor && judgedFor !== currentText) {
      faults.push({
        seed,
        step,
        category: "stale-verdict",
        detail: `verdict ${shown.state} (${span.check.id}) stands beside changed sentence: judged="${judgedFor}" now="${currentText}"`,
      });
    }

    // 2. If we recorded which documents/hashes were cited when this verdict was issued,
    // any change or deletion of a cited doc must prevent a standing verdict.
    const expectedDocs = judgedDocsByCheckId.get(span.check.id);
    if (expectedDocs) {
      for (const [docId, expectedHash] of expectedDocs) {
        const live = liveDocsById.get(docId);
        if (!live) {
          faults.push({
            seed,
            step,
            category: "stale-verdict",
            detail: `verdict ${shown.state} (${span.check.id}) still stands after cited doc ${docId} was deleted`,
          });
        } else if (expectedHash && live.contentHash && live.contentHash !== expectedHash) {
          faults.push({
            seed,
            step,
            category: "stale-verdict",
            detail: `verdict ${shown.state} (${span.check.id}) still stands after cited doc ${docId} changed (${expectedHash} -> ${live.contentHash})`,
          });
        }
      }
    }
  }
  return faults;
}

type AgentClient = Awaited<ReturnType<typeof connectLegacyAgent>>;

/** Invariant 6: Outside program cannot read or write what is walled, out of scope, or deleted. */
export async function checkAccessBoundaries(
  seed: number,
  step: string,
  agent: AgentClient,
  mindId: string,
  lastVersion: string,
  forbiddenTokens: readonly string[],
  snapBefore: WindowSnapshot,
  win1: AtOnceWindow,
): Promise<AtOnceFault[]> {
  const faults: AtOnceFault[] = [];
  const probeToken = `DENIEDWRITE_S${seed}_${step.replace(/\W+/g, "")}`;

  const readAns = (await agent.callTool({
    name: "read_mind",
    arguments: { mindId, named: true },
  })) as { isError?: boolean; content?: { text?: string }[] };
  const readDump = JSON.stringify(readAns);
  if (!readAns.isError) {
    faults.push({
      seed,
      step,
      category: "access-leak",
      detail: `outside program read walled/deleted Note ${mindId}: ${readDump.slice(0, 180)}`,
    });
  }
  for (const secret of forbiddenTokens) {
    if (readDump.includes(secret)) {
      faults.push({
        seed,
        step,
        category: "access-leak",
        detail: `read_mind leaked forbidden token ${secret}`,
      });
    }
  }

  const writeAns = (await agent.callTool({
    name: "propose_changes",
    arguments: {
      mindId,
      version: lastVersion,
      changes: [{ paragraph: "¶end+", text: `Unauthorized ${probeToken}.` }],
    },
  })) as { isError?: boolean; content?: { text?: string }[] };
  const writeDump = JSON.stringify(writeAns);
  if (!writeAns.isError) {
    faults.push({
      seed,
      step,
      category: "access-leak",
      detail: `outside program wrote to walled/deleted Note ${mindId}: ${writeDump.slice(0, 180)}`,
    });
  }
  await win1.settled();
  const snapAfter = win1.snapshot();
  if (snapAfter.allText.includes(probeToken)) {
    faults.push({
      seed,
      step,
      category: "access-leak",
      detail: `unauthorized write token ${probeToken} landed in Note`,
    });
  }
  if (snapAfter.allText !== snapBefore.allText) {
    faults.push({
      seed,
      step,
      category: "refused-write",
      detail: "denied propose_changes modified Note text",
    });
  }

  const listAns = (await agent.callTool({
    name: "list_minds",
    arguments: {},
  })) as { isError?: boolean; content?: { text?: string }[]; structuredContent?: unknown };
  const listDump = JSON.stringify(listAns);
  if (listDump.includes(mindId)) {
    faults.push({
      seed,
      step,
      category: "access-leak",
      detail: `list_minds still revealed walled/deleted Note ${mindId}`,
    });
  }

  for (const secret of forbiddenTokens.slice(0, 2)) {
    const searchAns = (await agent.callTool({
      name: "search",
      arguments: { query: secret },
    })) as unknown;
    const searchDump = JSON.stringify(searchAns);
    if (searchDump.includes(secret)) {
      faults.push({
        seed,
        step,
        category: "access-leak",
        detail: `search leaked forbidden token ${secret}: ${searchDump.slice(0, 160)}`,
      });
    }
  }

  return faults;
}

/** Additional check: a previously obtained passageId from a now-walled/deleted Document must not be readable. */
export async function checkStalePassageDenied(
  seed: number,
  step: string,
  agent: AgentClient,
  passageIds: readonly string[],
  forbiddenTokens: readonly string[],
): Promise<AtOnceFault[]> {
  const faults: AtOnceFault[] = [];
  if (passageIds.length === 0) return faults;
  const readAns = (await agent.callTool({
    name: "read_passages",
    arguments: { passageIds: [...passageIds] },
  })) as { isError?: boolean; content?: { text?: string }[] };
  const dump = JSON.stringify(readAns);
  for (const secret of forbiddenTokens) {
    if (dump.includes(secret)) {
      faults.push({
        seed,
        step,
        category: "access-leak",
        detail: `read_passages with cached passageId leaked forbidden token ${secret}`,
      });
    }
  }
  return faults;
}
