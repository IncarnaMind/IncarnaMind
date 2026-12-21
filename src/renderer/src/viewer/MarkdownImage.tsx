import { createContext, useContext, useEffect, useState } from "react";
import { useT } from "../i18n";
import { loadDocumentPicture } from "./documentPicture";

/** The Markdown Document shown, whose pictures beside it its images load. */
export const MarkdownDocumentContext = createContext<string | null>(null);

type ImageState =
  | { kind: "loading" }
  | { kind: "ready"; url: string }
  | { kind: "web" }
  | { kind: "missing" };

const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/i;

/** A picture's path as written in Markdown, as a path in the file's folder: decoded, without "#…". */
function pictureBeside(src: string): string | null {
  if (/^[a-z][a-z\d+.-]*:/i.test(src) || src.startsWith("//") || src.startsWith("/")) return null;
  const path = src.replace(/[?#].*$/, "");
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/**
 * An image in a Markdown file: a picture beside the file is shown; one from
 * the web isn't loaded (the app loads nothing from the network to show a
 * Document), so a labelled placeholder stands for it, as for a missing one.
 */
export function MarkdownImage({ src, alt }: { src: string; alt: string }) {
  const t = useT();
  const documentId = useContext(MarkdownDocumentContext);
  const [state, setState] = useState<ImageState>(() =>
    DATA_IMAGE.test(src)
      ? { kind: "ready", url: src }
      : pictureBeside(src) === null || !documentId
        ? { kind: "web" }
        : { kind: "loading" },
  );
  useEffect(() => {
    const path = pictureBeside(src);
    if (DATA_IMAGE.test(src) || path === null || !documentId) return;
    const controller = new AbortController();
    loadDocumentPicture(documentId, path, controller.signal).then(
      (url) => {
        if (!controller.signal.aborted) setState({ kind: "ready", url });
      },
      () => {
        if (!controller.signal.aborted) setState({ kind: "missing" });
      },
    );
    return () => controller.abort();
  }, [src, documentId]);

  if (state.kind === "ready") {
    return (
      <button
        type="button"
        data-picture-button=""
        aria-label={alt || undefined}
        className="my-1 inline-block max-w-full cursor-zoom-in border-0 bg-transparent p-0 align-middle"
      >
        <img
          src={state.url}
          alt={alt}
          className="document-image"
          data-testid="viewer-markdown-image"
          data-picture-viewer=""
          draggable={false}
        />
      </button>
    );
  }
  if (state.kind === "loading") return <span className="document-image-loading" />;
  return (
    <span
      className="document-image-placeholder"
      data-testid="viewer-markdown-image-placeholder"
      data-reason={state.kind}
      title={src}
    >
      <span className="document-image-placeholder-label">{alt || t("viewer.markdown.image")}</span>
      <span className="document-image-placeholder-note">
        {state.kind === "web" ? t("viewer.markdown.imageWeb") : t("viewer.markdown.imageMissing")}
      </span>
    </span>
  );
}
