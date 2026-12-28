/**
 * A request about a Note for the User's own AI (#3896): where the Note has its input, it goes into
 * the Note's own conversation, as if the User had typed it there, and its change is written in
 * place with the applied line and its Undo; elsewhere it is handed over by the link, as before
 * (#3373).
 */
import type { EditorState } from "@tiptap/pm/state";
import { create } from "zustand";
import {
  type AgentPairing,
  type AskedSentence,
  CITATION_NODE,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  MAX_ASKED_SENTENCES,
} from "../../core/api";
import { canShowPassage, evaluateSentenceMarkWall } from "../../core/checkRecord/wallGate";
import { readClaimCheck } from "../../shared/claimChecks";
import { fixRequestWords, webSearchRequestWords } from "../../shared/fixRequest";
import { askAgent, askFirstAgent } from "./askYourAi";
import { mindTextLanguageOf } from "./citationFormatting";
import { core } from "./core";
import { citationsOf } from "./editor/alreadyCited";
import { shownClaims } from "./editor/claimChecks";
import { checksHandedFile } from "./handedFiles";
import { languageNow } from "./i18n";
import {
  askInNote,
  backgroundAgentNow,
  heldAsked,
  type NoteAsked,
  noteAskShownNow,
  setColumnOpen,
  useNoteAsks,
} from "./ownAiInNote";
import { useAppStore } from "./store";
import { rendererAgentReach, rendererWallGate } from "./walls";

export { fixRequestWords };

/** A fix sent into a Note's conversation: the sentences it is about, and the request. */
interface Fixing {
  checkIds: readonly string[];
  asked: NoteAsked;
}

/** By Note, the fixes sent into its conversation that may still run. */
const useFixing = create<{ byMind: Readonly<Record<string, readonly Fixing[]>> }>(() => ({
  byMind: {},
}));

type Asks = ReturnType<typeof useNoteAsks.getState>;

/** The agent running `fixing` in the Note's conversation, or holding it until its reply ends. */
function fixingAgent(state: Asks, fixing: Fixing): string | null {
  const asks = [...Object.values(state.byConversation), ...Object.values(state.pendingByPairing)];
  const ask = asks.find(
    (each) =>
      each.state === "working" &&
      (each.asked === fixing.asked || heldAsked(each).includes(fixing.asked)),
  );
  return ask?.agent ?? null;
}

/** The agent fixing this sentence in the Note's conversation now, or null. */
export function useFixingSentence(mindId: string, checkId: string): string | null {
  const fixes = useFixing((state) => state.byMind[mindId]);
  return useNoteAsks((state) => {
    for (const fixing of fixes ?? []) {
      if (!fixing.checkIds.includes(checkId)) continue;
      const agent = fixingAgent(state, fixing);
      if (agent) return agent;
    }
    return null;
  });
}

/**
 * Every sentence currently being fixed in `mindId`'s conversation, keyed by check id, or null when
 * none is running: read once by `MarginChecks` rather than per check mark (#3943).
 */
export function useFixingByMind(mindId: string): ReadonlyMap<string, string> | null {
  const fixes = useFixing((state) => state.byMind[mindId]);
  const asksState = useNoteAsks((state) => (fixes && fixes.length > 0 ? state : null));
  if (!fixes || fixes.length === 0 || !asksState) return null;
  let found: Map<string, string> | null = null;
  for (const fixing of fixes) {
    const agent = fixingAgent(asksState, fixing);
    if (!agent) continue;
    found ??= new Map();
    for (const id of fixing.checkIds) {
      if (!found.has(id)) found.set(id, agent);
    }
  }
  return found;
}

/**
 * Sends `asked` through the Note's conversation, as its input's Send does: a request held behind
 * one running opens the conversation, where it shows as sent. `byLink`: the hand-off, for an agent
 * that can't run it here after all. Whether it went.
 */
