export const messages = {
  "agents.connect.allUnfiled":
    "Your Documents aren’t in Folders yet, so these are all of them. To share some, put them in a Folder first.",
  "agents.connect.allow": "Allow and connect",
  // The consent to start the agent for a check in the background (#3606).
  "agents.connect.background":
    "Checks run {agent} in the background on your Claude plan or API key.",
  "agents.connect.background.askCheck": "Ask {agent} for a check in the note’s conversation.",
  "agents.connect.background.askCheck.many": "Ask {agents} for a check in the note’s conversation.",
  // The consent to start Codex for a check in the background, and what it reads of its own (#3639).
  "agents.connect.background.codex":
    "Checks run Codex in the background on your ChatGPT plan or API key.",
  "agents.connect.background.codex.details":
    "Only while no AI model is set up here: nothing opens, no chat is added, and it may use only IncarnaMind, which stops it at anything else.",
  "agents.connect.background.details":
    "Only while no AI model is set up here: nothing opens, no chat is added, and a check works only through IncarnaMind.",
  "agents.connect.background.managedSettings":
    "Settings on this computer limit {agent} to note conversations; ask for a check in the note’s conversation.",
  "agents.connect.background.qwen":
    "Ask Qwen Code for a check in the note’s conversation, or use a checked version with an API key for background checks.",
  "agents.connect.backup":
    "It keeps a copy of that file as it is now at {path}, until you disconnect.",
  "agents.connect.body":
    "It can read the Folders you share, with the Folders inside them, and the notes, meetings and Canvases in them, with each meeting’s Transcript and the speakers’ names it holds; with Not in a Folder, also the notes and Canvases it writes there. All your Documents and notes means every Folder, those you make later too, and what is in no Folder, your notes there included, but not the examples: once you ask it something in an example or press Check there with it, it reads that example’s note, with anything you typed in it, and the example’s own Documents, for as long as IncarnaMind keeps that request. A Folder that keeps its work inside it is never part of that, and is shared only on its own. Listing them sends each Folder’s name, internal id and place among them, the name, kind and internal id of each Document in it, each note’s name, internal id and last-change time, with when a meeting started, and each Canvas’s title, internal id, version and last-change time; reading a Canvas sends its HTML and its files’ names, kinds and sizes. IncarnaMind can also run code for it on this computer: over a sheet or CSV file in those Folders, sending it what the code gives, and over the names, kinds and Folders of what it may read, sending it only the numbers. Everything you ask and everything it lists or reads go to the AI model {agent} uses, under that service’s terms; some plans may train on it.",
  "agents.connect.anyway": "Connect anyway",
  "agents.connect.cancel": "Cancel",
  "agents.connect.codexInstructions":
    "In these runs Codex also reads your own instructions file, AGENTS.md in your Codex folder (or AGENTS.override.md, if you have one).",
  "agents.connect.details": "Details",
  "agents.connect.fileChange": "IncarnaMind adds these lines to {path}:",
  "agents.connect.folders": "What it may read",
  "agents.connect.getApp": "Get the app",
  "agents.connect.name": "Name",
  "agents.connect.namePlaceholder": "My agent",
  "agents.connect.noneYet": "No Documents yet: it reads those added outside a Folder.",
  "agents.connect.noteRun":
    "When you ask in a note, {agent} runs on this computer with its own settings and tools.",
  "agents.connect.noteRun.many":
    "When you ask in a note, {agents} run on this computer with their own settings and tools.",
  "agents.connect.outsideOnly":
    "This connects {agent} outside IncarnaMind only; it stays switched off for notes.",
  "agents.connect.outsideOnly.many":
    "This connects {agents} outside IncarnaMind only; they stay switched off for notes.",
  "agents.connect.opencodeServers":
    "With no model set up in OpenCode, what you send and what it reads go to OpenCode’s own servers (opencode.ai).",
  "agents.connect.pickOne": "Choose at least one Folder.",
  "agents.connect.reads": "What you ask and what it reads go to the AI model {agent} uses.",
  // What it may read (#3544): all, said in words while there is no Folder to choose instead.
  "agents.connect.reads.all":
    "It can read all your Documents and notes. What you ask and what it reads go to the AI model {agent} uses.",
  "agents.connect.reads.all.write":
    "It can read all your Documents and notes, write notes and propose changes. What you ask and what it reads go to the AI model {agent} uses.",
  "agents.connect.reads.later": "That includes the Documents and notes you add later.",
  "agents.connect.reads.scoped":
    "It can read the Folders you share. What you ask and what it reads go to the AI model {agent} uses.",
  "agents.connect.reads.scoped.write":
    "It can read the Folders you share, write notes and propose changes. What you ask and what it reads go to the AI model {agent} uses.",
  "agents.connect.reads.walled":
    "What you ask and what it reads go to the AI model {agent} uses. A Folder that keeps its work inside it is shared only on its own.",
  "agents.connect.showChange": "Show the lines",
  "agents.connect.skill": "It also adds a short Skill at {path}.",
  "agents.connect.title": "Let {agent} read your Documents?",
} as const satisfies Record<string, string>;
