/**
 * A request about a Note for the User's own AI (#3896): where the Note has its input, it goes into
 * the Note's own conversation, as if the User had typed it there, and its change is written in
 * place with the applied line and its Undo; elsewhere it is handed over by the link, as before
 * (#3373).
 */
import type { EditorState } from "@tiptap/pm/state";
import { create } from "zustand";
import {
  type AgentAsk,
  type AgentPairing,
  type AskedSentence,
  CITATION_NODE,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
} from "../../core/api";
import {
  canShowPassage,
  createWallGate,
  evaluateSentenceMarkWall,
} from "../../core/checkRecord/wallGate";
import type { Language } from "../../core/language";
import { readClaimCheck } from "../../shared/claimChecks";
import { translate } from "../../shared/i18n";
import { quotedName } from "../../shared/naming";
import { askAgent } from "./askYourAi";
import { mindTextLanguageOf } from "./citationFormatting";
import { citationsOf } from "./editor/alreadyCited";
import { shownClaims } from "./editor/claimChecks";
import { checksHandedFile } from "./handedFiles";
import {
  askInNote,
  heldAsked,
  type NoteAsked,
  noteAskShownNow,
  setColumnOpen,
  useNoteAsks,
} from "./ownAiInNote";
import { useAppStore } from "./store";
import { hasWallOutsideFolder, keptInsideName } from "./walls";

/** What a fix asks, in the words the User would type: the sentence, what the check found, the quote. */
export function fixRequestWords(sentences: readonly AskedSentence[], language: Language): string {
  const say = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);
  const parts = (each: AskedSentence) => ({
    sentence: quotedName(each.sentence),
    verdict: say(`agents.ask.verdict.${each.verdict}`),
    quote: each.quote ? say("agents.ask.inNote.quote", { quote: quotedName(each.quote) }) : "",
  });
  const [only] = sentences;
  if (only && sentences.length === 1) return say("agents.ask.inNote.fix", parts(only));
  return say("agents.ask.inNote.fixAll", {
    count: sentences.length,
    sentences: sentences
      .map((each, at) => say("agents.ask.request.fixAll.item", { n: at + 1, ...parts(each) }))
      .join("\n"),
  });
}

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
): Promise<boolean> {
  try {
    const went = await askInNote(mindId, asked);
    if (went === "link") return await byLink();
    if (went === "sent") setColumnOpen(true);
    // A problem or a busy run is said on the line above the input, with what to do.
    return went === "started" || went === "sent";
  } catch (error) {
    useAppStore.getState().reportError(error);
    return false;
  }
}

/** Drops fix quotes drawn from a kept-inside Folder outside `mindId`'s own wall (#4059). */
export function gateFixQuotes(
  mindId: string,
  state: EditorState,
  sentences: readonly AskedSentence[],
): AskedSentence[] {
  const store = useAppStore.getState();
  if (!store.library || !store.documents || !state?.doc) return [...sentences];
  const folderId = store.minds?.find((each) => each.id === mindId)?.folderId ?? null;
  const gate = createWallGate({
    documents: store.documents,
    keptInside: (id) => keptInsideName(store.library, id, folderId),
    hasWall: hasWallOutsideFolder(store.library, folderId),
  });
  if (gate.seesAllDocuments) return [...sentences];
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

/** Asks the User's own AI to fix `sentences` of the Note shown in `state`. Whether it went. */
export function askToFix(
  agent: AgentPairing,
  mindId: string,
  state: EditorState,
  sentences: AskedSentence[],
): Promise<boolean> {
  const gated = gateFixQuotes(mindId, state, sentences);
  const ask: AgentAsk = { kind: "fix", sentences: gated };
  // A Note that checks a handed-over file is fixed in that file, which only its own request names.
  if (!noteAskShownNow(mindId) || checksHandedFile(mindId)) return askAgent(agent, mindId, ask);
  const asked: NoteAsked = {
    words: fixRequestWords(gated, mindTextLanguageOf(state)),
    quote: "",
    selection: null,
    fixAsk: true,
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
  return sendInNote(mindId, asked, () => askAgent(agent, mindId, ask));
}