export async function sendInNote(
  mindId: string,
  asked: NoteAsked,
  byLink: () => Promise<boolean>,
  { rethrow = false }: { rethrow?: boolean } = {},
): Promise<boolean> {
  try {
    const went = await askInNote(mindId, asked);
    if (went === "link") return await byLink();
    if (went === "sent") setColumnOpen(true);
    // A problem or a busy run is said on the line above the input, with what to do.
    return went === "started" || went === "sent";
  } catch (error) {
    if (rethrow) throw error;
    useAppStore.getState().reportError(error);
    return false;
  }
}

const stripFixQuotes = (sentences: readonly AskedSentence[]): AskedSentence[] =>
  sentences.map((each) => {
    if (!each.quote) return each;
    const { quote: _, ...withoutQuote } = each;
    return withoutQuote;
  });

/** Drops fix quotes drawn from a kept-inside Folder or outside `agent`'s reach; fails closed until Library state loads (#4059). */
export function gateFixQuotes(
  mindId: string,
  state: EditorState,
  sentences: readonly AskedSentence[],
  agent?: Pick<AgentPairing, "folderIds">,
): AskedSentence[] {
  const store = useAppStore.getState();
  if (!store.library || !store.documents) return stripFixQuotes(sentences);
  const folderId = store.minds?.find((each) => each.id === mindId)?.folderId ?? null;
  const reach = agent
    ? rendererAgentReach(store.library, store.documents, agent.folderIds)
    : undefined;
  const gate = rendererWallGate(store.library, store.documents, folderId, reach);
  if (gate.seesAllDocuments) return [...sentences];
  if (!state?.doc) return stripFixQuotes(sentences);
  const claimsById = new Map(
    (state.plugins ? shownClaims(state) : []).map((claim) => [claim.check.id, claim]),
  );
  const byId = new Map<
    string,
    {
      check: NonNullable<ReturnType<typeof readClaimCheck>>;
      from: number;
      to: number;
    }
  >();
  const citations: { pos: number; attrs: Partial<CitationAttributes> }[] = [];
  if (claimsById.size === 0) {
    state.doc.descendants((node, pos) => {
      if (node.type.name === CITATION_NODE) {
        citations.push({ pos, attrs: node.attrs as Partial<CitationAttributes> });
      }
      for (const mark of node.marks) {
        if (mark.type.name !== CLAIM_CHECK_MARK) continue;
        const check = readClaimCheck(mark.attrs);
        if (!check) continue;
        const end = pos + node.nodeSize;
        const entry = byId.get(check.id);
        if (!entry) {
          byId.set(check.id, { check, from: pos, to: end });
        } else {
          if (pos < entry.from) entry.from = pos;
          if (end > entry.to) entry.to = end;
        }
      }
    });
  }
  return sentences.map((each) => {
    if (!each.quote) return each;
    const claim = each.checkId ? claimsById.get(each.checkId) : undefined;
    if (claim) {
      const markWall = evaluateSentenceMarkWall(null, claim.check, gate);
      const citationsVisible = citationsOf(state, claim).every((cite) =>
        canShowPassage(cite.attributes, gate),
      );
      if (!markWall.withholdReason && !markWall.candidatesBlocked && citationsVisible) return each;
    } else {
      const found = each.checkId ? byId.get(each.checkId) : undefined;
      if (found) {
        const markWall = evaluateSentenceMarkWall(null, found.check, gate);
        const spanCitations = citations.filter(
          (cite) => cite.pos >= found.from && cite.pos < found.to,
        );
        const citationsVisible = spanCitations.every((cite) => canShowPassage(cite.attrs, gate));
        if (!markWall.withholdReason && !markWall.candidatesBlocked && citationsVisible)
          return each;
      }
    }
    const { quote: _, ...withoutQuote } = each;
    return withoutQuote;
  });
}

export type FixAllPath = "conversation" | "link";

/** Decides whether Fix all runs in the Note's conversation or by link; shared by count and send (#822). */
export const fixAllPath = (noteAskShown: boolean, handedFile: boolean): FixAllPath =>
  noteAskShown && !handedFile ? "conversation" : "link";

