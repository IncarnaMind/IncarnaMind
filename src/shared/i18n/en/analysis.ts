export const messages = {
  "analysis.call.didNotRun": "The analysis didn’t run",
  "analysis.call.diskUnmeasured":
    "The analysis was stopped because its disk use couldn’t be measured",
  "analysis.call.error": "The analysis on {document} stopped with an error",
  "analysis.call.error.none": "The analysis stopped with an error",
  "analysis.call.outOfMemory": "The analysis ran out of memory and was stopped",
  "analysis.call.preparing": "Downloading Python: {downloaded} of {total} MB",
  "analysis.call.preparing.unpacking": "Getting Python ready…",
  "analysis.call.ran": "Ran an analysis on {document}",
  "analysis.call.ran.none": "Ran an analysis",
  "analysis.call.running": "Running the analysis…",
  "analysis.call.stopped": "Stopped the analysis",
  "analysis.call.timedOut": "The analysis took longer than {seconds} s and was stopped",
  "analysis.crashed": "The analysis stopped unexpectedly. Run it again.",
  "analysis.python.failure.load": "it doesn’t run on this computer",
  "analysis.table.more": "{count} more rows are in the Analysis.",
  "analysis.table.more.one": "1 more row is in the Analysis.",
  "analysis.unavailable.busy":
    "Analysis couldn’t run: Python was busy with other analyses. Try again in a moment.",
  "analysis.unavailable.missing":
    "Analysis can’t run: some of its files are missing. Reinstall IncarnaMind.",
  "analysis.unavailable.noSandbox": "Analyses need the app’s sandbox, which is off",
  "analysis.unavailable.noSandbox.fix": "How to fix",
  "analysis.unavailable.python": "Analysis couldn’t get Python: {reason}.",
  "analysis.unavailable.start": "Analysis can’t run on this computer: its sandbox couldn’t start.",
  "analysis.unavailable.starting":
    "Analysis isn’t ready yet: Python is still starting. Try again in a moment.",
} as const satisfies Record<string, string>;
