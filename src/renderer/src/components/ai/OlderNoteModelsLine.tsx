import { useEffect, useState, useSyncExternalStore } from "react";
import type { ChatProvider, NoteModelPicks } from "../../../../core/api";
import { core } from "../../core";
import { countNow, useLanguage, useT } from "../../i18n";
import { formatCount } from "../../linkedFolders";
import { useAnswersModel } from "../../modelInUse";
import { shownModelNow, useModelNames } from "../../modelNames";
import { useAppStore } from "../../store";
import { useUndo } from "../../undo";
import { ProblemLine } from "../ProblemLine";
import { MODELS_UNDO_PLACE } from "../providers/shared";

let revision = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function bumpRevision(): void {
  revision++;
  for (const listener of listeners) listener();
}

const plural = (count: number) => (count === 1 ? "one" : "other");

/**
 * Under "Checks, edits and meetings" in Settings › AI: names Notes that still carry a per-Note
 * model pick from an earlier version on a saved service, and lets the User move them onto the
 * Settings model with Undo (#4902). Reads only while Settings › AI is open.
 */
export function OlderNoteModelsLine({
  providers,
  hasSibling = false,
}: {
  providers: readonly ChatProvider[];
  hasSibling?: boolean;
}) {
  const t = useT();
  const language = useLanguage();
  const nameOf = useModelNames();
  const answersModel = useAnswersModel();
  const rev = useSyncExternalStore(subscribe, () => revision);
  const [picks, setPicks] = useState<NoteModelPicks | null>(null);
  const [busy, setBusy] = useState(false);

  const answersKey = answersModel ? `${answersModel.providerId}\n${answersModel.modelId}` : "";
  const providersKey = providers.map((each) => each.id).join("\n");

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read when the Settings model, saved providers or an undo/redo changes.
  useEffect(() => {
    let cancelled = false;
    core.listNoteModelPicks().then(
      (result) => {
        if (!cancelled) setPicks(result);
      },
      (failure: unknown) => {
        console.error("Couldn't read older note models:", failure);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [answersKey, providersKey, rev]);

  if (!picks || picks.total === 0) return null;

  const localToCloud = picks.hasLocal && picks.settingsIsCloud;
  const count = formatCount(picks.total, language);
  const [only] = picks.groups;
  let sentence: string;
  if (picks.groups.length === 1 && only) {
    const model = nameOf(only.model.modelId, only.model.providerId).name;
    sentence = localToCloud
      ? t(`ai.jobs.olderModels.local.${plural(picks.total)}`, { count, model })
      : t(`ai.jobs.olderModels.one.${plural(picks.total)}`, { count, model });
  } else if (!localToCloud) {
    sentence = t("ai.jobs.olderModels.many", { count });
  } else if (picks.localCount === picks.total) {
    sentence = t("ai.jobs.olderModels.manyLocal", { count });
  } else {
    sentence = t("ai.jobs.olderModels.manySomeLocal", {
      count,
      localCount: formatCount(picks.localCount, language),
    });
  }

  const switchAll = async () => {
    if (busy) return;
    setBusy(true);
    const snapshot = picks.notes;
    const target = useAppStore.getState().settings?.user.chatModel ?? null;
    try {
      const forgotten = await core.forgetNoteModelPicks(snapshot);
      setPicks(null);
      bumpRevision();
      if (forgotten.length === 0) return;
      const model = target ? shownModelNow(target.modelId, target.providerId).name : "";
      const form = plural(forgotten.length);
      const changedCount = forgotten.length;
      useUndo.getState().push({
        said: (translate) =>
          translate(`ai.jobs.olderModels.switched.${form}`, {
            count: countNow(changedCount),
            model,
          }),
        name: (translate) =>
          translate(`ai.jobs.olderModels.undoName.${form}`, {
            count: countNow(changedCount),
            model,
          }),
        shownAt: MODELS_UNDO_PLACE,
        undo: async () => {
          await core.restoreNoteModelPicks(forgotten);
          bumpRevision();
        },
        redo: async () => {
          await core.forgetNoteModelPicks(forgotten);
          bumpRevision();
        },
      });
    } catch (failure: unknown) {
      useAppStore.getState().reportError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ProblemLine
      role="status"
      testId="older-note-models"
      className={hasSibling ? "mt-1.5" : undefined}
      action={{
        label: t(`ai.jobs.olderModels.action.${plural(picks.total)}`),
        testId: "older-note-models-switch",
        disabled: busy,
        onClick: () => {
          void switchAll();
        },
      }}
    >
      {sentence}
    </ProblemLine>
  );
}
