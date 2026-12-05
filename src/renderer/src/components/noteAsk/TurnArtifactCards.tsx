import { useMemo } from "react";
import type {
  AiOutput,
  AiOutputVersion,
  NoteStep,
  NoteTurn,
  NoteTurnChange,
} from "../../../../core/api";
import { mindName } from "../../../../shared/naming";
import { outputsForTurn, useAiOutputsStore } from "../../aiOutputsStore";
import { useCanvases } from "../../canvases";
import { useT } from "../../i18n";
import { showNoteChange, useWaitingChanges } from "../../mindChanges";
import { turnBlocksKey, useNamedChanges } from "../../namedChanges";
import { type NoteTrail, setColumnOpen } from "../../ownAiInNote";
import { useAppStore } from "../../store";
import { ArtifactReplyCard } from "./ArtifactReplyCard";
import { madeKind } from "./madeSteps";
import { SavedFileCard } from "./SavedFileCard";

type Translate = ReturnType<typeof useT>;

const EMPTY_BLOCK_IDS: readonly string[] = [];

interface NoteCardEntry {
  card: NoteTurnChange;
  outputId: string | null;
  version: number | null;
  outputDeleted: boolean;
  canPreview: boolean;
}

interface CanvasCardModel {
  canvasId: string;
  title: string;
  deleted: boolean;
  outputId: string;
  version: number;
  canPreview: boolean;
}

interface PersistedFileCardModel {
  output: AiOutput;
  version: AiOutputVersion;
}

const cardChangedNote = (card: NoteTurnChange): boolean =>
  Boolean(card.created) ||
  card.changed > 0 ||
  card.added > 0 ||
  card.removed > 0 ||
  card.tablesAdded > 0 ||
  card.tablesRemoved > 0 ||
  card.waiting > 0;

/** One line on a Note card saying what happened, or null when a waiting-only proposal has settled. */
function changedNoteLabel(t: Translate, card: NoteTurnChange, liveWaiting: number): string | null {
  if (liveWaiting > 0) {
    return t(liveWaiting === 1 ? "noteColumn.made.waiting.one" : "noteColumn.made.waiting.other", {
      count: liveWaiting,
    });
  }
  if (card.created) return t("noteColumn.made.note");
  const paragraphs = card.changed + card.added;
  const tables = card.tablesAdded + card.tablesRemoved;
  const removedOnly =
    (card.removed > 0 || card.tablesRemoved > 0) &&
    card.added === 0 &&
    card.tablesAdded === 0 &&
    card.removed === card.changed;
  if (removedOnly) {
    const pText =
      card.removed > 0
        ? card.removed === 1
          ? t("mindChanges.count.paragraphs.one")
          : t("mindChanges.count.paragraphs", { count: card.removed })
        : null;
    const tText =
      card.tablesRemoved > 0
        ? card.tablesRemoved === 1
          ? t("edit.count.tables.one")
          : t("edit.count.tables", { count: card.tablesRemoved })
        : null;
    const changes =
      pText && tText
        ? t("edit.changes", { paragraphs: pText, tables: tText })
        : (pText ?? tText ?? "");
    return t("noteColumn.removed", { changes });
  }
  if (tables > 0) {
    if (card.tablesRemoved > 0) {
      const tText =
        tables === 1 ? t("edit.count.tables.one") : t("edit.count.tables", { count: tables });
      if (paragraphs === 0) return t("edit.applied.changes", { changes: tText });
      const pText =
        paragraphs === 1
          ? t("mindChanges.count.paragraphs.one")
          : t("mindChanges.count.paragraphs", { count: paragraphs });
      return t("edit.applied.changes", {
        changes: t("edit.changes", { paragraphs: pText, tables: tText }),
      });
    }
    const tText =
      tables === 1
        ? t("mindChanges.count.tables.one")
        : t("mindChanges.count.tables", { count: tables });
    if (paragraphs === 0) return t("edit.tables", { tables: tText });
    const pText =
      paragraphs === 1
        ? t("mindChanges.count.paragraphs.one")
        : t("mindChanges.count.paragraphs", { count: paragraphs });
    if (card.filled && card.changed === 0) {
      return t("edit.wrote.tables", { paragraphs: pText, tables: tText });
    }
    return t("edit.applied.tables", { paragraphs: pText, tables: tText });
  }
  if (paragraphs > 0) {
    if (card.filled && card.changed === 0) {
      return paragraphs === 1 ? t("edit.wrote.one") : t("edit.wrote", { count: paragraphs });
    }
    return t(paragraphs === 1 ? "noteColumn.changed.one" : "noteColumn.changed.other", {
      count: paragraphs,
    });
  }
  return null;
}

