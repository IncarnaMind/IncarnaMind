import { MENU_COMMANDS } from "../../../shared/commands";
import { addFilesLabel } from "../addFilesAction";
import { useAppStore } from "../store";
import { type Command, fromMenu } from "./registry";

const store = () => useAppStore.getState();

export const addDocumentCommands: readonly Command[] = [
  {
    ...fromMenu("documents.add"),
    // It waits for the User's choice in a file picker; the assistant adds a folder's files itself.
    assistant: false,
    shortcut: { keys: MENU_COMMANDS["documents.add"].keys, notInFields: true },
    keywords: ["documents.add.keywords"],
    group: "main",
    reversible: true,
    run: () => store().pickDocumentsOrFolder(),
  },
  // Kept for callers that invoke the combined picker by id; ⌘K lists documents.add once.
  {
    id: "documents.addFilesOrFolder",
    assistant: false,
    palette: false,
    label: (_ctx, t) => t(addFilesLabel()),
    keywords: ["documents.add.keywords"],
    group: "main",
    reversible: true,
    run: () => store().pickDocumentsOrFolder(),
  },
  {
    ...fromMenu("linkedFolder.add"),
    // It waits for the User's choice in a file picker; the assistant adds a folder's files itself.
    assistant: false,
    keywords: ["documents.add.linkFolder.keywords"],
    group: "main",
    reversible: true,
    run: () => store().addLinkedFolder(),
  },
];
