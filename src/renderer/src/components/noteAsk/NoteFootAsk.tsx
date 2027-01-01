import { useEffect } from "react";
import { asksOutsideNote } from "../../../../core/agents/clientDefinitions";
import {
  type AgentPairing,
  ALL_SHARED_ID,
  type LibraryGroup,
  NOT_IN_A_FOLDER_ID,
} from "../../../../core/api";
import { foldersReached } from "../../agentFolders";
import { useConnectedAgentsRead, useReadAgentsToAsk } from "../../askYourAi";
import { useT } from "../../i18n";
import { useNoAiForNote, useOwnAiPillAt } from "../../ownAiPanel";
import { useAppStore } from "../../store";
import { NoAiLine, noAiFor } from "../NoAiLine";
import { NoteCantReadLine } from "./NoteCantReadLine";
import { OwnAiPill } from "./OwnAiPill";

function anyReachesFolder(
  connected: readonly AgentPairing[],
  folderId: string | null,
  groups: readonly LibraryGroup[],
): boolean {
  return connected.some((agent) =>
    folderId === null
      ? agent.folderIds.includes(ALL_SHARED_ID) || agent.folderIds.includes(NOT_IN_A_FOLDER_ID)
      : foldersReached(groups, agent.folderIds).includes(folderId),
  );
}

/**
 * A Note's foot, where its own input stands, when that input can't show for a User whose own AI
 * is the way to ask (#3764): the pill that asks an AI of theirs IncarnaMind can't run here, or,
 * with none of theirs that reads the Note, one line with the one thing that fixes it. Either way
 * it is the Note's one place to ask. In an example, with no AI app connected and no model set up,
 * the example's own line says to connect one (#3791).
 */
export function NoteFootAsk({ mindId, example = false }: { mindId: string; example?: boolean }) {
  const t = useT();
  const pill = useOwnAiPillAt(mindId);
  const noAi = useNoAiForNote(mindId);
  useReadAgentsToAsk(null);
  const connected = useConnectedAgentsRead(null);
  const agents = useConnectedAgentsRead(mindId);
  const folderId = useAppStore(
    (state) => state.minds.find((each) => each.id === mindId)?.folderId ?? null,
  );
  const folders = useAppStore((state) => state.library?.groups);
  const questionHere = useAppStore((state) => state.questionToStart?.mindId === mindId);
  const keepRoom =
    !example &&
    (connected === null ||
      (connected.length > 0 &&
        agents === null &&
        folders !== undefined &&
        !anyReachesFolder(connected, folderId, folders)));
  const footShown =
    pill !== null || (!keepRoom && connected !== null && !(example && noAiFor(connected)) && noAi);
  useEffect(() => {
    if (!questionHere || !footShown) return;
    const lost =
      typeof document === "undefined" ||
      document.activeElement === null ||
      document.activeElement === document.body;
    useAppStore.setState(
      lost ? { bodyToFocus: mindId, questionToStart: null } : { questionToStart: null },
    );
  }, [questionHere, footShown, mindId]);
  if (pill) {
    const first = pill.agents[0];
    const elsewhere = first !== undefined && asksOutsideNote(first.client);
    return (
      <div data-testid="note-foot-ask" data-mind-id={mindId} className="mind-measure note-foot-ask">
        {elsewhere && (
          <p data-testid="note-foot-elsewhere" className="note-foot-elsewhere">
            {t("noteAsk.askElsewhere", { agent: first.name })}
          </p>
        )}
        <OwnAiPill {...pill} />
      </div>
    );
  }
  // Keep one line of room while the "no AI" line's read is still in flight so the foot above it
  // (such as a Meeting's control) never shifts under a pointer (#1741).
  if (keepRoom) {
    return (
      <div aria-hidden="true" className="mind-measure note-foot-ask">
        <span className="font-sans text-ui leading-5">&nbsp;</span>
      </div>
    );
  }
  if (connected === null) return null;
  // The example's own line says it, in the same block (ExampleLine).
  if (example && noAiFor(connected)) return null;
  if (!noAi) return null;
  if (connected.length > 0) {
    return (
      <div data-testid="note-foot-ask" data-mind-id={mindId} className="mind-measure note-foot-ask">
        <NoteCantReadLine mindId={mindId} connected={connected} testId="note-ask-no-ai" />
      </div>
    );
  }
  return (
    <div data-testid="note-foot-ask" data-mind-id={mindId} className="mind-measure note-foot-ask">
      <NoAiLine testId="note-ask" />
    </div>
  );
}
