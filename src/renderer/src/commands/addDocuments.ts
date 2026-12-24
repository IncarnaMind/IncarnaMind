import { MENU_COMMANDS } from "../../../shared/commands";
import { useAppStore } from "../store";
import { type Command, fromMenu } from "./registry";

const store = () => useAppStore.getState();

export const addDocumentCommands: readonly Command[] = [
  {
    ...fromMenu("documents.add"),
    shortcut: { keys: MENU_COMMANDS["documents.add"].keys, notInFields: true },
    keywords: ["documents.add.keywords"],
    group: "main",
    reversible: true,
    run: () => store().pickDocumentsOrFolder(),
  },
  {
    ...fromMenu("linkedFolder.add"),
    keywords: ["documents.add.linkFolder.keywords"],
    group: "main",
    reversible: true,
    run: () => store().addLinkedFolder(),
  },
];
