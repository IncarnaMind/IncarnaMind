import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { useRef } from "react";
import { PictureResizeFrame } from "./PictureResizeFrame";
import { handlePictureResizeKey } from "./pictureResize";

/**
 * An inline picture imported from a Word file (`IMAGE_NODE`): drawn inline at
 * its saved size with the same Word-style corner handles and keyboard resize
 * when selected.
 */
export function InlineImageView({
  node,
  selected,
  editor,
  updateAttributes,
  getPos,
}: ReactNodeViewProps) {
  const image = useRef<HTMLImageElement>(null);
  const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
  const width = typeof node.attrs.width === "number" ? node.attrs.width : undefined;
  const height = typeof node.attrs.height === "number" ? node.attrs.height : undefined;

  const returnFocusToPicture = () => {
    const at = typeof getPos === "function" ? getPos() : undefined;
    if (at !== undefined && !editor.isDestroyed) editor.commands.setNodeSelection(at);
    image.current?.focus();
  };

  return (
    <NodeViewWrapper
      as="span"
      className="mind-inline-image"
      data-picture-selected={selected ? "true" : undefined}
    >
      <PictureResizeFrame
        editor={editor}
        node={node}
        imageRef={image}
        selected={selected}
        editable={editor.isEditable}
        inline
        updateAttributes={updateAttributes}
        onReturnFocus={returnFocusToPicture}
      >
        <img
          ref={image}
          className="mind-image"
          src={String(node.attrs.src ?? "")}
          alt={alt}
          width={width}
          height={height}
          draggable={false}
          tabIndex={-1}
          onKeyDown={(event) => {
            if (editor.isEditable) handlePictureResizeKey(editor, event.nativeEvent);
          }}
        />
      </PictureResizeFrame>
    </NodeViewWrapper>
  );
}
