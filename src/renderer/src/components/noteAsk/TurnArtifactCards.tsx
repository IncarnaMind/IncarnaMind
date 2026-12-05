import { useMemo } from "react";
import type { AiOutput, AiOutputVersion, NoteStep, NoteTurn } from "../../../../core/api";
import { mindName } from "../../../../shared/naming";
import { outputsForTurn, useAiOutputsStore } from "../../aiOutputsStore";
import { useCanvases } from "../../canvases";
import { useT } from "../../i18n";
import { showNoteChange } from "../../mindChanges";
import { useNamedChanges } from "../../namedChanges";
import { setColumnOpen } from "../../ownAiInNote";
import { useAppStore } from "../../store";
import { ArtifactReplyCard } from "./ArtifactReplyCard";
import { madeKind } from "./madeSteps";
import { SavedFileCard } from "./SavedFileCard";

interface NoteCardModel {
  mindId: string;
  title: string;
  deleted: boolean;
  created: boolean;
  changedCount: number;
  waitingCount: number;
  firstBlockId: string | null;
  requests: readonly string[];
  turnId: string;
  outputId: string | null;
  version: number | null;
}

interface CanvasCardModel {
  canvasId: string;
  title: string;
  deleted: boolean;
  outputId: string;
  version: number;
}

interface PersistedFileCardModel {
  output: AiOutput;
  version: AiOutputVersion;
}

/**
 * Computes all deduplicated artifact cards (Notes, Canvases, Word files, handed files) for a
 * conversation turn, combining live `made` steps with persisted `aiOutputs` so cards show every
 * thing the reply made or changed with its exact version number across live runs and reloads.
 */
