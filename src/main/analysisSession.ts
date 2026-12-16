/**
 * Isolated non-persistent Electron Session for the hidden Analyses window (./analysis, ADR-0023).
 * Serves only the analysis page and bundled Python files under a strict no-network CSP, and denies
 * every other request, permission, and download.
 */
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { net, type Session, session } from "electron";
import { ANALYSIS_SCHEME, PYTHON_PATH } from "../shared/analysisWindow";
import { devServerUrl, pageFile } from "./analysisPaths";

const PARTITION = "analysis";

const CSP = [
  "default-src 'none'",
  // Pyodide compiles its WebAssembly; nothing may evaluate text as code.
  `script-src ${ANALYSIS_SCHEME}: 'wasm-unsafe-eval'`,
  `worker-src ${ANALYSIS_SCHEME}:`,
  `connect-src ${ANALYSIS_SCHEME}:`,
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".zip": "application/zip",
  ".whl": "application/zip",
  ".otf": "font/otf",
};

const respond = (body: ConstructorParameters<typeof Response>[0], type: string, status = 200) =>
  new Response(body, {
    status,
    headers: {
      "Content-Type": type,
      "Content-Security-Policy": CSP,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });

const notFound = () => respond("Not found", "text/plain", 404);

export function prepareAnalysisSession(options: {
  rendererUrl: string | undefined;
  folder: string;
}): Session {
  const sandbox = session.fromPartition(PARTITION, { cache: false });
  const page = join(__dirname, "../renderer");
  sandbox.protocol.handle(ANALYSIS_SCHEME, async (request) => {
    const { pathname, search } = new URL(request.url);
    const path = decodeURIComponent(pathname);
    if (path.startsWith(PYTHON_PATH)) {
      const name = path.slice(PYTHON_PATH.length);
      if (!/^[\w.+-]+$/.test(name)) return notFound();
      const file = join(options.folder, name);
      const bytes = await readFile(file).catch(() => null);
      return bytes
        ? respond(bytes, TYPES[extname(name)] ?? "application/octet-stream")
        : notFound();
    }
    if (options.rendererUrl) {
      // Development: the dev server builds the page; the main process fetches it, so the page
      // itself still reaches nothing but this scheme.
      const url = devServerUrl(`${pathname}${search}`, options.rendererUrl);
      if (!url) return notFound();
      const fetched = await net.fetch(url);
      return respond(
        await fetched.arrayBuffer(),
        fetched.headers.get("Content-Type") ?? "text/plain",
        fetched.status,
      );
    }
    const file = pageFile(page, path);
    const bytes = file ? await readFile(file).catch(() => null) : null;
    return bytes ? respond(bytes, TYPES[extname(path)] ?? "application/octet-stream") : notFound();
  });
  sandbox.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith(`${ANALYSIS_SCHEME}:`) });
  });
  sandbox.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  sandbox.setPermissionCheckHandler(() => false);
  sandbox.on("will-download", (event) => event.preventDefault());
  return sandbox;
}
