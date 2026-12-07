import { attentionIds } from "../attention";
import { documentsOfCause, fixOrganizeProblem } from "../organizeFix";
import { allExamples, isOwnDocument, useAppStore } from "../store";
import { type Command, needsHere } from "./registry";
import { onlyOne } from "./targets";

/** The User's own Documents, as the Library counts them (#2308). */
const ownNow = () => {
  const state = useAppStore.getState();
  return state.documents.filter((document) => isOwnDocument(document, allExamples(state)));
};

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
    run: () => useAppStore.getState().openLibrary(),
  },
  {
    id: "library.reviewNext",
    label: "library.review.next",
    keywords: ["library.review.next.keywords"],
    group: "open",
    when: () => {
      const state = useAppStore.getState();
      return attentionIds(ownNow(), state.library?.assignments ?? []).some(
        (id) => !state.reviewedAttention.has(id),
      );
    },
    reversible: true,
    run: () => useAppStore.getState().reviewAttention(),
  },
  {
    id: "library.addCredit",
    label: "library.addCredit",
    keywords: ["library.addCredit.keywords"],
    group: "main",
    assistant: { never: "keys" },
    when: () => documentsOfCause("credit").length > 0,
    reversible: true,
    run: () => void fixOrganizeProblem("credit"),
  },
  {
    id: "library.checkKey",
    label: "answer.error.checkKey",
    keywords: ["library.checkKey.keywords"],
    group: "main",
    assistant: { never: "keys" },
    when: () => documentsOfCause("keyRefused").length > 0,
    reversible: true,
    run: () => void fixOrganizeProblem("keyRefused"),
  },
  {
    id: "library.chooseModel",
    label: "answer.error.chooseModel",
    keywords: ["library.chooseModel.keywords"],
    group: "main",
    assistant: { never: "keys" },
    when: () => documentsOfCause("planLimit").length > 0,
    reversible: true,
    run: () => void fixOrganizeProblem("planLimit"),
  },
];