/** The sentence limit Fix all sends on `path`: uncapped in a Note conversation, `MAX_ASKED_SENTENCES` by link (#822). */
export const fixAllLimit = (path: FixAllPath): number | null =>
  path === "conversation" ? null : MAX_ASKED_SENTENCES;

const fixAllSentencesFor = <T>(sentences: readonly T[], path: FixAllPath): T[] => {
  const limit = fixAllLimit(path);
  return limit === null ? [...sentences] : sentences.slice(0, limit);
};

/**
 * Asks the User's own AI for the corrected words of `sentences` of a file of theirs, which it leaves
 * alone (#4992). Whether it went.
 */
export function askForCorrections(
  agent: AgentPairing,
  targetId: string,
  state: EditorState,
  sentences: AskedSentence[],
): Promise<boolean> {
  const gated = gateFixQuotes(targetId, state, sentences, agent);
  return askAgent(
    agent,
    targetId,
    { kind: "fix", sentences: fixAllSentencesFor(gated, "link") },
    undefined,
    { partial: { total: gated.length, corrections: true } },
  );
}

/** Asks the User's own AI to fix `sentences` of the Note shown in `state`. Whether it went. */
export function askToFix(
  agent: AgentPairing,
  mindId: string,
  state: EditorState,
  sentences: AskedSentence[],
): Promise<boolean> {
  // A Note that checks a handed-over file is fixed in that file, which only its own request names.
  const path = fixAllPath(noteAskShownNow(mindId), checksHandedFile(mindId));
  const target = path === "conversation" ? (backgroundAgentNow(mindId) ?? agent) : agent;
  const gated = gateFixQuotes(mindId, state, sentences, target);
  if (path === "link") {
    return askAgent(agent, mindId, { kind: "fix", sentences: fixAllSentencesFor(gated, "link") });
  }
  const language = mindTextLanguageOf(state);
  const asked: NoteAsked = {
    words: fixRequestWords(gated, language),
    quote: "",
    selection: null,
    fixAsk: true,
    fix: { sentences: gated, language },
  };
  const checkIds = gated.flatMap((each) => (each.checkId ? [each.checkId] : []));
  // Each fix keeps its sentences' marks until its own request ends; those that ended go.
  const asks = useNoteAsks.getState();
  useFixing.setState((was) => ({
    byMind: {
      ...was.byMind,
      [mindId]: [
        ...(was.byMind[mindId] ?? []).filter((each) => fixingAgent(asks, each) !== null),
        { checkIds, asked },
      ],
    },
  }));
  return sendInNote(mindId, asked, () => {
    const linkGated = gateFixQuotes(mindId, state, sentences, agent);
    const capped = fixAllSentencesFor(linkGated, "link");
    return linkGated.length > capped.length
      ? askAgent(agent, mindId, { kind: "fix", sentences: capped }, undefined, {
          partial: { total: linkGated.length },
        })
      : askAgent(agent, mindId, { kind: "fix", sentences: capped });
  });
}

/**
 * Searches the web for a claim card sentence: routes into the Note's own conversation when a
 * ticked/hosted AI can read this Note, otherwise through `askFirstAgent` (#3612, #4275).
 */
export async function searchWebWithOwnAi(mindId: string, sentence: string): Promise<void> {
  const language = languageNow();
  const text = webSearchRequestWords(sentence, language);
  const raw = typeof core.listNoteAgents === "function" ? await core.listNoteAgents(mindId) : [];
  const hosted = Array.isArray(raw) ? raw : [];
  if (hosted.length > 0) {
    const went = await sendInNote(
      mindId,
      {
        words: text,
        quote: "",
        selection: null,
        caret: "",
        composed: { kind: "web-search", sentence, language },
      },
      async () =>
        (await askFirstAgent(
          mindId,
          { kind: "question", text, composed: { kind: "web-search", sentence, language } },
          { reportNone: true, rethrow: true },
        )) === "asked",
      { rethrow: true },
    );
    if (went) setColumnOpen(true);
    return;
  }
  await askFirstAgent(
    mindId,
    { kind: "question", text, composed: { kind: "web-search", sentence, language } },
    { reportNone: true, rethrow: true },
  );
}