export function useTurnArtifactCards({
  turn,
  state,
  madeSteps,
  changedInTurn,
}: {
  turn: NoteTurn;
  state: string;
  madeSteps: readonly NoteStep[];
  changedInTurn: number;
}) {
  const aiOutputs = useAiOutputsStore((s) => s.items);
  const minds = useAppStore((s) => s.minds);
  const canvases = useCanvases((s) => s.canvases);
  const finished = state === "landed" || state === "stopped" || state === "failed";

  return useMemo(() => {
    const turnOutputs = outputsForTurn(aiOutputs, turn.id);
    const outputByTarget = new Map<string, { output: AiOutput; version: AiOutputVersion }>();
    for (const entry of turnOutputs) {
      outputByTarget.set(entry.output.id, entry);
    }

    // 1. Notes (one card per mindId).
    const noteCards: NoteCardModel[] = [];
    const seenMinds = new Set<string>();

    // Live steps first so live waiting counts and order match what happened during the turn.
    for (const step of madeSteps) {
      if (step.kind !== "call") continue;
      const kind = madeKind(step);
      if (kind !== "note" && kind !== "changed") continue;
      const mindId =
        step.mindId ??
        minds.find((each) => kind === "note" && each.title === step.summary)?.id ??
        "";
      const key = mindId ? `id:${mindId}` : `title:${step.summary}`;
      if (seenMinds.has(key)) continue;
      seenMinds.add(key);
      const live = mindId ? minds.find((each) => each.id === mindId) : undefined;
      const persisted = mindId ? outputByTarget.get(`note:${mindId}`) : undefined;
      const deleted = Boolean(
        mindId &&
          !live &&
          (persisted?.output.deleted ||
            (mindId === turn.mindId && turn.mindDeleted) ||
            minds.length > 0),
      );
      const title = (live && mindName(live)) || persisted?.version.name || step.summary;
      const waitingCount = Math.max(step.waiting ?? 0, persisted?.version.note?.waitingCount ?? 0);
      noteCards.push({
        mindId,
        title,
        deleted,
        created: kind === "note" || Boolean(persisted?.version.note?.created),
        changedCount: persisted?.version.note?.changedCount ?? 0,
        waitingCount,
        firstBlockId: persisted?.version.note?.firstBlockId ?? null,
        requests: persisted?.version.note?.requests ?? [],
        turnId: turn.id,
        outputId: mindId ? `note:${mindId}` : null,
        version: persisted?.version.version ?? null,
      });
    }

    // Persisted Note outputs (includes edits to the conversation's own Note & reload persistence).
    for (const { output, version } of turnOutputs) {
      if (output.kind !== "note" || !version.note) continue;
      const mindId = version.note.mindId;
      const key = `id:${mindId}`;
      if (seenMinds.has(key)) continue;
      seenMinds.add(key);
      const live = minds.find((each) => each.id === mindId);
      const deleted = output.deleted || (!live && minds.length > 0);
      noteCards.push({
        mindId,
        title: (live && mindName(live)) || version.name || output.name,
        deleted,
        created: version.note.created,
        changedCount: version.note.changedCount,
        waitingCount: version.note.waitingCount,
        firstBlockId: version.note.firstBlockId,
        requests: version.note.requests,
        turnId: version.note.turnId || turn.id,
        outputId: output.id,
        version: version.version,
      });
    }

    // Fallback for legacy turns (before ai_outputs) that recorded changedCount > 0.
    if (
      finished &&
      changedInTurn > 0 &&
      turn.mindId !== "" &&
      !seenMinds.has(`id:${turn.mindId}`)
    ) {
      seenMinds.add(`id:${turn.mindId}`);
      const live = minds.find((each) => each.id === turn.mindId);
      const deleted = Boolean(!live && (turn.mindDeleted || minds.length > 0));
      noteCards.push({
        mindId: turn.mindId,
        title: (live && mindName(live)) || turn.mindTitle,
        deleted,
        created: false,
        changedCount: changedInTurn,
        waitingCount: 0,
        firstBlockId: null,
        requests: [],
        turnId: turn.id,
        outputId: `note:${turn.mindId}`,
        version: null,
      });
    }

    const shownNoteCards = finished
      ? noteCards
      : noteCards.filter((each) => each.mindId !== turn.mindId);

    // 2. Canvases (one card per canvasId).
    const canvasCards: CanvasCardModel[] = [];
    const seenCanvases = new Set<string>();
    for (const step of madeSteps) {
      if (step.kind !== "call" || madeKind(step) !== "canvas" || !step.canvasId) continue;
      if (seenCanvases.has(step.canvasId)) continue;
      seenCanvases.add(step.canvasId);
      const live = canvases.find((each) => each.id === step.canvasId);
      const persisted = outputByTarget.get(`canvas:${step.canvasId}`);
      const versionNumber = persisted?.version.version ?? step.canvasVersion ?? 1;
      canvasCards.push({
        canvasId: step.canvasId,
        title: live?.title || persisted?.version.name || step.summary,
        deleted: canvases.length > 0 && !live,
        outputId: `canvas:${step.canvasId}`,
        version: versionNumber,
      });
    }
    for (const { output, version } of turnOutputs) {
      if (output.kind !== "canvas" || !version.canvas) continue;
      const canvasId = version.canvas.canvasId;
      if (seenCanvases.has(canvasId)) continue;
      seenCanvases.add(canvasId);
      const live = canvases.find((each) => each.id === canvasId);
      canvasCards.push({
        canvasId,
        title: live?.title || version.name || output.name,
        deleted: output.deleted || (canvases.length > 0 && !live),
        outputId: output.id,
        version: version.version,
      });
    }

    // 3. Word files and handed files (live steps + persisted fallback after reload).
    const liveFileSteps: {
      step: Extract<NoteStep, { kind: "call" }>;
      outputId: string | null;
      version: number | null;
    }[] = [];
    const seenFileIds = new Set<string>();
    for (const step of madeSteps) {
      if (step.kind !== "call") continue;
      const kind = madeKind(step);
      if (kind !== "file" && kind !== "handed") continue;
      const fileId = step.fileId ?? step.handed?.fileId ?? null;
      const outputKey = fileId ? `${kind === "file" ? "word" : "file"}:${fileId}` : null;
      const persisted = outputKey ? outputByTarget.get(outputKey) : undefined;
      if (fileId) seenFileIds.add(fileId);
      liveFileSteps.push({
        step,
        outputId: persisted?.output.id ?? outputKey,
        version: persisted?.version.version ?? step.fileVersion ?? step.handed?.version ?? null,
      });
    }
    const persistedFiles: PersistedFileCardModel[] = [];
    for (const { output, version } of turnOutputs) {
      if ((output.kind !== "word" && output.kind !== "file") || !version.file) continue;
      if (seenFileIds.has(version.file.fileId)) continue;
      seenFileIds.add(version.file.fileId);
      persistedFiles.push({ output, version });
    }

    const totalCount =
      shownNoteCards.length + canvasCards.length + liveFileSteps.length + persistedFiles.length;

    return {
      noteCards: shownNoteCards,
      canvasCards,
      liveFileSteps,
      persistedFiles,
      totalCount,
    };
  }, [aiOutputs, minds, canvases, finished, madeSteps, turn, changedInTurn]);
}

