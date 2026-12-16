import { useEffect, useId } from "react";
import { useNoteAgents } from "../../askYourAi";
import { useT } from "../../i18n";
import { useMissingProgramFor } from "../../noteAskMissing";
import { setSelectedPairingForMind } from "../../noteConversations";
import { useBackgroundAgent } from "../../ownAiInNote";
import { AgentInlineMark } from "../agents/AgentMark";
import { CheckLineIcon, ChevronRightLineIcon } from "../icons";
import { menuClass } from "../ui";
import { usePopoverMenu } from "../usePopoverMenu";
import { pairingRunnerName } from "./turnAgent";

/**
 * The connected AI program this Note's box runs on (#4442), beside the model from the moment the
 * Note opens: plain text when one connected program can read the Note, and a popover menu button
 * when two or more can. While a request runs in this Note it shows and cannot be changed.
 */
export function NoteAgentChoice({ mindId, busy }: { mindId: string; busy: boolean }) {
  const t = useT();
  const livePairing = useBackgroundAgent(mindId);
  const missingPairing = useMissingProgramFor(mindId)?.pairing ?? null;
  const activePairing = livePairing ?? missingPairing;
  const agents = useNoteAgents(mindId);
  const menu = usePopoverMenu({ align: "end", side: "above" });
  const busyId = useId();
  useEffect(() => {
    if (busy && menu.open) menu.close();
  }, [busy, menu]);
  if (!activePairing) return null;
  const label = pairingRunnerName(activePairing);
  const named = t("noteAsk.agentNamed", { agent: label });
  if (agents.length <= 1) {
    return (
      <span
        data-testid="note-ask-agent-only"
        data-agent-id={activePairing.id}
        title={named}
        className="note-ask-model note-ask-agent note-ask-agent--plain"
      >
        <AgentInlineMark id={activePairing.client} />
        <span className="note-ask-model-name">{label}</span>
        <ChevronRightLineIcon
          className="note-ask-agent-chevron note-ask-agent-chevron--hidden"
          aria-hidden="true"
        />
      </span>
    );
  }
  const busyReason = t("noteAsk.agentBusy");
  return (
    <>
      <button
        {...menu.buttonProps}
        popoverTarget={busy ? undefined : menu.buttonProps.popoverTarget}
        type="button"
        data-testid="note-ask-agent"
        data-agent-id={activePairing.id}
        aria-label={named}
        aria-disabled={busy || undefined}
        aria-describedby={busy ? busyId : undefined}
        title={busy ? busyReason : named}
        onMouseDown={(event) => event.preventDefault()}
        className="note-ask-model note-ask-model--button note-ask-agent"
      >
        <AgentInlineMark id={activePairing.client} />
        <span className="note-ask-model-name">{label}</span>
        <ChevronRightLineIcon className="note-ask-agent-chevron" aria-hidden="true" />
      </button>
      {busy && (
        <span id={busyId} className="sr-only">
          {busyReason}
        </span>
      )}
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={t("noteAsk.agent")}
        data-testid="note-ask-agents"
        className={menuClass}
      >
        {menu.open &&
          agents.map((each) => {
            const name = pairingRunnerName(each);
            const selected = each.id === activePairing.id;
            return (
              <button
                key={each.id}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                data-testid="note-ask-agent-option"
                data-pairing-id={each.id}
                data-client={each.client ?? undefined}
                disabled={busy}
                onClick={() => {
                  if (busy) return;
                  menu.close();
                  setSelectedPairingForMind(mindId, each.id);
                }}
                className="note-column-model-item"
              >
                <span className="note-column-model-check">{selected && <CheckLineIcon />}</span>
                <span className="text-ink">{name}</span>
              </button>
            );
          })}
      </div>
    </>
  );
}
