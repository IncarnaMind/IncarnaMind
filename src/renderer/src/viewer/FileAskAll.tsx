import { EditorContent } from "@tiptap/react";
import { useReadAgentsToAsk } from "../askYourAi";
import { AskAgentAllButton, useAskAll } from "../editor/AskAgentAll";
import { MindIdContext } from "../editor/mindContext";
import type { FileCheckView } from "../fileCheck";
import { useCheckEditor } from "./checkEditor";

/**
 * "Ask {agent} to fix N" in a file's check card (#3419, #4170): every sentence of the file that
 * needs a look goes to the User's own AI in one request, as a Note's card sends its own.
 */
export function FileAskAll({
  file,
  documentId,
  onAsked,
}: {
  file: FileCheckView;
  documentId: string;
  onAsked(): void;
}) {
  const { editor, targetId } = useCheckEditor(file, documentId, true);
  const mindId = targetId ?? file.checkDoc.targetId;
  useReadAgentsToAsk(mindId);
  // A file's claim cards are read only, so even one sentence is asked about from here.
  const ask = useAskAll(editor, mindId, false, 1);
  return (
    <MindIdContext.Provider value={mindId}>
      <div hidden>
        <EditorContent editor={editor} />
      </div>
      {ask && (
        <div className="check-card-actions">
          <AskAgentAllButton
            editor={editor}
            mindId={mindId}
            ask={ask}
            primary
            disabled={false}
            onAsked={onAsked}
          />
        </div>
      )}
    </MindIdContext.Provider>
  );
}
