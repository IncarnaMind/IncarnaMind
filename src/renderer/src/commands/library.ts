import { useAppStore } from "../store";
import { type Command, needsHere } from "./registry";
import { onlyOne } from "./targets";

export const libraryCommands: readonly Command[] = [
  {
    // A Document's reference record, from its item in All (#4169).
    id: "document.citeAs",
    label: "reference.citeAs.menu",
    group: "edit",
    appliesTo: ["document"],
    reversible: true,
    ...needsHere("document.citeAs"),
    when: (ctx) => onlyOne(ctx) && ctx.here?.["document.citeAs"] !== undefined,
  },
  {
    id: "library.open",
    label: "all.open.command",
    keywords: ["all.open.keywords"],
    group: "open",
    top: 40,
    reversible: true,
    run: () => useAppStore.getState().openLibrary("all"),
  },
];
