import { EditorContent, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import { memo, useContext, useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import type { NoteCitation } from "../../../../core/api";
import type { NoteFooting } from "../../../../shared/claimChecks";
import { createIncrementalReplyParser } from "../../../../shared/incrementalReplyBlocks";
import { versionsNow } from "../../../../shared/readAlike";
import { CitationView } from "../../editor/CitationView";
import { ClaimMark } from "../../editor/ClaimCheckCard";
import { checklistLabel } from "../../editor/checklistLabel";
import { CitationGlue, withCitationGlue } from "../../editor/citationGlue";
import { CitationNumbers } from "../../editor/citationNumbers";
import {
  ClaimChecks,
  everyResultShown,
  markOf,
  markShown,
  type ShownClaim,
  setClaimContext,
  setClaimEveryResult,
  setClaimInline,
  setClaimRooms,
  shownClaims,
} from "../../editor/claimChecks";
import { CopyCitations } from "../../editor/copyCitations";
import { useFastEditorUnmount } from "../../editor/fastEditorUnmount";
import { endOfSentence, INLINE_GAP } from "../../editor/MarginChecks";
import { MARK_HEIGHT } from "../../editor/marginMarks";
import { InReplyContext, MindIdContext, ReplyCitationOpensContext } from "../../editor/mindContext";
import { noteExtensions } from "../../editor/noteSchema";
import { useEveryCheckResult } from "../../editor/useEveryCheckResult";
import { itemKey } from "../../itemCheck";
import { showCitedInTranscript } from "../../meetingSheet";
import { parseReplyContent } from "../../replyDoc";
import { useAppStore } from "../../store";
import { useKeptInsideOf } from "../../turnWall";
import { blocksToProseMirrorDoc, patchReplyDoc } from "./patchReplyDoc";
import { StaticReply } from "./StaticReply";
import { ConversationReplyContext } from "./useMountedTurns";

const NO_CITATIONS: readonly NoteCitation[] = [];

/** A Citation redraws when it changes, and when its number does, as in a Note. */
const citationView = ReactNodeViewRenderer(CitationView, {
  as: "span",
  update: ({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) => {
    if (newNode.type !== oldNode.type) return false;
    if (newNode !== oldNode || oldDecorations !== newDecorations) updateProps();
    return true;
  },
});

const initialDocOf = (
  text: string,
  citations: readonly NoteCitation[],
  checkDoc: Uint8Array | null,
  streaming: boolean,
  parser: ReturnType<typeof createIncrementalReplyParser>,
) => ({
  type: "doc",
  content: withCitationGlue(
    checkDoc && checkDoc.byteLength > 0
      ? parseReplyContent(text, citations, checkDoc, { streaming }).blocks
      : parser.update(text, citations, streaming),
  ),
});

const NO_FOOTING: NoteFooting = new Map();

const PROPS = {
  attributes: {
    "data-testid": "note-ask-reply",
    role: "presentation",
    class: "mind-editor assistant-answer-text note-ask-reply-text",
  },
};

interface InlineMark {
  key: string;
  claim: ShownClaim;
  shown: boolean;
  top: number;
  left: number;
}

const sameMarks = (a: readonly InlineMark[], b: readonly InlineMark[]) =>
  a.length === b.length &&
  a.every(
    (each, index) =>
      each.key === b[index]?.key &&
      each.shown === b[index]?.shown &&
      each.top === b[index]?.top &&
      each.left === b[index]?.left &&
      each.claim === b[index]?.claim,
  );

const checkDocKey = (checkDoc: Uint8Array | null | undefined): string => {
  if (!checkDoc) return "";
  let hash = 0x811c9dc5;
  for (const byte of checkDoc) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return `${checkDoc.byteLength}:${hash >>> 0}`;
};

interface ReplyProps {
  text: string;
  citations?: readonly NoteCitation[];
  mindId?: string;
  turnId?: string;
  checkDoc?: Uint8Array | null;
  streaming?: boolean;
  versions?: ReadonlyMap<string, string> | null;
  deferred?: boolean;
  onPromote?: () => void;
}

/**
 * A reply of the User's own AI as it wrote it, drawn by a Note's own schema, read only: its
 * paragraphs, lists and bold, and once checked, the Note's own inline ClaimMarks and
 * ClaimCheckCards (#3677, #3765, #3889, #4392).
 */
export function Reply(props: ReplyProps) {
  const { text, turnId, checkDoc = null, streaming = false, deferred = false, onPromote } = props;
  const replyCtx = useContext(ConversationReplyContext);
  const isDeferred =
    deferred || (turnId !== undefined && replyCtx?.deferredIds.has(turnId) === true);
  if (isDeferred && !streaming && (!checkDoc || checkDoc.byteLength === 0)) {
    const handlePromote =
      onPromote ?? (turnId && replyCtx ? () => replyCtx.promote(turnId) : undefined);
    return (
      <StaticReply
        text={text}
        turnId={turnId}
        onPromote={handlePromote}
        observeTurn={replyCtx?.observeTurn}
      />
    );
  }
  const versions = props.versions !== undefined ? props.versions : replyCtx?.versions;
  return (
    <RichReply
      text={props.text}
      citations={props.citations}
      mindId={props.mindId}
      turnId={props.turnId}
      checkDoc={props.checkDoc}
      streaming={props.streaming}
      versions={versions}
    />
  );
}

const RichReply = memo(function RichReply({
  text,
  citations = NO_CITATIONS,
  mindId,
  turnId,
  checkDoc = null,
  streaming = false,
  versions: sharedVersions,
}: Omit<ReplyProps, "deferred" | "onPromote">) {
  const parserRef = useRef<ReturnType<typeof createIncrementalReplyParser> | null>(null);
  if (parserRef.current === null) parserRef.current = createIncrementalReplyParser();
  const initialDocRef = useRef<ReturnType<typeof initialDocOf> | null>(null);
  if (initialDocRef.current === null) {
    initialDocRef.current = initialDocOf(text, citations, checkDoc, streaming, parserRef.current);
  }
  const appliedRef = useRef<{
    text: string;
    citations: readonly NoteCitation[];
    checkKey: string;
    streaming: boolean;
  }>({
    text,
    citations,
    checkKey: checkDocKey(checkDoc),
    streaming,
  });
  const pendingRef = useRef<{
    text: string;
    citations: readonly NoteCitation[];
    checkDoc: Uint8Array | null;
    checkKey: string;
    streaming: boolean;
  } | null>(null);
  const frameIdRef = useRef(0);
  const effectiveSharedVersions = sharedVersions;
  const documents = useAppStore((state) =>
    effectiveSharedVersions !== undefined
      ? null
      : state.status.kind === "ready"
        ? state.documents
        : null,
  );
  const folderId = useAppStore((state) =>
    mindId ? (state.minds.find((each) => each.id === mindId)?.folderId ?? null) : null,
  );
  const keptInside = useKeptInsideOf();
  const everyResult = useEveryCheckResult(itemKey({ kind: "reply", turnId: turnId ?? "" }));
  const frameRef = useRef<HTMLDivElement>(null);
  const [marks, setMarks] = useState<InlineMark[]>([]);

  const replyYDoc = useMemo(() => {
    if (!checkDoc || checkDoc.byteLength === 0) return null;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, checkDoc);
    return doc;
  }, [checkDoc]);

  useEffect(() => () => replyYDoc?.destroy(), [replyYDoc]);

  const editor = useEditor(
    {
      editable: false,
      enableCoreExtensions: { clipboardTextSerializer: false },
      shouldRerenderOnTransaction: false,
      content: initialDocRef.current,
      editorProps: PROPS,
      extensions: [
        ...noteExtensions({ citationView, checklistLabel, uniqueIds: false }),
        CitationGlue,
        CitationNumbers,
        ClaimChecks,
        CopyCitations,
      ],
    },
    [],
  );
  useFastEditorUnmount(editor);

  // Coalesce streaming updates to at most one incremental ProseMirror patch per animation frame
  // (leading-edge immediate, trailing-edge on rAF), and flush immediately when the reply lands.
  useEffect(() => {
    if (editor.isDestroyed) return;
    const nextCheckKey = checkDocKey(checkDoc);
    const apply = (next: {
      text: string;
      citations: readonly NoteCitation[];
      checkDoc: Uint8Array | null;
      checkKey: string;
      streaming: boolean;
    }) => {
      if (editor.isDestroyed) return;
      const last = appliedRef.current;
      if (
        last.text === next.text &&
        last.citations === next.citations &&
        last.checkKey === next.checkKey &&
        last.streaming === next.streaming
      ) {
        return;
      }
      appliedRef.current = {
        text: next.text,
        citations: next.citations,
        checkKey: next.checkKey,
        streaming: next.streaming,
      };
      const blocks =
        next.checkDoc && next.checkDoc.byteLength > 0
          ? parseReplyContent(next.text, next.citations, next.checkDoc, {
              streaming: next.streaming,
            }).blocks
          : (parserRef.current?.update(next.text, next.citations, next.streaming) ?? []);
      const nextDoc = blocksToProseMirrorDoc(blocks, editor.schema);
      patchReplyDoc(editor, nextDoc, { noClaims: next.checkKey === "" });
    };

    const next = { text, citations, checkDoc, checkKey: nextCheckKey, streaming };
    if (!streaming || nextCheckKey !== "") {
      if (frameIdRef.current !== 0) {
        cancelAnimationFrame(frameIdRef.current);
        frameIdRef.current = 0;
      }
      pendingRef.current = null;
      apply(next);
      return;
    }

    if (frameIdRef.current === 0) {
      apply(next);
      const flushTrailing = () => {
        frameIdRef.current = 0;
        const queued = pendingRef.current;
        if (!queued) return;
        pendingRef.current = null;
        apply(queued);
        frameIdRef.current = requestAnimationFrame(flushTrailing);
      };
      frameIdRef.current = requestAnimationFrame(flushTrailing);
    } else {
      pendingRef.current = next;
    }
  }, [editor, text, citations, checkDoc, streaming]);

  useEffect(
    () => () => {
      if (frameIdRef.current !== 0) {
        cancelAnimationFrame(frameIdRef.current);
        frameIdRef.current = 0;
      }
      pendingRef.current = null;
    },
    [],
  );

  const ownVersions = useMemo(
    () =>
      effectiveSharedVersions !== undefined || documents === null ? null : versionsNow(documents),
    [effectiveSharedVersions, documents],
  );
  const versions = effectiveSharedVersions !== undefined ? effectiveSharedVersions : ownVersions;

  useEffect(() => {
    if (editor.isDestroyed) return;
    setClaimInline(editor.view, true);
    setClaimEveryResult(editor.view, everyResult);
    setClaimContext(editor.view, {
      footing: NO_FOOTING,
      versions,
      folderId,
      scope: null,
      keptInside,
    });
  }, [editor, versions, folderId, keptInside, everyResult]);

  // Reserve room after each sentence whose inline mark shows, as MarginChecks does when folded.
  useEffect(() => {
    const element = frameRef.current;
    if (!element || editor.isDestroyed) return;
    const shownIds = new Set(marks.flatMap((mark) => (mark.shown ? [mark.claim.check.id] : [])));
    const drawn = new Map<string, number>();
    for (const mark of element.querySelectorAll<HTMLElement>("[data-claim]")) {
      const id = mark.dataset.claim;
      if (!id || !shownIds.has(id)) continue;
      const width = Math.ceil(mark.getBoundingClientRect().width);
      if (width > 0) drawn.set(id, width);
    }
    setClaimRooms(editor.view, drawn);
  }, [marks, editor]);

  // Measure inline ClaimMarks after each sentence whenever content, claims, or width changes.
  useEffect(() => {
    if (!replyYDoc || !mindId || editor.isDestroyed) {
      setMarks((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    let frame = 0;
    const measure = () => {
      frame = 0;
      const container = frameRef.current;
      if (!container || editor.isDestroyed) return;
      const rect = container.getBoundingClientRect();
      const showEvery = everyResultShown(editor.state);
      const next: InlineMark[] = [];
      for (const claim of shownClaims(editor.state)) {
        let coords: ReturnType<typeof endOfSentence>;
        try {
          coords = endOfSentence(editor, claim.sentence.to);
        } catch (error) {
          console.warn("Reply inline claim mark measurement failed", {
            claimId: claim.check.id,
            error,
          });
          continue;
        }
        if (!coords) continue;
        const middle = (coords.top + coords.bottom) / 2 - rect.top;
        next.push({
          key: `${claim.check.id}:${markOf(claim)}`,
          claim,
          shown: markShown(claim, showEvery),
          top: Math.round(middle - MARK_HEIGHT / 2),
          left: Math.round(coords.at - rect.left + INLINE_GAP),
        });
      }
      setMarks((prev) => (sameMarks(prev, next) ? prev : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    schedule();
    editor.on("transaction", schedule);
    const resizes = new ResizeObserver(schedule);
    resizes.observe(editor.view.dom);
    return () => {
      cancelAnimationFrame(frame);
      editor.off("transaction", schedule);
      resizes.disconnect();
    };
  }, [editor, replyYDoc, mindId]);

  const content = (
    <InReplyContext.Provider value={true}>
      <ReplyCitationOpensContext.Provider value={showCitedInTranscript}>
        <div ref={frameRef} className="note-ask-reply-frame">
          <EditorContent editor={editor} />
          {replyYDoc &&
            mindId &&
            marks.map((mark) => (
              <ClaimMark
                key={mark.key}
                claim={mark.claim}
                editor={editor}
                mindId={mindId}
                doc={replyYDoc}
                inline
                shown={mark.shown}
                reveal={false}
                onRevealed={() => undefined}
                style={{ top: mark.top, left: mark.left }}
              />
            ))}
        </div>
      </ReplyCitationOpensContext.Provider>
    </InReplyContext.Provider>
  );

  return mindId ? (
    <MindIdContext.Provider value={mindId}>{content}</MindIdContext.Provider>
  ) : (
    content
  );
});
