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

/** By Note, the sentences its last fix asked in its conversation is about, and that request. */
const useFixing = create<{
  byMind: Readonly<Record<string, { checkIds: readonly string[]; asked: NoteAsked }>>;
}>(() => ({ byMind: {} }));

/** The agent fixing this sentence in the Note's conversation now, or null. */
export function useFixingSentence(mindId: string, checkId: string): string | null {
  const fixing = useFixing((state) => state.byMind[mindId]);
  return useNoteAsks((state) => {
    if (!fixing?.checkIds.includes(checkId)) return null;
    const ask = [
      ...Object.values(state.byConversation),
      ...Object.values(state.pendingByPairing),
    ].find((each) => each.asked === fixing.asked && each.state === "working");
    return ask?.agent ?? null;
  });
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
  };
  const checkIds = sentences.flatMap((each) => (each.checkId ? [each.checkId] : []));
  useFixing.setState((was) => ({ byMind: { ...was.byMind, [mindId]: { checkIds, asked } } }));
  return sendInNote(mindId, asked, () => askAgent(agent, mindId, ask));
}
