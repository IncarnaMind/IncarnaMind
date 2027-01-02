import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import type { AgentPairing } from "../../../core/api";
import { askForCorrections, askToFix, fixAllLimit, fixAllPath } from "../askAboutNote";
import { useAgentsToAsk } from "../askYourAi";
import { buttonStyle } from "../components/ui";
import { useChecksHandedFile } from "../handedFiles";
import { useLanguage, useT } from "../i18n";
import { useBackgroundAgent, useNoteAgentName, useNoteAskShown } from "../ownAiInNote";
import { askedSentences } from "../unsupportedFixes";

/**
 * Whom to ask to fix every sentence of the Note that needs a look, in one request to the User's own
 * AI (#3419), and how many there are: null with no agent to ask, or fewer than `least` to ask about
 * (two, where a claim card's own Ask covers one). `editable`: only while the Note can be written.
 * With the Note's own input, the AI its conversation runs on (#3896).
 */
export function useAskAll(
  editor: Editor,
  mindId: string,
  editable: boolean,
  least = 2,
  skipIds?: ReadonlySet<string>,
): { agent: AgentPairing; count: number } | null {
  const [first] = useAgentsToAsk(mindId);
  const noteAgent = useBackgroundAgent(mindId);
  const noteAgentName = useNoteAgentName(mindId);
  const agent = noteAgent ? { ...noteAgent, name: noteAgentName } : first;
  const path = fixAllPath(useNoteAskShown(mindId), useChecksHandedFile(mindId));
  const total = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      agent && (!editable || current.isEditable) ? askedSentences(current, skipIds).length : 0,
  });
  const limit = fixAllLimit(path);
  const count = limit === null ? total : Math.min(total, limit);
  return agent && count >= least ? { agent, count } : null;
}

/**
 * "Ask {agent} to fix N": the sentences that need a look go to the agent in one request. For a file
 * of the User's own, which the agent leaves alone, "Ask {agent} for corrections" (#4992).
 */
export function AskAgentAllButton({
  editor,
  mindId,
  ask,
  primary,
  disabled,
  neutralCount = false,
  corrections = false,
  skipIds,
  onAsked,
}: {
  editor: Editor;
  mindId: string;
  ask: { agent: AgentPairing; count: number };
  primary: boolean;
  disabled: boolean;
  neutralCount?: boolean;
  corrections?: boolean;
  skipIds?: ReadonlySet<string>;
  onAsked(): void;
}) {
  const t = useT();
  const language = useLanguage();
  return (
    <button
      type="button"
      data-testid="badge-ask-agent-all"
      disabled={disabled}
      className={buttonStyle(primary ? "primary" : "secondary", "sm")}
      onClick={() => {
        const sentences = askedSentences(editor, skipIds);
        if (sentences.length === 0) return;
        const send = corrections ? askForCorrections : askToFix;
        void send(ask.agent, mindId, editor.state, sentences);
        onAsked();
      }}
    >
      {corrections
        ? t("agents.ask.corrections", { agent: ask.agent.name })
        : t(neutralCount ? "agents.ask.fixAll.items" : "agents.ask.fixAll", {
            agent: ask.agent.name,
            count: new Intl.NumberFormat(language).format(ask.count),
          })}
    </button>
  );
}
