import { documentImageUrl, EMBEDDED_PICTURE } from "../../../shared/documentViewer";
import type { MessageKey } from "../../../shared/i18n";

export const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/i;

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** A picture's path as written in Markdown, as a path in the file's folder: decoded, without "#…". */
export function pictureBeside(src: string): string | null {
  if (/^[a-z][a-z\d+.-]*:/i.test(src) || src.startsWith("//") || src.startsWith("/")) return null;
  const path = decoded(src.replace(/[?#].*$/, ""));
  return path.startsWith(EMBEDDED_PICTURE) ? null : path;
}

/**
 * Reads a picture a Document shows (a Markdown file's from beside it, a
 * saved web page's own) as a `data:` URL, which the app's policy allows.
 */
export function loadDocumentPicture(
  documentId: string,
  path: string,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("GET", documentImageUrl(documentId, path));
    request.responseType = "blob";
    request.onload = () => {
      if (request.status !== 200) {
        reject(new Error(`status ${request.status}`));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(request.response as Blob);
    };
    request.onerror = () => reject(new Error("The picture couldn't be read."));
    signal.addEventListener("abort", () => request.abort(), { once: true });
    request.send();
  });
}

/** A labelled box for a picture that isn't shown: its description, and why. */
export function picturePlaceholder(
  owner: globalThis.Document,
  alt: string,
  note: string,
  t: (key: MessageKey) => string,
): HTMLElement {
  const element = owner.createElement("span");
  element.className = "document-image-placeholder";
  element.dataset.quoteSkip = "";
  const label = owner.createElement("span");
  label.className = "document-image-placeholder-label";
  label.textContent = alt || t("viewer.markdown.image");
  const why = owner.createElement("span");
  why.className = "document-image-placeholder-note";
  why.textContent = note;
  element.append(label, why);
  return element;
}
