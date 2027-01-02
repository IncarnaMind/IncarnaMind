import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { useLayoutEffect, useRef, useState } from "react";
import { claimByKey, type ShownClaim } from "./claimChecks";
import { type Box, lineBoxes } from "./lineBoxes";

const sameBoxes = (a: readonly Box[], b: readonly Box[]) =>
  a.length === b.length &&
  a.every((box, at) => {
    const other = b[at];
    return (
      other !== undefined &&
      box.left === other.left &&
      box.top === other.top &&
      box.width === other.width &&
      box.height === other.height
    );
  });

/** What of a check's sentence the Note draws: a footnote's number for the words of its text. */
const outlined = (claim: ShownClaim | undefined) =>
  claim?.footnote ? { ...claim.footnote, node: true as const } : claim?.sentence;

/**
 * The 2px accent outline of a sentence whose check card is open, a box on each line it covers. It
 * is drawn over the words in the margin layer, since the editor's own decorations would outline
 * each differently formatted run of the sentence on its own.
 */
export function ClaimOutline({
  editor,
  id,
  layer,
  rangeOf,
  state,
}: {
  editor: Editor;
  /** The open card's mark (`markKeyOf`). */
  id?: string;
  state?: string;
  rangeOf?(): { from: number; to: number; node?: true } | null;
  /** The margin layer, whose top left corner the boxes are measured from. */
  layer: HTMLElement;
}) {
  const [boxes, setBoxes] = useState<readonly Box[]>([]);
  const targetRef = useRef({ id, rangeOf });
  targetRef.current = { id, rangeOf };
  const measureRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    let frame = 0;
    let lastRange: { from: number; to: number; inTable: boolean } | null = null;
    let lastWidth: number | null = null;
    const isInTable = (pos: number): boolean => {
      try {
        const $pos = editor.state.doc.resolve(Math.min(pos, editor.state.doc.content.size));
        for (let depth = 1; depth <= $pos.depth; depth++) {
          if ($pos.node(depth).type.spec.tableRole === "table") return true;
        }
      } catch {
        return true;
      }
      return false;
    };
    const measure = () => {
      frame = 0;
      if (editor.isDestroyed) return;
      const { id: currentId, rangeOf: currentRangeOf } = targetRef.current;
      const sentence = currentRangeOf
        ? currentRangeOf()
        : currentId === undefined
          ? null
          : outlined(claimByKey(editor.state, currentId));
      if (!sentence) {
        lastRange = null;
        setBoxes((shown) => (shown.length === 0 ? shown : []));
        return;
      }
      lastRange = {
        from: sentence.from,
        to: sentence.to,
        inTable: isInTable(sentence.from),
      };
      if ("node" in sentence && sentence.node) {
        const element = editor.view.nodeDOM(sentence.from);
        if (!(element instanceof HTMLElement)) {
          setBoxes((shown) => (shown.length === 0 ? shown : []));
          return;
        }
        const rect = element.getBoundingClientRect();
        const origin = layer.getBoundingClientRect();
        const next = lineBoxes([
          {
            left: rect.left - origin.left,
            top: rect.top - origin.top,
            width: rect.width,
            height: rect.height,
          },
        ]);
        setBoxes((shown) => (sameBoxes(shown, next) ? shown : next));
        return;
      }
      const start = editor.view.domAtPos(sentence.from);
      const end = editor.view.domAtPos(sentence.to);
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      const origin = layer.getBoundingClientRect();
      const next = lineBoxes(
        Array.from(range.getClientRects(), (rect) => ({
          left: rect.left - origin.left,
          top: rect.top - origin.top,
          width: rect.width,
          height: rect.height,
        })),
      );
      setBoxes((shown) => (sameBoxes(shown, next) ? shown : next));
    };
    measureRef.current = measure;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      if (lastRange !== null && !lastRange.inTable && transaction.steps.length > 0) {
        let minOldStart = Number.POSITIVE_INFINITY;
        let hasRange = false;
        for (const step of transaction.steps) {
          step.getMap().forEach((oldStart) => {
            hasRange = true;
            if (oldStart < minOldStart) minOldStart = oldStart;
          });
        }
        if (hasRange && minOldStart > lastRange.to) return;
      }
      schedule();
    };
    editor.on("transaction", onTransaction);
    const resizes = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? editor.view.dom.clientWidth;
      if (lastWidth === null) {
        lastWidth = width;
        return;
      }
      if (Math.abs(width - lastWidth) < 0.5) return;
      lastWidth = width;
      schedule();
    });
    resizes.observe(editor.view.dom);
    document.fonts.addEventListener("loadingdone", schedule);
    return () => {
      cancelAnimationFrame(frame);
      if (measureRef.current === measure) measureRef.current = null;
      editor.off("transaction", onTransaction);
      resizes.disconnect();
      document.fonts.removeEventListener("loadingdone", schedule);
    };
  }, [editor, layer]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the outlined target changes without tearing down observers.
  useLayoutEffect(() => {
    measureRef.current?.();
  }, [editor, layer, id, rangeOf]);

  return boxes.map((box, index) => (
    <div
      // biome-ignore lint/suspicious/noArrayIndexKey: outline lines reuse DOM nodes as a sentence shifts vertically (#3943).
      key={index}
      data-testid="claim-outline"
      data-check={state}
      aria-hidden="true"
      className="claim-outline"
      style={{
        width: box.width,
        height: box.height,
        translate: `${box.left}px ${box.top}px`,
      }}
    />
  ));
}
