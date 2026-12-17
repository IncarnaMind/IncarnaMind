import type { MessageKey } from "./i18n";

/**
 * Why Analyses can't run on this computer:
 * - "missing": this copy of IncarnaMind has no runtime, or its files are missing;
 * - "start": its sandbox or interpreter couldn't start;
 * - "starting": its interpreter is still starting (the call's wait bound was reached, start keeps going);
 * - "busy": Python was busy with other analyses for the call's whole wait (no code was sent);
 * - "no-sandbox": the app runs with Chromium's sandbox off (`--no-sandbox`), so
 *   nothing would keep the code from the computer;
 * - "python": `run_code`'s Python couldn't be downloaded or start (ADR-0025), so the
 *   assistant runs the Analysis in Pyodide instead.
 */
export type AnalysisUnavailableReason =
  | "missing"
  | "start"
  | "starting"
  | "busy"
  | "no-sandbox"
  | "python";

/** How to turn the sandbox back on, for the distributions that block it. */
export const LINUX_SANDBOX_HELP_URL =
  "https://github.com/IncarnaMind/IncarnaMind/blob/main/docs/linux-sandbox.md";

/**
 * What the User reads where an Analysis would have been, when it couldn't
 * run, and the link that says how to fix it, where there is one.
 */
export type UnavailableLine = { text: MessageKey; fix?: { label: MessageKey; url: string } };
export const UNAVAILABLE_LINES: Readonly<Record<AnalysisUnavailableReason, UnavailableLine>> = {
  missing: { text: "analysis.unavailable.missing" },
  start: { text: "analysis.unavailable.start" },
  starting: { text: "analysis.unavailable.starting" },
  busy: { text: "analysis.unavailable.busy" },
  python: { text: "analysis.unavailable.python" },
  "no-sandbox": {
    text: "analysis.unavailable.noSandbox",
    fix: { label: "analysis.unavailable.noSandbox.fix", url: LINUX_SANDBOX_HELP_URL },
  },
};
