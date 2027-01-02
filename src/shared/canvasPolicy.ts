import { CANVAS_SCHEME } from "./canvases";

/**
 * Directives shared by a Canvas shown in the app (`canvasPolicy`) and an exported Canvas web page
 * (`canvasExportPolicy`): no network, scripts and styles run only from what the page itself holds.
 * A `<meta>` CSP can't carry `sandbox`, so only the HTTP header carries it.
 */
function buildCanvasPolicy(own: string | null): string {
  const selfSource = own ?? "data:";
  return [
    ...(own !== null ? ["sandbox allow-scripts allow-forms allow-popups"] : []),
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' ${selfSource}`,
    `style-src 'unsafe-inline' ${selfSource}`,
    `img-src ${own !== null ? `${own} ` : ""}data: blob:`,
    `font-src ${own !== null ? `${own} ` : ""}data:`,
    `media-src ${own !== null ? `${own} ` : ""}data: blob:`,
    "connect-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "manifest-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/** Content Security Policy shared by every shown Canvas and unseen Canvas probe. */
export const canvasPolicy = (host: string): string =>
  buildCanvasPolicy(`${CANVAS_SCHEME}://${host}`);

/**
 * Content Security Policy for `<meta http-equiv="Content-Security-Policy">` in an exported Canvas
 * web page: the same rules as `canvasPolicy`, without `sandbox` (ignored in `<meta>`), allowing
 * `data:` for companion files inlined into the page and blocking every network call.
 */
export const canvasExportPolicy = (): string => buildCanvasPolicy(null);
