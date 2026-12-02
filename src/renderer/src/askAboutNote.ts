/**
 * A request about a Note for the User's own AI (#3896): where the Note has its input, it goes into
 * the Note's own conversation, as if the User had typed it there, and its change is written in
 * place with the applied line and its Undo; elsewhere it is handed over by the link, as before
 * (#3373).
 */
import type { EditorState } from "@tiptap/pm/state";
import { create } from "zustand";
import type { AgentAsk, AgentPairing, AskedSentence } from "../../core/api";
import type { Language } from "../../core/language";
import { translate } from "../../shared/i18n";
import { quotedName } from "../../shared/naming";
import { askAgent } from "./askYourAi";
import { mindTextLanguageOf } from "./citationFormatting";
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

/** Asks the User's own AI to fix `sentences` of the Note shown in `state`. Whether it went. */
export function askToFix(
  agent: AgentPairing,
  mindId: string,
  state: EditorState,
  sentences: AskedSentence[],
): Promise<boolean> {
  const ask: AgentAsk = { kind: "fix", sentences };
  // A Note that checks a handed-over file is fixed in that file, which only its own request names.
  if (!noteAskShownNow(mindId) || checksHandedFile(mindId)) return askAgent(agent, mindId, ask);
  const asked: NoteAsked = {
    words: fixRequestWords(sentences, mindTextLanguageOf(state)),
    quote: "",
    selection: null,
    fixAsk: true,
  };
  const checkIds = sentences.flatMap((each) => (each.checkId ? [each.checkId] : []));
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
