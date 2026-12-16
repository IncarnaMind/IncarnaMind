import type { AgentPairing, SearchScope } from "../../../core/api";
import { MAX_NOTE_ASK_CHARS } from "../../../shared/noteAsk";
import { useAnswers } from "../answers";
import { sendInNote } from "../askAboutNote";
import { askAgent } from "../askYourAi";
import { AskAgentLine } from "../components/AskAgentLine";
import { ProblemMark } from "../components/ProblemLine";
import { composerKey, useComposer } from "../composer";
import { useLanguage, useT } from "../i18n";
import { focusNoteAsk, noteAskShownNow, useNoteAskShown } from "../ownAiInNote";

/**
 * A Question pressed with no model in IncarnaMind and the User's own AI connected (#3373): one
 * line above the box offers that AI the words, which stay in the box. Its Ask takes the focus, so
 * a second Enter asks it. A Note with its own input is asked in its conversation (#3896).
 */
export function ComposerAskAgent({
  agents,
  draftKey,
  mindId,
  scope,
}: {
  agents: readonly AgentPairing[];
  draftKey: string;
  mindId: string | null;
  /** What the chat box searches, which the agent is told as the assistant is (#3533). */
  scope: SearchScope;
}) {
  const t = useT();
  const language = useLanguage();
  const inNote = useNoteAskShown(mindId ?? "");
  const draft = useComposer((state) => state.draft(draftKey));
  const trimmedLength = draft.text.trim().length;
  const tooLong =
    mindId !== null && inNote && draft.scope === null && trimmedLength > MAX_NOTE_ASK_CHARS;
  if (tooLong) {
    return (
      <p
        role="alert"
        data-testid="composer-ask-too-long"
        className="note-ask-limit composer-problem"
      >
        <ProblemMark />
        {t("noteAsk.tooLong", {
          count: new Intl.NumberFormat(language).format(trimmedLength),
          max: new Intl.NumberFormat(language).format(MAX_NOTE_ASK_CHARS),
        })}
      </p>
    );
  }
  const ask = (agent: AgentPairing, openChat = false) =>
    void askFromComposer(agent, { draftKey, mindId, scope, openChat });
  return (
    <AskAgentLine
      agents={agents}
      label={(agent) => t("agents.ask.action", { agent })}
      onAsk={(agent) => ask(agent)}
      {...(!inNote && { onContinue: (agent: AgentPairing) => ask(agent, true) })}
      testId="composer-ask-agent"
      className="composer-problem"
      focusAsk
    />
  );
}

/**
 * Asks `agent` what the chat box holds, or about its Note when it holds nothing: in the Note's
 * conversation where the Note has its input, else by the link. The words stay until it went.
 */
export async function askFromComposer(
  agent: AgentPairing,
  {
    draftKey,
    mindId,
    scope,
    openChat,
  }: { draftKey: string; mindId: string | null; scope: SearchScope; openChat: boolean },
): Promise<void> {
  const done = () => useAnswers.getState().dismiss(composerKey(mindId));
  const draft = useComposer.getState().draft(draftKey);
  const text = draft.text.trim();
  const what = text
    ? ({ kind: "question", text } as const)
    : mindId
      ? ({ kind: "note" } as const)
      : null;
  if (!what) return;
  const byLink = () => askAgent(agent, mindId, what, scope, { openChat });
  // A Search scope the User set in the box goes only by the link, which carries it: the Note's
  // conversation searches the Note's own.
  const note =
    mindId !== null && !openChat && draft.scope === null && noteAskShownNow(mindId) ? mindId : null;
  // With nothing typed, the Note's own input is where the User asks about it.
  if (note !== null && what.kind === "note") {
    focusNoteAsk(note);
    done();
    return;
  }
  if (note !== null && text.length > MAX_NOTE_ASK_CHARS) return;
  const went =
    note !== null
      ? await sendInNote(note, { words: text, quote: "", selection: null }, byLink)
      : await byLink();
  if (!went) return;
  if (text) useComposer.getState().update(draftKey, { text: "" });
  done();
}
