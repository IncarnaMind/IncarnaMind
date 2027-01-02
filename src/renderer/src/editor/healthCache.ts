import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type * as Y from "yjs";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  type CitationAttributes,
  type Document,
  type KeptCitationText,
} from "../../../core/api";
import { analysisCaptionTitle } from "../../../shared/analysisCaption";
import { liveVersions, tableShownIn } from "../../../shared/analysisTables";
import { appRecordLinesOf } from "../../../shared/appRecordLines";
import { citationState } from "../../../shared/citations";
import { emptyHealth } from "../../../shared/emptyHealth";
import { keptBinding } from "../../../shared/figureRuns";
import { useAppStore } from "../store";
import { useKeptInsideOf } from "../turnWall";
import { appliedLineKey } from "./appliedEditLine";
import { goneCitationPositions, onCitationLooksChange } from "./citationLooks";
import { keptSpans, type ShownClaim, shownClaims } from "./claimChecks";
import { type NoteHealth as Health, noteHealth } from "./healthCounts";
import { countedLinesOf } from "./healthInput";
import { shouldCountHealthNow } from "./noteHealthTiming";
import { setLooks } from "./noteLooks";
import { opinionSentenceRanges } from "./opinionLocations";
import { COUNT_IDLE_MS } from "./WordCount";

const NO_HEALTH: Health = emptyHealth();

/** The Mind's health as drawn, and whether it is counted from the Mind as it is now. */
export interface CountedHealth {
  health: Health;
  /** False while a change waits for its count, so what the card shows of it is still to land. */
  counted(): boolean;
}

interface HealthCacheInputs {
  documents: readonly Document[] | null;
  kept: readonly KeptCitationText[];
  skipped: ReadonlySet<string>;
  unexamined: ReadonlySet<string>;
  unchecked: ReadonlySet<string>;
  uncheckedBlocks: ReadonlySet<string>;
  appRecordLines: ReadonlySet<string>;
  keptInside: (documentId: string) => string | null;
}

type KeptSpans = ReturnType<typeof keptSpans>;

interface HealthCacheKey extends HealthCacheInputs {
  docNode: Editor["state"]["doc"];
  claims: readonly ShownClaim[];
  keptSpans: KeptSpans;
}

const entries = new WeakMap<Editor, { key: HealthCacheKey; health: Health }>();
const watched = new WeakSet<Editor>();

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

function sameKey(a: HealthCacheKey, b: HealthCacheKey): boolean {
  return (
    a.docNode === b.docNode &&
    a.claims === b.claims &&
    a.keptSpans === b.keptSpans &&
    a.documents === b.documents &&
    a.kept === b.kept &&
    a.keptInside === b.keptInside &&
    sameSet(a.skipped, b.skipped) &&
    sameSet(a.unexamined, b.unexamined) &&
    sameSet(a.unchecked, b.unchecked) &&
    sameSet(a.uncheckedBlocks, b.uncheckedBlocks) &&
    sameSet(a.appRecordLines, b.appRecordLines)
  );
}

function keyOf(
  editor: Editor,
  claims: readonly ShownClaim[],
  spans: KeptSpans,
  inputs: HealthCacheInputs,
): HealthCacheKey {
  return { ...inputs, docNode: editor.state.doc, claims, keptSpans: spans };
}

function cachedHealthOf(editor: Editor, key: HealthCacheKey): Health | null {
  const entry = entries.get(editor);
  return entry && sameKey(entry.key, key) ? entry.health : null;
}

function rememberHealth(editor: Editor, doc: Y.Doc, key: HealthCacheKey, health: Health): void {
  entries.set(editor, { key, health });
  if (watched.has(editor)) return;
  watched.add(editor);
  const clear = () => entries.delete(editor);
  doc.on("afterTransaction", clear);
  editor.on("destroy", () => {
    doc.off("afterTransaction", clear);
    entries.delete(editor);
  });
}

/**
 * The Mind's health, worked out a moment after it last changed, as the word count is, and at once
 * when a check starts or ends (`running`): the badge says what the run ended with, not what it
 * began with (#3487). Cached per kept editor while its inputs are unchanged (#3188).
 */
