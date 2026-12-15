export const messages = {
  "agents.problem.answer-failed": "IncarnaMind couldn’t answer: {message}",
  "agents.problem.busy": "IncarnaMind is writing {paragraph} now. Try again once it’s done.",
  "agents.problem.callMarkup":
    "{argument} holds the markup of the call itself, {markup}, not words for the note: nothing was written. Send the call again with each argument in its own field.",
  "agents.problem.changed":
    "This note changed after the agent read it. Read it again, then propose the changes again.",
  "agents.problem.changedByAnotherAgent":
    "Another AI changed this note after you read it. Read it again with named, then make your changes again.",
  "agents.problem.changedByUser":
    "The User changed this note after you read it. Read it again with named, then make your changes again.",
  "agents.problem.changedByYou":
    "Your own change gave this note a new version after you read it. Use the version propose_changes returned, or read the note again with named, then make this change again.",
  "agents.problem.chat-consent":
    "IncarnaMind’s AI model isn’t allowed yet. Ask a Question in IncarnaMind to allow it.",
  "agents.problem.chat-not-ready":
    "No AI model is ready in IncarnaMind. Set one up in Settings › AI, or search and cite.",
  "agents.problem.checkRun":
    "This check can only check its own note, with check_mind_yourself, search, read_passages, cite, run_analysis and report_check.",
  "agents.problem.checkRunPath":
    "This check cites only passages of the Folders shared with this agent, never a file by its path: give each quote the passageId that search or read_passages gave its passage.",
  "agents.problem.checkTimedOut":
    "This check reached its time limit in IncarnaMind, so it stopped. The results you already reported stand, and nothing more is taken.",
  "agents.problem.checkUnshared":
    "This note, or a Document its check needs, isn’t shared with you in IncarnaMind, so this check stopped: this call wrote nothing, and what you reported before stands.",
  "agents.problem.citeNotFound":
    "Not cited: there is no passage “{passageId}” in the Folders shared with this agent. Give each quote a passageId exactly as search or read_passages gave it.",
  "agents.problem.citeWithoutPassage":
    "Nothing was cited: each quote needs the passageId that search or read_passages gave its passage, or a file’s full path as path.",
  // Why a change built on an older version of a note was refused (#3371): its true cause.
  "agents.problem.citedOutOfReach":
    "A Document this paragraph cites is no longer one you can read. Read the note again with named, then make your changes again.",
  "agents.problem.consent":
    "This agent can’t read your Documents now. Allow it again in Settings → Privacy.",
  "agents.problem.conversationNoReadRequest":
    "This conversation already has the User’s request, so read_request isn’t available here.",
  "agents.problem.documentChanged":
    "“{document}” changed since you began reading it. Read it again from its start.",
  "agents.problem.failed": "Something went wrong in IncarnaMind. Try again.",
  "agents.problem.files-clear-failed":
    "IncarnaMind couldn’t remove the conversation’s copies of your Documents.",
  "agents.problem.hostedIndeterminate":
    "IncarnaMind couldn’t tell where this request came from, so it didn’t run it. Try again in a moment. If it keeps happening, restart this program.",
  "agents.problem.hostedStanding":
    "IncarnaMind didn’t run this. It came from a chat or check that IncarnaMind is running, and those can only use the IncarnaMind tools they were given. Use those tools. If you opened this program yourself, close it and open it again once the chat or check has finished.",
  "agents.problem.invalid": "IncarnaMind couldn’t read that request.",
  "agents.problem.local-mode":
    "Agents are paused: “Keep everything on this computer” is on. Turn it off in Settings → Privacy.",
  "agents.problem.no-folders":
    "This agent can’t read any Documents yet. Choose its Folders in Settings → AI.",
  // An outside agent has a figure worked out by IncarnaMind (#3363).
  "agents.problem.no-python":
    "This computer can’t run code for IncarnaMind, so run_analysis isn’t available. Work a figure out from numbers passages state with calculate; a figure only code could work out stays not found.",
  "agents.problem.noLongerShared":
    "This note is no longer shared with you in IncarnaMind, so this request stopped and nothing was written.",
  "agents.problem.not-found":
    "No such passage, Document, note or Citation in the Folders shared with this agent.",
  "agents.problem.not-read": "These Documents aren’t read yet, could not be read or have no text.",
  "agents.problem.off": "Connecting agents is off. Turn it on in Settings → AI.",
  "agents.problem.outside-scope":
    "That Folder isn’t shared with this agent. Share more in Settings → AI.",
  "agents.problem.passageChanged":
    "That passage in “{document}” changed since it was read. Read “{document}” again with cited: true.",
  "agents.problem.reachChanged":
    "What this agent may read changed while it waited, so nothing was given back. Call again.",
  "agents.problem.read-only":
    "This agent may only read. To let it write new notes and propose changes to your notes, allow it in Settings → AI.",
  "agents.problem.repeated":
    "This report was refused twice for the same reason, so the check stopped. Don’t send it again.",
  "agents.problem.requestNoteDeleted":
    "What this request is about was deleted in IncarnaMind, so there is nothing to go on. Tell the User; if they restore it, they can ask again.",
  "agents.problem.requestOutOfReach":
    "This request is about something this agent can’t read now. Tell the User to share its Folder with you in Settings → AI, then ask again.",
  "agents.problem.runNoPath":
    "In this run IncarnaMind opens a file by its path only for hand_over_file. Use the Documents and notes shared with this agent.",
  "agents.problem.stopped": "The User stopped this request in IncarnaMind, so nothing was written.",
  "agents.problem.too-many":
    "This agent has written {max} notes in the last hour, which is the most it may. Try again later.",
  "agents.problem.unpaired":
    "This agent is no longer connected. Connect it again in Settings → AI.",
  "agents.problem.versionOutOfDate":
    "This note is at a newer version now. Read it again with named, then make your changes again.",
  "agents.problem.waiting":
    "{paragraph} already has changes waiting in IncarnaMind. Accept or reject them there first.",
  "agents.problem.wallShared":
    "{folder} keeps its work inside it, so it can’t share an agent with other Folders.",
  "agents.problem.wrongNoteVersion":
    "That version is from another note. Read this note with read_mind (named: true) first, then pass the version it returns.",
} as const satisfies Record<string, string>;
