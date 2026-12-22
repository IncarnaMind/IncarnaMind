import type { Document } from "../../../core/api";
import { core } from "../core";
import { useNotices } from "../notices";
import { useRequests } from "../requests";
import { useReviewPanes } from "../reviewPane";
import { useAppStore } from "../store";
import type { Command, CommandContext } from "./registry";
import { documentsOf, onlyOne } from "./targets";

function selectedComparableDoc(ctx: CommandContext): Document | null {
  if (!onlyOne(ctx)) return null;
  const docs = documentsOf(ctx);
  if (docs.length !== 1) return null;
  const doc = docs[0];
  return doc?.earlierWordVersion ? doc : null;
}

export async function openWordRedline(documentId: string): Promise<void> {
  try {
    const { mind, reused } = await core.compareWordVersions(documentId);
    if (reused) await useAppStore.getState().openMind(mind.id, { newTab: true });
    else await useAppStore.getState().showNewMind(mind);
    useReviewPanes.getState().open(mind.id);
  } catch (error) {
    useNotices.getState().showError(error);
  }
}

export const redlineCommands: readonly Command[] = [
  {
    id: "document.compareVersions",
    label: (ctx, t) => {
      const draft = selectedComparableDoc(ctx)?.earlierWordVersion?.draftNumber ?? 1;
      return t("redline.compareWith", { draft });
    },
    keywords: ["redline.keywords"],
    group: "main",
    appliesTo: ["document"],
    reversible: true,
    when: (ctx) => selectedComparableDoc(ctx) !== null,
    run: (ctx) => {
      const doc = selectedComparableDoc(ctx);
      if (doc) return openWordRedline(doc.id);
    },
  },
  {
    id: "redline.compare",
    label: "redline.command",
    keywords: ["redline.keywords"],
    group: "main",
    reversible: true,
    when: () => useAppStore.getState().documents.some((each) => each.earlierWordVersion != null),
    // Its picker waits for the User's choice.
    assistant: false,
    run: (ctx) => {
      const doc = selectedComparableDoc(ctx);
      if (doc) return openWordRedline(doc.id);
      useRequests.getState().ask({ compareVersions: true });
    },
  },
];
