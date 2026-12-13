export const messages = {
  "agents.analysis.clipped":
    "The last {count} characters of this message didn’t fit: narrow what your code prints.",
  "agents.analysis.left":
    "Not the whole report: {count} of {total} characters remain. Call run_analysis with runId “{runId}” and offset {offset} to read on, or narrow what your code prints.",
  "agents.analysis.runNotFound":
    "No recent analysis run has that id in the Folders shared with you. Run the analysis again.",
} as const satisfies Record<string, string>;
