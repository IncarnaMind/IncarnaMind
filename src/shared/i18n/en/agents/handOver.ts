export const messages = {
  "agents.handOver.inLibrary":
    "The User’s Library holds this file already, and IncarnaMind keeps one copy of a file: change it before you hand it over.",
  "agents.handOver.kind":
    "IncarnaMind takes a deck (.pptx), a workbook (.xlsx), a Word file (.docx) or a PDF.",
  "agents.handOver.libraryCopy":
    "That file is a copy of a Document or note already in the Library and can’t be handed over as a new file.",
  "agents.handOver.left.one":
    "One more item from the check isn’t listed, to keep this answer short: read_mind with mindId “{mindId}” reads the full check note.",
  "agents.handOver.left.other":
    "{count} more items from the check aren’t listed, to keep this answer short: read_mind with mindId “{mindId}” reads the full check note.",
  "agents.handOver.leftNoNote.one":
    "One more item from the check isn’t listed, to keep this answer short: open the file’s check in IncarnaMind to see it.",
  "agents.handOver.leftNoNote.other":
    "{count} more items from the check aren’t listed, to keep this answer short: open the file’s check in IncarnaMind to see the rest.",
  "agents.handOver.notChecked.consent-needed":
    "The User hasn’t allowed IncarnaMind’s checks to go to their AI model’s service, so it wasn’t checked. They can check it from its note.",
  "agents.handOver.notChecked.failed": "The check failed: {message}",
  "agents.handOver.notChecked.left":
    "Only part of this version is checked: what it says that is new or changed isn’t. Don’t tell the User the file is right. It waits for their Check in IncarnaMind; if they asked you to check it, check it now: check_mind_yourself with its mindId, then report_check.",
  "agents.handOver.notChecked.local-mode":
    "“Keep everything on this computer” is on in IncarnaMind, so it wasn’t checked.",
  "agents.handOver.notChecked.no-documents": "Its Folder has no Documents to check it against.",
  "agents.handOver.notChecked.not-ready":
    "Not checked yet: no AI model is set up in IncarnaMind. Check this file yourself now: check_mind_yourself with its mindId gives what to check in it, then report_check.",
  "agents.handOver.notChecked.waits":
    "Not checked yet: it waits for the User’s Check in IncarnaMind. If they asked you to check it, check it now: check_mind_yourself with its mindId, then report_check.",
  "agents.handOver.notFound": "That file is kept in a Folder this agent no longer reaches.",
  "agents.handOver.notShared":
    "That file is in a Folder the User hasn’t shared with this agent, so it can’t be handed over from there.",
  "agents.handOver.outsideConversation":
    "From a note’s conversation, IncarnaMind takes a file only from the conversation’s own folder, your current folder: save or copy it there first, then hand it over from there.",
  "agents.handOver.paused":
    "That file is in a Linked folder the User has paused in IncarnaMind, which reads nothing in it until it is resumed. Once it is, hand the file over again.",
  "agents.handOver.tooLarge": "The file is larger than {max} MB, the most IncarnaMind takes.",
  "agents.handOver.tooMany":
    "This agent has handed over {max} files in the last hour, which is the most it may. Try again later.",
  "agents.handOver.unavailable": "This copy of IncarnaMind can’t read files an agent names.",
  "agents.handOver.unread.no-text": "IncarnaMind kept the file but found nothing in it to check.",
  "agents.handOver.unread.password-protected":
    "IncarnaMind kept the file but couldn’t read it: it needs a password.",
  "agents.handOver.unread.range": "The workbook has no sheet by that name.",
  "agents.handOver.unread.too-many":
    "The workbook holds {typed} typed-in numbers, more than the {most} one check reads: hand over a smaller one.",
  "agents.handOver.unread.too-many-items":
    "The workbook holds {typed} items to check, more than the {most} one check reads: hand over a smaller one.",
  "agents.handOver.unread.unreadable":
    "IncarnaMind kept the file but couldn’t read it: it may be damaged.",
  "agents.handOver.unread.word": "IncarnaMind kept the file but couldn’t read it as a Word file.",
  "agents.handOver.unreadable":
    "IncarnaMind reads only the file at the path you named, and couldn’t read one there: give the full path of the file itself, not of a folder or a link.",
  "agents.handOver.untitled": "Untitled file",
  "agents.handOver.where.cell": "cell {cell} of the sheet “{sheet}”",
  "agents.handOver.where.page": "page {n}",
  "agents.handOver.where.sheet": "sheet “{sheet}”",
  "agents.handOver.where.slide": "slide {n}",
  "agents.handOver.word.askLinked":
    "The Output location is in “{folder}”, a Linked folder the User hasn’t allowed new files in yet. Ask them to allow new files there in IncarnaMind, in Settings › General, then save it again.",
  "agents.handOver.word.askLocation":
    "IncarnaMind couldn’t save it where new files go without asking the User. Ask them to choose an Output location in IncarnaMind, in Settings › General, then save it again.",
  "agents.handOver.word.deleted":
    "This note cites a Document that is no longer in the User’s Library, so IncarnaMind won’t write it into a Word file for you. Ask the User to take that Citation out of the note, or to export the note to Word themselves.",
  "agents.handOver.word.libraryFacts":
    "This note cites facts about the User’s Library, which you can’t read, so IncarnaMind won’t write it into a Word file for you. Ask the User to export the note to Word themselves.",
  "agents.handOver.word.unshared":
    "This note cites a Document in a Folder that isn’t shared with you, so IncarnaMind won’t write it into a Word file for you. Ask the User to share that Folder with you, or to export the note to Word themselves.",
  "agents.handOver.word.which": "Give exactly one: mindId for a note, or markdown for your text.",
} as const satisfies Record<string, string>;
