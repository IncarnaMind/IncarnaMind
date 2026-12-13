export const messages = {
  "agents.write.checkNow":
    "{count} sentences of the note hold no check result yet, and the User has what is written checked as it lands: check them now, before you finish, with check_mind_yourself, then report_check.",
  "agents.write.checkNow.one":
    "1 sentence of the note holds no check result yet, and the User has what is written checked as it lands: check it now, before you finish, with check_mind_yourself, then report_check.",
  "agents.write.refusedLeft.one":
    "1 more refused item wasn’t listed, to keep this answer short: open the saved file in IncarnaMind to see each line.",
  "agents.write.refusedLeft.other":
    "{count} more refused items weren’t listed, to keep this answer short: open the saved file in IncarnaMind to see each line.",
  "agents.write.refusedLeftCanvas.one":
    "1 more refused item wasn’t listed, to keep this answer short: read_canvas with canvasId “{canvasId}” reads the Canvas.",
  "agents.write.refusedLeftCanvas.other":
    "{count} more refused items weren’t listed, to keep this answer short: read_canvas with canvasId “{canvasId}” reads the Canvas.",
  "agents.write.refusedLeftNote.one":
    "1 more refused item wasn’t listed, to keep this answer short: read_mind with mindId “{mindId}” shows a line in the note for each.",
  "agents.write.refusedLeftNote.other":
    "{count} more refused items weren’t listed, to keep this answer short: read_mind with mindId “{mindId}” shows a line in the note for each.",
  "agents.write.uncitedLeft.one":
    "1 more uncited sentence wasn’t listed: read_mind with mindId “{mindId}” reads the note.",
  "agents.write.uncitedLeft.other":
    "{count} more uncited sentences weren’t listed: read_mind with mindId “{mindId}” reads the note.",
  "agents.write.unreadDocuments":
    "You have read {read} of {total} Documents in this request in full so far. Do not say you covered all {total} Documents unless you read the rest; name what was left out.",
  "agents.write.waits":
    "{count} sentences of the note hold no check result yet. They wait for the User’s Check in IncarnaMind; if they asked you to check the note, check it now with check_mind_yourself, which gives them.",
  // After an agent writes a note while checking as it lands is off: it waits for the User (#3576).
  "agents.write.waits.one":
    "1 sentence of the note holds no check result yet. It waits for the User’s Check in IncarnaMind; if they asked you to check the note, check it now with check_mind_yourself, which gives it.",
} as const satisfies Record<string, string>;
