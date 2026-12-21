import type { CustomScheme } from "electron";
import { ANALYSIS_SCHEME } from "../shared/analysisWindow";
import { CANVAS_SCHEME } from "../shared/canvases";

/** Registered with the app's other privileged schemes, before it is ready (index.ts). */
export const ANALYSIS_SCHEME_PRIVILEGES: CustomScheme = {
  scheme: ANALYSIS_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true },
};

/** Registered with the app's other privileged schemes, before it is ready (index.ts). */
export const CANVAS_SCHEME_PRIVILEGES: CustomScheme = {
  scheme: CANVAS_SCHEME,
  // Standard, so a page's files resolve by their names. Not secure, so the page is no secure
  // context: no clipboard, service workers or device APIs. No fetch, CORS or CSP bypass.
  privileges: { standard: true },
};
