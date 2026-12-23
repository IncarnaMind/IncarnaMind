import { useRequests } from "../requests";
import { DeleteNoteConversationDialog } from "./DeleteNoteConversationDialog";
import { DeletePermanentlyDialog } from "./DeletePermanentlyDialog";
import { FirstRecordingSheet } from "./meetings/FirstRecordingSheet";
import { NotesExportDialog } from "./NotesExportDialog";
import { UnlinkFolderDialog } from "./UnlinkFolderDialog";

export function RequestedDialogs() {
  const { unlink, deletePermanently, deleteNoteConversation, clear } = useRequests();
  return (
    <>
      <FirstRecordingSheet />
      <DeletePermanentlyDialog
        request={deletePermanently}
        onClose={() => clear("deletePermanently")}
      />
      <DeleteNoteConversationDialog
        conversation={deleteNoteConversation}
        onClose={() => clear("deleteNoteConversation")}
      />
      <NotesExportDialog />
      <UnlinkFolderDialog target={unlink} onClose={() => clear("unlink")} />
    </>
  );
}