export function TurnArtifactCards({
  noteCards,
  canvasCards,
  liveFileSteps,
  persistedFiles,
  inPanel,
}: {
  noteCards: readonly NoteCardModel[];
  canvasCards: readonly CanvasCardModel[];
  liveFileSteps: readonly {
    step: Extract<NoteStep, { kind: "call" }>;
    outputId: string | null;
    version: number | null;
  }[];
  persistedFiles: readonly PersistedFileCardModel[];
  inPanel: boolean;
}) {
  const t = useT();

  if (
    noteCards.length === 0 &&
    canvasCards.length === 0 &&
    liveFileSteps.length === 0 &&
    persistedFiles.length === 0
  ) {
    return null;
  }

  return (
    <div className="note-column-made">
      {noteCards.map((card, index) => {
        const title = card.title || t("mind.untitled");
        const baseWhat =
          card.waitingCount > 0
            ? t(
                card.waitingCount === 1
                  ? "noteColumn.made.waiting.one"
                  : "noteColumn.made.waiting.other",
                { count: card.waitingCount },
              )
            : card.created
              ? t("noteColumn.made.note")
              : card.changedCount > 0
                ? t(
                    card.changedCount === 1 ? "noteColumn.changed.one" : "noteColumn.changed.other",
                    {
                      count: card.changedCount,
                    },
                  )
                : t("noteColumn.made.note");
        const subtitle =
          card.version !== null && card.version > 1
            ? t("noteColumn.made.version", { what: baseWhat, version: card.version })
            : baseWhat;
        const disabled = card.deleted || card.mindId === "";
        const previewId = card.outputId;
        return (
          <ArtifactReplyCard
            key={card.mindId ? `note:${card.mindId}` : `note:${index}`}
            testId="note-column-made"
            kind="note"
            title={title}
            subtitle={subtitle}
            outputId={previewId}
            version={card.version}
            disabled={disabled}
            extraData={{ "data-mind-id": card.mindId || undefined }}
            onPreview={
              !disabled && previewId
                ? () =>
                    useAiOutputsStore.getState().openConversationPreview(previewId, card.version)
                : undefined
            }
            actions={
              !disabled ? (
                <button
                  type="button"
                  data-testid="note-column-made-open"
                  onClick={() => {
                    useAiOutputsStore.getState().closeConversationPreview();
                    if (inPanel) setColumnOpen(false);
                    const remembered =
                      card.turnId !== ""
                        ? (useNamedChanges.getState().firstBlockByTurn[card.turnId] ?? null)
                        : null;
                    showNoteChange(card.mindId, {
                      requests: card.requests,
                      blockId: remembered ?? card.firstBlockId,
                      preferWaiting: card.waitingCount > 0,
                    });
                  }}
                  className="note-column-made-open"
                >
                  {t("noteColumn.made.open")}
                </button>
              ) : null
            }
          />
        );
      })}

      {canvasCards.map((card) => {
        const title = card.title || t("canvas.untitled");
        const baseWhat = t("noteColumn.made.canvas");
        const subtitle =
          card.version > 1
            ? t("noteColumn.made.version", { what: baseWhat, version: card.version })
            : baseWhat;
        return (
          <ArtifactReplyCard
            key={`canvas:${card.canvasId}`}
            testId="note-column-made"
            kind="canvas"
            title={title}
            subtitle={subtitle}
            outputId={card.outputId}
            version={card.version}
            disabled={card.deleted}
            extraData={{ "data-canvas-id": card.canvasId }}
            onPreview={
              !card.deleted
                ? () =>
                    useAiOutputsStore
                      .getState()
                      .openConversationPreview(card.outputId, card.version)
                : undefined
            }
            actions={
              !card.deleted ? (
                <button
                  type="button"
                  data-testid="note-column-made-open"
                  onClick={() => {
                    useAiOutputsStore.getState().closeConversationPreview();
                    if (inPanel) setColumnOpen(false);
                    void useAppStore
                      .getState()
                      .changeLayout({
                        type: "open",
                        item: { kind: "canvas", canvasId: card.canvasId },
                        where: { in: "place" },
                      })
                      .catch(useAppStore.getState().reportError);
                  }}
                  className="note-column-made-open"
                >
                  {t("noteColumn.made.open")}
                </button>
              ) : null
            }
          />
        );
      })}

      {liveFileSteps.map(({ step, outputId, version }, index) => {
        const kind = madeKind(step);
        if (kind === "file" && step.file) {
          return (
            <SavedFileCard
              key={outputId ?? `file-${index}`}
              file={step.file}
              handed={step.handed}
              outputId={outputId}
              version={version}
              inPanel={inPanel}
            />
          );
        }
        if (kind === "handed" && step.handed) {
          return (
            <SavedFileCard
              key={outputId ?? `handed-${index}`}
              handed={step.handed}
              outputId={outputId}
              version={version}
              inPanel={inPanel}
            />
          );
        }
        return null;
      })}

      {persistedFiles.map(({ output, version }) => (
        <SavedFileCard
          key={output.id}
          persisted={{ output, version }}
          outputId={output.id}
          version={version.version}
          inPanel={inPanel}
        />
      ))}
    </div>
  );
}