/**
 * Computes all deduplicated artifact cards (Notes, Canvases, Word files, handed files) for a
 * conversation turn, combining `#4084`'s persisted `noteChanges`, live `made` steps, and
 * `aiOutputs` versions so every thing renders through `ArtifactReplyCard`.
 */
export function useTurnArtifactCards({
  turn,
  trail,
  state,
  madeSteps,
  changedInTurn,
}: {
  turn: NoteTurn;
  trail?: NoteTrail;
  state: string;
  madeSteps: readonly NoteStep[];
  changedInTurn: number;
}) {
  const t = useT();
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

    // 1. Notes (one card per mindId): `#4084`'s NoteTurnChange data enriched with aiOutputs version.
    const liveTurnMind = minds.find((each) => each.id === turn.mindId);
    const turnNoteTitle =
      (liveTurnMind && mindName(liveTurnMind)) || turn.mindTitle || t("mind.untitled");
    const allNoteCards: NoteTurnChange[] = [
      ...(trail?.noteChanges && trail.noteChanges.length > 0
        ? trail.noteChanges
        : (turn.noteChanges ?? [])),
    ];
    const seenNoteKeys = new Set(
      allNoteCards.map((each) => (each.mindId ? `id:${each.mindId}` : `title:${each.title}`)),
    );
    if (
      finished &&
      allNoteCards.length === 0 &&
      trail?.noteChanges === undefined &&
      changedInTurn > 0 &&
      turn.mindId !== ""
    ) {
      seenNoteKeys.add(`id:${turn.mindId}`);
      allNoteCards.push({
        mindId: turn.mindId,
        title: turnNoteTitle,
        changed: changedInTurn,
        added: 0,
        removed: 0,
        tablesAdded: 0,
        tablesRemoved: 0,
        waiting: 0,
        requests: [],
        blockIds: [],
      });
    }
    for (const step of madeSteps) {
      if (step.kind !== "call") continue;
      const kind = madeKind(step);
      if (kind !== "note" && kind !== "changed") continue;
      const stepMindId =
        step.mindId ??
        minds.find((each) => kind === "note" && each.title === step.summary)?.id ??
        "";
      const key = stepMindId ? `id:${stepMindId}` : `title:${step.summary}`;
      if (seenNoteKeys.has(key)) continue;
      seenNoteKeys.add(key);
      allNoteCards.push({
        mindId: stepMindId,
        title: step.summary,
        ...(kind === "note" && { created: true as const }),
        changed: 0,
        added: 0,
        removed: 0,
        tablesAdded: 0,
        tablesRemoved: 0,
        waiting: step.waiting ?? 0,
        requests: step.requests ?? [],
        blockIds: step.blockIds ?? [],
      });
    }
    for (const { output, version } of turnOutputs) {
      if (output.kind !== "note" || !version.note) continue;
      const mindId = version.note.mindId;
      const key = `id:${mindId}`;
      if (seenNoteKeys.has(key)) continue;
      seenNoteKeys.add(key);
      allNoteCards.push({
        mindId,
        title: version.name || output.name,
        ...(version.note.created && { created: true as const }),
        changed: version.note.changedCount,
        added: 0,
        removed: 0,
        tablesAdded: 0,
        tablesRemoved: 0,
        waiting: version.note.waitingCount,
        requests: [...version.note.requests],
        blockIds: version.note.firstBlockId ? [version.note.firstBlockId] : [],
      });
    }

    const outputById = new Map<string, AiOutput>();
    for (const item of aiOutputs) outputById.set(item.id, item);

    const shownNoteCards: NoteCardEntry[] = (
      finished ? allNoteCards : allNoteCards.filter((each) => each.mindId !== turn.mindId)
    ).map((card) => {
      const targetId = card.mindId ? `note:${card.mindId}` : null;
      const persisted = targetId ? outputByTarget.get(targetId) : undefined;
      return {
        card,
        outputId: persisted?.output.id ?? null,
        version: persisted?.version.version ?? null,
        outputDeleted: Boolean(persisted?.output.deleted),
        canPreview: Boolean(persisted),
      };
    });

    // 2. Canvases (one card per canvasId).
    const canvasCards: CanvasCardModel[] = [];
    const seenCanvases = new Set<string>();
    for (const step of madeSteps) {
      if (step.kind !== "call" || madeKind(step) !== "canvas" || !step.canvasId) continue;
      if (seenCanvases.has(step.canvasId)) continue;
      seenCanvases.add(step.canvasId);
      const live = canvases.find((each) => each.id === step.canvasId);
      const persisted = outputByTarget.get(`canvas:${step.canvasId}`);
      const indexed = persisted?.output ?? outputById.get(`canvas:${step.canvasId}`);
      const versionNumber = persisted?.version.version ?? step.canvasVersion ?? 1;
      canvasCards.push({
        canvasId: step.canvasId,
        title: live?.title || persisted?.version.name || step.summary,
        deleted: canvases.length > 0 && !live,
        outputId: `canvas:${step.canvasId}`,
        version: versionNumber,
        canPreview: Boolean(indexed),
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
        canPreview: true,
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

    const hasSubstantiveArtifact =
      shownNoteCards.some(({ card }) => cardChangedNote(card)) ||
      canvasCards.length > 0 ||
      liveFileSteps.length > 0 ||
      persistedFiles.length > 0;

    return {
      noteCards: shownNoteCards,
      canvasCards,
      liveFileSteps,
      persistedFiles,
      hasSubstantiveArtifact,
    };
  }, [aiOutputs, minds, canvases, finished, madeSteps, turn, trail?.noteChanges, changedInTurn, t]);
}

function TurnNoteCard({
  turnId,
  turnMindId,
  turnMindDeleted,
  activeMindId,
  entry,
  pendingRequests,
  frontHasDoc,
  acceptedByRequest,
  inPanel,
}: {
  turnId: string;
  turnMindId: string;
  turnMindDeleted: boolean;
  activeMindId: string;
  entry: NoteCardEntry;
  pendingRequests: readonly string[];
  frontHasDoc: boolean;
  acceptedByRequest: ReadonlyMap<string, number>;
  inPanel: boolean;
}) {
  const t = useT();
  const minds = useAppStore((state) => state.minds);
  const { card, outputId, version, outputDeleted } = entry;
  const mindId = card.mindId || undefined;
  const live = mindId ? minds.find((each) => each.id === mindId) : undefined;
  const deleted = Boolean(
    mindId &&
      !live &&
      (outputDeleted || (mindId === turnMindId && turnMindDeleted) || minds.length > 0),
  );
  const title = (live && mindName(live)) || card.title || t("mind.untitled");
  const isFront = Boolean(mindId && mindId === activeMindId);
  const baseChanged = Math.max(0, card.changed - (card.accepted ?? 0));
  const hasBaseLanded =
    baseChanged > 0 ||
    card.added > 0 ||
    card.removed > 0 ||
    card.tablesAdded > 0 ||
    card.tablesRemoved > 0;
  const waitingReqs = card.waitingRequests ?? (hasBaseLanded ? EMPTY_BLOCK_IDS : card.requests);
  const watchRequests = waitingReqs.length > 0 ? waitingReqs : card.requests;
  const watchOther =
    !deleted && !isFront && Boolean(mindId) && (card.waiting > 0 || waitingReqs.length > 0);
  const watchRows = useMemo(
    () => (watchOther && mindId ? [{ mindId, requests: watchRequests }] : []),
    [watchOther, mindId, watchRequests],
  );
  const otherWaiting = useWaitingChanges(watchRows)[0];
  const liveWaiting = deleted
    ? 0
    : card.requests.length === 0
      ? card.waiting
      : isFront
        ? pendingRequests.filter((request) => card.requests.includes(request)).length
        : watchOther
          ? otherWaiting?.count === "gone"
            ? 0
            : typeof otherWaiting?.count === "number"
              ? otherWaiting.count
              : card.waiting
          : 0;
  const liveAccepted = deleted
    ? (card.accepted ?? 0)
    : isFront
      ? frontHasDoc
        ? waitingReqs.reduce((sum, req) => sum + (acceptedByRequest.get(req) ?? 0), 0)
        : (card.accepted ?? 0)
      : watchOther && typeof otherWaiting?.count === "number"
        ? otherWaiting.accepted
        : (card.accepted ?? 0);
  const remembered = useNamedChanges((state) =>
    mindId
      ? (state.blocksByTurn[turnBlocksKey(turnId, mindId)] ?? EMPTY_BLOCK_IDS)
      : EMPTY_BLOCK_IDS,
  );
  const blockIds = useMemo(
    () => [...new Set([...remembered, ...card.blockIds])],
    [remembered, card.blockIds],
  );
  const effectiveCard =
    liveAccepted !== (card.accepted ?? 0)
      ? { ...card, changed: baseChanged + liveAccepted, accepted: liveAccepted }
      : card;
  const what = changedNoteLabel(t, effectiveCard, liveWaiting);
  const subtitle =
    what !== null && version !== null && version > 1
      ? t("noteColumn.made.version", { what, version })
      : what;
  const disabled = deleted || !mindId;

  return (
    <ArtifactReplyCard
      testId="note-column-made"
      kind="note"
      title={title}
      subtitle={subtitle}
      outputId={outputId}
      version={version}
      disabled={disabled}
      extraData={{ "data-mind-id": mindId }}
      onPreview={
        !disabled && entry.canPreview && outputId
          ? () => useAiOutputsStore.getState().openConversationPreview(outputId, version)
          : undefined
      }
      actions={
        !disabled && mindId ? (
          <button
            type="button"
            data-testid="note-column-made-open"
            onClick={() => {
              useAiOutputsStore.getState().closeConversationPreview();
              if (inPanel) setColumnOpen(false);
              showNoteChange(mindId, { requests: card.requests, blockIds, defer: inPanel });
            }}
            className="note-column-made-open"
          >
            {t("noteColumn.made.open")}
          </button>
        ) : null
      }
    />
  );
}

export function TurnArtifactCards({
  turnId,
  turnMindId,
  turnMindDeleted,
  activeMindId,
  pendingRequests,
  frontHasDoc,
  acceptedByRequest,
  noteCards,
  canvasCards,
  liveFileSteps,
  persistedFiles,
  inPanel,
}: {
  turnId: string;
  turnMindId: string;
  turnMindDeleted: boolean;
  activeMindId: string;
  pendingRequests: readonly string[];
  frontHasDoc: boolean;
  acceptedByRequest: ReadonlyMap<string, number>;
  noteCards: readonly NoteCardEntry[];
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
      {noteCards.map((entry, index) => (
        <TurnNoteCard
          key={entry.card.mindId ? `note:${entry.card.mindId}` : `note:${index}`}
          turnId={turnId}
          turnMindId={turnMindId}
          turnMindDeleted={turnMindDeleted}
          activeMindId={activeMindId}
          entry={entry}
          pendingRequests={pendingRequests}
          frontHasDoc={frontHasDoc}
          acceptedByRequest={acceptedByRequest}
          inPanel={inPanel}
        />
      ))}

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
              !card.deleted && card.canPreview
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
