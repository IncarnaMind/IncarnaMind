export const messages = {
  "agents.connectAll.allow": "Allow and connect {count}",
  "agents.connectAll.apps": "Apps to connect",
  "agents.connectAll.body":
    "They can read the Folders you share, with the Folders inside them, and the notes, meetings and Canvases in them, with each meeting’s Transcript and the speakers’ names it holds; with Not in a Folder, also the notes and Canvases they write there. All your Documents and notes means every Folder, those you make later too, and what is in no Folder, your notes there included, but not the examples: once you ask an app something in an example or press Check there with it, it reads that example’s note, with anything you typed in it, and the example’s own Documents, for as long as IncarnaMind keeps that request. A Folder that keeps its work inside it is never part of that, and is shared only on its own. Listing them sends each Folder’s name, internal id and place among them, the name, kind and internal id of each Document in it, each note’s name, internal id and last-change time, with when a meeting started, and each Canvas’s title, internal id, version and last-change time; reading a Canvas sends its HTML and its files’ names, kinds and sizes. IncarnaMind can also run code for them on this computer: over a sheet or CSV file in those Folders, sending them what the code gives, and over the names, kinds and Folders of what they may read, sending them only the numbers. Everything you ask and everything each app lists or reads go to the AI model it uses, under that service’s terms; some plans may train on it.",
  "agents.connectAll.button": "Connect all {count}",
  "agents.connectAll.detail.bundle":
    "Opens Claude; its settings change only after you click Install.",
  "agents.connectAll.detail.link":
    "Opens {agent}; its settings change only after you click Install.",
  "agents.connectAll.done": "Done",
  "agents.connectAll.eachOwn": "Each gets its own connection to pause or disconnect anytime.",
  "agents.connectAll.failed": "{agent} wasn’t connected: {reason}",
  "agents.connectAll.folders": "What they may read",
  "agents.connectAll.openAgain": "Open {agent} again",
  "agents.connectAll.pickApp": "Choose at least one app.",
  "agents.connectAll.propose": "Let them write and edit notes",
  "agents.connectAll.proposeFolders": "Let them write and edit notes in these Folders",
  "agents.connectAll.reads": "What you ask and what each reads go to the AI model it uses.",
  "agents.connectAll.reads.all":
    "{agents} can read all your Documents and notes. What you ask and what they read go to their AI models.",
  "agents.connectAll.reads.all.write":
    "{agents} can read all your Documents and notes, write notes and propose changes. What you ask and what they read go to their AI models.",
  "agents.connectAll.reads.walled":
    "What you ask and what each reads go to its AI model. A Folder that keeps its work inside it is shared only on its own.",
  "agents.connectAll.resultTitle": "AI app connections",
  "agents.connectAll.retry": "Try again",
  "agents.connectAll.row": "All {count} AI apps on this computer",
  "agents.connectAll.rowDetail": "{apps}. One access choice, one connection each.",
  "agents.connectAll.title": "Let your AI apps read your Documents?",
  "agents.connectAll.undone": "Disconnected {agent}.",
  "agents.connectAll.waitingPaste": "{agent}: paste to finish",
  "agents.connectAll.waitingPress": "{agent}: waiting for your press",
} as const satisfies Record<string, string>;
