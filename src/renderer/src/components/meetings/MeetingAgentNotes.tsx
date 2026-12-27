import { useState } from "react";
import { type AgentPairing, type Meeting, NOT_IN_A_FOLDER_ID } from "../../../../core/api";
import { mindName } from "../../../../shared/naming";
import { foldersReached } from "../../agentFolders";
import { askAgent, useAgentsToAskRead, useReadAgentsToAsk } from "../../askYourAi";
import { moveIntoFolder } from "../../folderDrag";
import { folderWallOf } from "../../folders";
import { useT } from "../../i18n";
import { noteAskShownNow } from "../../ownAiInNote";
import { useAppStore } from "../../store";
import { MoveToPicker } from "../MoveToPicker";
import { type ProblemAction, ProblemLine } from "../ProblemLine";

type Translate = ReturnType<typeof useT>;

/** Write notes: in the Note's own conversation where it has its input (#3896), else by the link. */
const openIn = (
  t: Translate,
  meeting: Meeting,
  agent: AgentPairing,
  onAsked?: () => void,
  named = false,
): ProblemAction => ({
  label: named
    ? t("meetings.notesAgent.open", { agent: agent.name })
    : t("meetings.foot.writeNotes"),
  onClick: async () => {
    // Loaded when pressed: the notes' writer brings the editor's AI, which the meeting line needn't.
    const went = noteAskShownNow(meeting.mindId)
      ? await import("../../writeMeetingNotes")
          .then(({ meetingWriteNotesRequest, writeMeetingNotes }) =>
            writeMeetingNotes(
              meeting,
              meetingWriteNotesRequest(meeting, useAppStore.getState().skills, t),
              agent.id,
            ),
          )
          .catch((error: unknown) => {
            useAppStore.getState().reportError(error);
            return false;
          })
      : await askAgent(agent, meeting.mindId, { kind: "meeting", meetingId: meeting.id });
    if (went) onAsked?.();
  },
});

export function MeetingAgentNotes({
  meeting,
  agentId,
  onAsked,
}: {
  meeting: Meeting;
  agentId: string;
  onAsked?: () => void;
}) {
  const t = useT();
  const documentId = meeting.transcript?.documentId ?? undefined;
  useReadAgentsToAsk(meeting.mindId, documentId);
  const allowed = useAgentsToAskRead(meeting.mindId, documentId);
  if (!allowed || !documentId) return null;
  const agent = allowed.find((pairing) => pairing.id === agentId);
  if (!agent)
    return <MeetingAgentUnavailable meeting={meeting} agentId={agentId} onAsked={onAsked} />;
  return (
    <ProblemLine
      role="status"
      testId="meeting-agent-notes"
      action={openIn(t, meeting, agent, onAsked)}
    >
      {t(meeting.kind === "memo" ? "memos.notesAgent.ready" : "meetings.notesAgent.ready")}
    </ProblemLine>
  );
}

/**
 * Why the AI chosen for meeting notes can't write them, with the way to fix it: Move to… a Folder
 * shared with it, or Settings. Nothing once it reads both the Note and its Transcript.
 */
export function MeetingAgentUnavailable({
  meeting,
  agentId,
  onAsked,
  role = "status",
}: {
  meeting: Meeting;
  agentId: string;
  onAsked?: () => void;
  role?: "alert" | "status";
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const documentId = meeting.transcript?.documentId ?? undefined;
  useReadAgentsToAsk(meeting.mindId, documentId);
  useReadAgentsToAsk(meeting.mindId);
  useReadAgentsToAsk(null);
  const allowed = useAgentsToAskRead(meeting.mindId, documentId);
  const noteReaders = useAgentsToAskRead(meeting.mindId);
  const active = useAgentsToAskRead(null);
  const mind = useAppStore((state) => state.minds.find((item) => item.id === meeting.mindId));
  const folders = useAppStore((state) => state.library?.groups);
  const openSettings = useAppStore((state) => state.openSettings);
  if (!allowed || !active || !noteReaders || !documentId) return null;
  if (allowed.some((pairing) => pairing.id === agentId)) return null;

  const connected = active.find((pairing) => pairing.id === agentId);
  const readsNote = noteReaders.some((pairing) => pairing.id === agentId);
  const walled = mind?.folderId != null && folderWallOf(folders ?? [], mind.folderId) !== null;
  const canMove =
    !walled && !readsNote && connected?.folderIds.some((id) => id !== NOT_IN_A_FOLDER_ID) && mind;
  const settings: ProblemAction = {
    label: t("meetings.notesAgent.settings"),
    onClick: () => openSettings("ai"),
  };
  const fix: ProblemAction = canMove
    ? {
        label: t("mind.moveTo"),
        onClick: (event) => setAnchor(event.currentTarget),
      }
    : settings;
  return (
    <>
      <ProblemLine
        role={role}
        testId="meeting-agent-unavailable"
        action={fix}
        also={allowed[0] ? openIn(t, meeting, allowed[0], onAsked, true) : undefined}
      >
        {connected
          ? t(canMove ? "meetings.notesAgent.unshared" : "meetings.notesAgent.needsAccess", {
              agent: connected.name,
            })
          : t("meetings.notesAgent.unavailable")}
      </ProblemLine>
      {connected && mind && anchor && (
        <MoveToPicker
          anchor={anchor}
          name={mindName(mind) || t("mind.untitled")}
          current={mind.folderId}
          offeredFolderIds={foldersReached(folders ?? [], connected.folderIds)}
          onChoose={(folderId) => {
            setAnchor(null);
            void moveIntoFolder({ mindIds: [mind.id] }, folderId);
          }}
          onClose={() => setAnchor(null)}
        />
      )}
    </>
  );
}