export function useHealth(
  editor: Editor,
  skipped: ReadonlySet<string>,
  unexamined: ReadonlySet<string>,
  unchecked: ReadonlySet<string>,
  uncheckedBlocks: ReadonlySet<string>,
  doc: Y.Doc,
  running: boolean,
): CountedHealth {
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const kept = useAppStore((state) => state.keptCitationTexts);
  const keptInside = useKeptInsideOf();
  const [drawn, setDrawn] = useState(() => {
    if (editor.isDestroyed) return { health: NO_HEALTH, through: 0 };
    const hit = cachedHealthOf(
      editor,
      keyOf(editor, shownClaims(editor.state), keptSpans(editor.state), {
        documents,
        kept,
        skipped,
        unexamined,
        unchecked,
        uncheckedBlocks,
        appRecordLines: appRecordLinesOf(doc),
        keptInside,
      }),
    );
    return { health: hit ?? NO_HEALTH, through: 0 };
  });
  const seen = useRef(0);
  const drawnThrough = useRef(0);
  useLayoutEffect(() => {
    drawnThrough.current = drawn.through;
  }, [drawn]);
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const inputs = {
      documents,
      kept,
      skipped,
      unexamined,
      unchecked,
      uncheckedBlocks,
      keptInside,
    };
    const count = () => {
      timer = undefined;
      if (editor.isDestroyed) return;
      const appRecordLines = appRecordLinesOf(doc);
      const claims = shownClaims(editor.state);
      const spans = keptSpans(editor.state);
      const goneCitations = goneCitationPositions(editor.view);
      const health = noteHealth(editor.state.doc, {
        captionTitle: (attrs) => analysisCaptionTitle(doc, attrs),
        claims,
        citationCheck: (attributes: CitationAttributes, pos?: number) =>
          pos !== undefined && goneCitations.has(pos)
            ? "not-found"
            : citationState(attributes, documents, kept).check,
        skipped,
        unexamined,
        unchecked,
        uncheckedBlocks,
        appRecordLines,
        omitted: opinionSentenceRanges(editor.state.doc, doc),
        kept: spans,
        tableShown: (table) =>
          tableShownIn(doc, table.toJSON(), "en", liveVersions(documents), keptInside),
        tableKept: (table) => keptBinding(doc, table.attrs[ANALYSIS_TABLE_ATTRIBUTE]) !== null,
        ...countedLinesOf(doc),
      });
      if (goneCitations.size === 0) {
        rememberHealth(
          editor,
          doc,
          keyOf(editor, claims, spans, { ...inputs, appRecordLines }),
          health,
        );
      }
      setDrawn({ through: seen.current, health });
      setLooks(editor, {
        places: health.lookClaims,
        doc: editor.state.doc,
        recount: countNow,
      });
    };
    const countNow = () => {
      seen.current += 1;
      clearTimeout(timer);
      count();
    };
    let lastClaims = shownClaims(editor.state);
    let lastKept = keptSpans(editor.state);
    let lastRemoteCountAt = 0;
    const later = () => {
      seen.current += 1;
      clearTimeout(timer);
      timer = setTimeout(count, COUNT_IDLE_MS);
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      const nextClaims = shownClaims(editor.state);
      const nextKept = keptSpans(editor.state);
      const changed = transaction.docChanged || nextClaims !== lastClaims || nextKept !== lastKept;
      lastClaims = nextClaims;
      lastKept = nextKept;
      if (shouldCountHealthNow(transaction, { running, changed })) {
        const isStreamingRemote =
          transaction.getMeta(appliedLineKey) === undefined &&
          Boolean(transaction.getMeta(ySyncPluginKey));
        const now = Date.now();
        if (isStreamingRemote && now - lastRemoteCountAt < COUNT_IDLE_MS) {
          later();
        } else {
          if (isStreamingRemote) lastRemoteCountAt = now;
          countNow();
        }
      } else if (changed) {
        later();
      }
    };
    const onAfterTransaction = (tr: Y.Transaction) => {
      if (tr.origin === ySyncPluginKey) return;
      later();
    };
    const cached = editor.isDestroyed
      ? null
      : cachedHealthOf(
          editor,
          keyOf(editor, lastClaims, lastKept, { ...inputs, appRecordLines: appRecordLinesOf(doc) }),
        );
    if (cached) {
      setLooks(editor, {
        places: cached.lookClaims,
        doc: editor.state.doc,
        recount: countNow,
      });
      setDrawn((prev) =>
        prev.health === cached && prev.through === seen.current
          ? prev
          : { through: seen.current, health: cached },
      );
    } else count();
    editor.on("transaction", onTransaction);
    doc.on("afterTransaction", onAfterTransaction);
    const stopLooks = onCitationLooksChange(editor.view, () => {
      entries.delete(editor);
      later();
    });
    return () => {
      clearTimeout(timer);
      editor.off("transaction", onTransaction);
      doc.off("afterTransaction", onAfterTransaction);
      stopLooks();
    };
  }, [
    editor,
    doc,
    documents,
    kept,
    skipped,
    unexamined,
    unchecked,
    uncheckedBlocks,
    keptInside,
    running,
  ]);
  const counted = useCallback(() => drawnThrough.current === seen.current, []);
  return { health: drawn.health, counted };
}
