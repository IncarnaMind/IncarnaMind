import { documentsAdded, useAddedDocuments } from "../addedDocuments";
import { useChecks } from "../checks";
import { startMindCheck } from "../mindCheck";
import { noteHandle } from "./handles";
import type { Command } from "./registry";

function withAdded(): string | null {
  const note = noteHandle.current;
  if (!note || note.editor.isDestroyed || useChecks.getState().running[note.mindId]) return null;
  const added = useAddedDocuments.getState().byMind[note.mindId];
  return documentsAdded(added).length > 0 ? note.mindId : null;
}

export const addedDocumentsCheck: Command = {
  id: "check.addedDocuments",
  label: "checks.added.command",
  group: "main",
  reversible: true,
  when: () => withAdded() !== null,
  run() {
    const mindId = withAdded();
    if (mindId) void startMindCheck(mindId, "added");
  },
};
