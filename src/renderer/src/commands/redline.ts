import type { Document } from "../../../core/api";
import { redlineOf } from "../../../shared/redline";
import { core } from "../core";
import { editorDoc } from "../editor/proposalReview";
import { startRedlineCheck } from "../editor/RedlineCheckBar";
import { translateNow } from "../i18n";
import { useNotices } from "../notices";
import { useReviewables, useReviewPanes } from "../reviewPane";
import { useAppStore } from "../store";
import type { Command, CommandContext } from "./registry";
import { documentsOf, mindLiveShown, onlyOne } from "./targets";

function selectedComparableDoc(ctx: CommandContext): Document | null {
  if (!onlyOne(ctx)) return null;
  const docs = documentsOf(ctx);
  if (docs.length !== 1) return null;
  const doc = docs[0];
  return doc?.earlierWordVersion ? doc : null;
}

function anyComparableDoc(ctx: CommandContext): Document | null {
  const direct = selectedComparableDoc(ctx);
  if (direct) return direct;
  return useAppStore.getState().documents.find((each) => each.earlierWordVersion != null) ?? null;
}

function activeRedlineMindId(ctx: CommandContext): string | null {
  const mindId = onlyOne(ctx) ? mindLiveShown(ctx) : null;
  if (!mindId) return null;
  const held = useReviewables.getState()[mindId];
  const doc = held && !held.editor.isDestroyed ? editorDoc(held.editor) : null;
  return doc && redlineOf(doc) !== null ? mindId : null;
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
    when: (ctx) => anyComparableDoc(ctx) !== null,
    run: (ctx) => {
      const doc = anyComparableDoc(ctx);
      if (doc) return openWordRedline(doc.id);
    },
  },
  {
    id: "redline.check",
    label: "redline.check",
    keywords: ["redline.keywords"],
    group: "main",
    reversible: true,
    when: (ctx) => activeRedlineMindId(ctx) !== null,
    run: (ctx) => {
      const mindId = activeRedlineMindId(ctx);
      if (mindId) {
        return startRedlineCheck(mindId, translateNow);
      }
    },
  },
];
