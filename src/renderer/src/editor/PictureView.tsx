import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { ExpandIcon } from "../components/icons";
import { useT } from "../i18n";
import { inAnswerAt } from "../pictureGroups";
import { openPictureViewer, pictureClickHandlers, picturesAt } from "../pictureViewer";
import { asOneStep } from "./editorUndo";
import { PictureSurfaceContext } from "./mindContext";
import { PictureResizeFrame } from "./PictureResizeFrame";
import { handlePictureResizeKey } from "./pictureResize";

/**
 * A picture in a Note (#1937) or in an Answer (#2377): the picture itself,
 * its corner resize handles while selected, and the alt text the User writes
 * for it. Enter or leaving the alt-text line saves it in one Undo step; Esc
 * restores the earlier text and returns focus to the selected picture.
 *
 * In a Note a click selects it like any Block, and a double-click, Space or
 * the hover button opens it at full size; in an Answer a click opens it, and
 * a drag over it still selects (#2377).
 */
export function PictureView({
  node,
  selected,
  editor,
  updateAttributes,
  getPos,
}: ReactNodeViewProps) {
  const t = useT();
  const surface = useContext(PictureSurfaceContext);
  const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
  const [writing, setWriting] = useState(false);
  const [draft, setDraft] = useState(alt);
  const cancelledRef = useRef(false);
  const image = useRef<HTMLImageElement>(null);

  useEffect(() => setDraft(alt), [alt]);

  const open = () => {
    const at = typeof getPos === "function" ? getPos() : undefined;
    if (at === undefined) return;
    const found = picturesAt(editor.state.doc, at, surface);
    if (!found) return;
    openPictureViewer({
      group: { kind: found.kind },
      pictures: found.pictures,
      index: found.index,
      source: image.current,
    });
  };
  // The press is remembered across the selection change a press makes, which redraws this view.
  const openNow = useRef(open);
  openNow.current = open;
  const click = useMemo(() => pictureClickHandlers(() => openNow.current()), []);

  const commit = () => {
    if (draft !== alt) asOneStep(editor, () => updateAttributes({ alt: draft }));
  };

  const returnFocusToPicture = () => {
    const at = typeof getPos === "function" ? getPos() : undefined;
    if (at !== undefined && !editor.isDestroyed) editor.commands.setNodeSelection(at);
    image.current?.focus();
  };

  const width = typeof node.attrs.width === "number" ? node.attrs.width : undefined;
  const height = typeof node.attrs.height === "number" ? node.attrs.height : undefined;
  // A Note's picture is selected and opened with a double-click; an Answer's opens on a press.
  const at = typeof getPos === "function" ? getPos() : undefined;
  const opensOnPress =
    surface === "answer" || (at !== undefined && inAnswerAt(editor.state.doc, at));
  const editable = editor.isEditable && !opensOnPress;

  return (
    <NodeViewWrapper
      className="mind-picture-block group relative"
      data-testid="mind-picture"
      data-picture-selected={selected ? "true" : undefined}
    >
      <PictureResizeFrame
        editor={editor}
        node={node}
        getPos={() => (typeof getPos === "function" ? getPos() : undefined)}
        imageRef={image}
        selected={selected}
        editable={editable}
        updateAttributes={updateAttributes}
        onReturnFocus={returnFocusToPicture}
        overlay={
          <button
            type="button"
            data-testid="picture-expand"
            aria-label={t("editor.picture.open")}
            title={t("editor.picture.open")}
            tabIndex={opensOnPress ? 0 : -1}
            onClick={(event) => {
              event.stopPropagation();
              open();
            }}
            className="pointer-events-none absolute top-2 right-2 inline-flex size-7 items-center justify-center rounded-md bg-sheet/90 text-ink-secondary opacity-0 shadow-popover group-hover:pointer-events-auto group-hover:opacity-100 hover:text-ink focus-visible:pointer-events-auto focus-visible:opacity-100"
          >
            <ExpandIcon />
          </button>
        }
      >
        <img
          ref={image}
          className="mind-picture-block-image"
          data-testid="mind-picture-image"
          data-picture-viewer=""
          src={String(node.attrs.src ?? "")}
          alt={alt}
          width={width}
          height={height}
          draggable={false}
          tabIndex={-1}
          onPointerDown={opensOnPress ? click.onPointerDown : undefined}
          onClick={opensOnPress ? click.onClick : undefined}
          onDoubleClick={
            opensOnPress
              ? undefined
              : (event) => {
                  event.preventDefault();
                  open();
                }
          }
          onKeyDown={(event) => {
            if (event.key === " ") {
              event.preventDefault();
              event.stopPropagation();
              open();
              return;
            }
            if (editable) handlePictureResizeKey(editor, event.nativeEvent);
          }}
        />
      </PictureResizeFrame>
      {(selected || writing || alt !== "") && editor.isEditable && (
        <input
          data-testid="picture-alt"
          data-picture-alt="true"
          className="mind-picture-alt"
          aria-label={t("editor.picture.alt")}
          placeholder={t("editor.picture.altPlaceholder")}
          value={draft}
          onFocus={() => {
            cancelledRef.current = false;
            setWriting(true);
          }}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            setWriting(false);
            if (cancelledRef.current) {
              cancelledRef.current = false;
              return;
            }
            commit();
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
              setWriting(false);
              returnFocusToPicture();
            } else if (event.key === "Escape") {
              event.preventDefault();
              cancelledRef.current = true;
              setDraft(alt);
              setWriting(false);
              returnFocusToPicture();
            }
          }}
        />
      )}
    </NodeViewWrapper>
  );
}
