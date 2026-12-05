export const messages = {
  "agents.written.left.one":
    "One more Citation that needs a look wasn’t listed, to keep this answer short: call check_citations with written “{written}” and from {from}, or read_mind with mindId “{written}”.",
  "agents.written.left.other":
    "{count} more Citations that need a look weren’t listed, to keep this answer short: call check_citations with written “{written}” and from {from}, or read_mind with mindId “{written}”.",
  "agents.written.leftCanvas.one":
    "One more Citation that needs a look wasn’t listed, to keep this answer short: call check_citations with written “{written}” and from {from}.",
  "agents.written.leftCanvas.other":
    "{count} more Citations that need a look weren’t listed, to keep this answer short: call check_citations with written “{written}” and from {from}.",
  "agents.written.leftDraft.one":
    "One more unattached Citation wasn’t listed, to keep this answer short: call check_citations on your draft text to see it.",
  "agents.written.leftDraft.other":
    "{count} more unattached Citations weren’t listed, to keep this answer short: call check_citations on your draft text to see them.",
  "agents.written.nothingLeftCanvas":
    "No more Citations needing a look remain in this Canvas: call read_canvas with canvasId “{canvasId}” to read it.",
  "agents.written.nothingLeftNote":
    "No more Citations needing a look are stored on this note (unconfirmed inline citations aren’t kept in the note): call read_mind with mindId “{mindId}” to read the note.",
  "agents.written.unattachedNote.one":
    "One more unattached Citation wasn’t listed, to keep this answer short (it wasn’t saved in the note): call read_mind with mindId “{mindId}” to see what landed, or check_citations on your draft text.",
  "agents.written.unattachedNote.other":
    "{count} more unattached Citations weren’t listed, to keep this answer short (they weren’t saved in the note): call read_mind with mindId “{mindId}” to see what landed, or check_citations on your draft text.",
} as const satisfies Record<string, string>;
