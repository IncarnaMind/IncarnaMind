import { EditorContent } from "@tiptap/react";
import { useReadAgentsToAsk } from "../askYourAi";
import { AskAgentAllButton, useAskAll } from "../editor/AskAgentAll";
import { MindIdContext } from "../editor/mindContext";
import type { FileCheckView } from "../fileCheck";
import { type CheckPlace, useCheckEditor } from "./checkEditor";

/**
 * "Ask {agent} to fix N" in a file's or a Canvas's check card (#3419, #4170): every sentence of it
 * that needs a look goes to the User's own AI in one request, as a Note's card sends its own.
 */
export function FileAskAll({
  file,
  place,
  neutralCount = false,
  onAsked,
}: {
  file: FileCheckView;
  place: CheckPlace;
  neutralCount?: boolean;
  onAsked(): void;
}) {
  const { editor, targetId } = useCheckEditor(file, place, true);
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
            neutralCount={neutralCount}
            onAsked={onAsked}
          />
        </div>
      )}
    </MindIdContext.Provider>
  );
}
