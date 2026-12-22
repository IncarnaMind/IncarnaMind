import { useRequests } from "../requests";
import { CompareVersionsPicker } from "./CompareVersionsPicker";
import { DeleteNoteConversationDialog } from "./DeleteNoteConversationDialog";
import { DeletePermanentlyDialog } from "./DeletePermanentlyDialog";
import { FirstRecordingSheet } from "./meetings/FirstRecordingSheet";
import { UnlinkFolderDialog } from "./UnlinkFolderDialog";

export function RequestedDialogs() {
  const { unlink, deletePermanently, deleteNoteConversation, compareVersions, clear } =
    useRequests();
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
      <UnlinkFolderDialog target={unlink} onClose={() => clear("unlink")} />
      <CompareVersionsPicker
        open={compareVersions !== null}
        onClose={() => clear("compareVersions")}
      />
    </>
  );
}
