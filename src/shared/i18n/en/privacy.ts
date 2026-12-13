export const messages = {
  "privacy.aiUse.body": "Records what AI wrote, answered, searched and checked.",
  "privacy.aiUse.clear": "Clear record",
  "privacy.aiUse.cleared": "Cleared the AI use record.",
  "privacy.aiUse.entries": "Entries: {count}",
  "privacy.aiUse.private":
    "Stays on this computer: no entry is sent. With usage data on, a weekly count of checks is sent.",
  "privacy.aiUse.title": "AI use record",
  "privacy.changeAnyTime": "Change it any time in Settings → Privacy.",
  "privacy.crashReports.body": "Off until you turn it on. Never includes your text.",
  "privacy.crashReports.body.details":
    "The report holds the error, where in IncarnaMind’s code it happened and when, the app version, your operating system and its version, your computer’s chip type and model family, its processor count and memory size, and the versions of Electron, Chrome and Node that IncarnaMind runs on. File paths, your Documents’ text, your notes, Questions and Answers are removed first, and no IP address is stored with it.",
  "privacy.crashReports.title": "Crash reports",
  "privacy.crashReports.toggle": "Send crash reports",
  "privacy.flows.allow": "Allow",
  "privacy.flows.allowFlow": "Allow {flow}",
  "privacy.flows.byDefault.since": "On with your checks to {service}, since {date}",
  "privacy.flows.byDefault.unused": "On with your checks to {service} · not used yet",
  "privacy.flows.chosen": "Allowed when you chose {service}, {date}",
  "privacy.flows.decided": "{status} on {date}",
  "privacy.flows.intro":
    "Your files are read on this computer. Only these services receive anything.",
  "privacy.flows.intro.details":
    "Nothing goes to a service you haven’t allowed, or at all while “Keep everything on this computer” is on. Where a provider offers it, IncarnaMind asks it not to store your requests.",
  "privacy.flows.maker": "{model} is {maker}’s model: {service} passes these on to {maker}",
  "privacy.flows.none": "No services allowed yet",
  "privacy.flows.partly": "Some uses aren’t allowed yet",
  "privacy.flows.sends": "Sends:",
  "privacy.flows.stopFlow": "Stop allowing {flow}",
  "privacy.flows.stopped": "Stopped allowing {service}",
  "privacy.flows.stoppedFlow": "Stopped allowing {flow} for {service}",
  "privacy.flows.turnOff": "Turn off",
  "privacy.flows.turnOffFlow": "Turn off {flow}",
  "privacy.flows.turnedOff": "Turned off {flow}",
  "privacy.intro": "IncarnaMind collects no usage data.",
  "privacy.intro.usageData": "IncarnaMind collects usage data only if you agree.",
  "privacy.meetings.words":
    "Each meeting’s transcriber is told your name, your Words to know, the meeting’s folder name, and the names and other capitalised words in its note, calendar event and folder’s documents. A cloud service you transcribe with gets them with the audio.",
  "privacy.meetings.wordsHere":
    "Each meeting’s transcriber is told your name, your Words to know, the meeting’s folder name, and the names and other capitalised words in its note, calendar event and folder’s documents.",
  "privacy.ownAiSteps.body": "IncarnaMind sees only what your own AI does in steps.",
  "privacy.ownAiSteps.body.details":
    "In a note’s conversation, whether it read outside IncarnaMind follows what your own AI does in steps — steps where Claude Code only looks up which tools it has, and, in Codex, making a plan, don’t count. Text your own settings give it with no step (instruction files and their imports, hooks, and its own memory) isn’t seen by IncarnaMind and doesn’t withhold check reasons.",
  "privacy.ownAiSteps.title": "Your own AI’s steps",
  "privacy.runtimeFolder":
    "Microsoft’s model runtime keeps usage data in a folder on this computer, and earlier versions of IncarnaMind may have added to it. It is safe to delete.",
  "privacy.screen.body": "Only your chosen window is read, on this computer.",
  "privacy.screen.sendsPicture": "A visual question can also send one picture.",
  "privacy.screen.sendsText": "Questions can send screen text to your selected model.",
  "privacy.screen.stop": "Stopping the meeting deletes captured frames and screen text.",
  "privacy.screen.title": "Shared screen",
  "privacy.skills.body":
    "Skill scripts run here and can send what they read. Each asks before it runs, unless you set it to Always allow.",
  "privacy.skills.title": "Skill scripts",

  "privacy.tabs.general": "General",
  "privacy.tabs.privacy": "Privacy",
  "privacy.traffic.chatgpt-sign-in": "Sign in with ChatGPT",
  "privacy.traffic.chatgpt-sign-in.tip":
    "Signs you in with OpenAI, renews and ends the sign-in, and reads OpenAI’s signing keys and the models your plan offers. Questions are the chat flow above.",
  "privacy.traffic.claude-sign-in": "Sign in with Claude",
  "privacy.traffic.claude-sign-in.tip":
    "Signs you in with Anthropic and renews the sign-in. Questions are the chat flow above.",
  "privacy.traffic.copilot-sign-in": "Sign in with GitHub for Copilot",
  "privacy.traffic.copilot-sign-in.tip":
    "Signs you in with GitHub, renews the sign-in, and reads your account name and the models your plan offers. Questions are the chat flow above.",
  "privacy.traffic.embedding-model": "Search model download",
  "privacy.traffic.embedding-model.tip":
    "The built-in search model is downloaded once, the first time a Document needs it.",
  "privacy.traffic.intro": "These services receive nothing of yours.",
  "privacy.traffic.model-source-copy": "Built-in models from IncarnaMind’s copy",
  "privacy.traffic.model-source-copy.tip":
    "The last source for a built-in model’s files. Nothing of yours is sent.",
  "privacy.traffic.model-source-hf-mirror": "Built-in models from hf-mirror.com",
  "privacy.traffic.model-source-hf-mirror.tip":
    "Before a built-in model downloads, IncarnaMind may ask Hugging Face and this mirror which answers first, and the mirror leads when it answers first, even when Hugging Face is reachable. If Hugging Face can’t be reached, the model’s files may come from this mirror. Nothing of yours is sent.",
  "privacy.traffic.model-source-modelscope": "Built-in models from ModelScope",
  "privacy.traffic.model-source-modelscope.tip":
    "Before a built-in model downloads, IncarnaMind asks ModelScope and Hugging Face which answers first, to choose where to download from. Nothing of yours is sent.",
  "privacy.traffic.off": "Off",
  "privacy.traffic.ollama-pull": "Local model downloads",
  "privacy.traffic.ollama-pull.tip":
    "When you choose a local model, Ollama downloads it from its library.",
  "privacy.traffic.on": "On",
  "privacy.traffic.python-runtime": "Python download for analyses",
  "privacy.traffic.python-runtime.tip":
    "IncarnaMind’s own Python, which analyses of whole files run in, is downloaded once from where this version came from, the first time one runs. None of your files are sent.",
  "privacy.traffic.remote-connectors": "Remote Connectors and their sign-in",
  "privacy.traffic.remote-connectors.tip":
    "Connects to your remote Connectors’ servers to list their Tools, and to the sign-in services they name. What their Tools are sent is the Connectors flow above.",
  "privacy.traffic.reranking-model": "Result-ordering model download",
  "privacy.traffic.reranking-model.tip":
    "Downloads the built-in ordering model once, when there are Documents to search, and its GPU version if your computer can use it.",
  "privacy.traffic.text-recognition-model": "Text recognition model download",
  "privacy.traffic.text-recognition-model.tip":
    "The built-in text recognition model is downloaded once, when a scan first needs reading. Scans are read here; nothing is sent.",
  "privacy.traffic.title": "Other network traffic",
  "privacy.traffic.transcription-model": "Speech model download",
  "privacy.traffic.transcription-model.tip":
    "The speech model for meetings, the streaming model that writes their live words, and the models that tell speakers apart are downloaded once, the first time a meeting is recorded or transcribed. Where the speech model was already here, the streaming model downloads when a later meeting starts. Nothing you say is sent.",
  "privacy.traffic.update-check": "Update checks",
  "privacy.traffic.update-check.tip":
    "On start, asks GitHub Releases for a new version, sending your version and operating system.",
  "privacy.traffic.update-check.toggle": "Check for updates automatically",
  "privacy.traffic.usage-data": "Usage data",
  "privacy.traffic.usage-data.tip":
    "Anonymous events, only while this is on: which features are used and where people get stuck, with a random install ID. Never your Documents, names, Questions, Answers or typing.",
  "privacy.usageData.details": "Every event and field",
  "privacy.usageData.localMode": "Off while “Keep everything on this computer” is on.",
  "privacy.usageData.resetDone": "Reset: events from now on carry a new ID.",
  "privacy.usageData.resetId": "Reset install ID",
  "privacy.usageData.tester":
    "On in this test version, as agreed when you joined. Turn it off any time.",
} as const satisfies Record<string, string>;
