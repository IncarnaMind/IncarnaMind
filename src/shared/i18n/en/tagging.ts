export const messages = {
  "tagging.automatic": "Automatic",
  "tagging.automatic.local": "Runs on this computer.",
  "tagging.automatic.switch": "Tag and sort new Documents automatically",
  "tagging.cost.estimate": "{cost} per 100 Documents",
  "tagging.decision.auto": "Tev1 and Clef-Flash, picked per Document",
  "tagging.intro": "Tags new Documents and suggests Folders.",
  "tagging.localMode": "“Keep everything on this computer” is on: no cloud tagging.",
  "tagging.model": "Model for tagging",
  "tagging.place.folders": "in {names}",
  "tagging.place.notInFolder": "not in a Folder",
  "tagging.plan": "Uses your ChatGPT plan, one Document at a time.",
  "tagging.plan.paused": "Plan limit reached: tagging resumes at {time}.",
  "tagging.problem.api-key-unreadable":
    "Couldn’t tag: the saved key can’t be read. Enter it again.",
  "tagging.problem.auth":
    "Couldn’t tag: the AI model’s service refused its key. Check it in Settings.",
  "tagging.problem.blocked":
    "Couldn’t tag: the AI model’s service didn’t let IncarnaMind use your plan.",
  "tagging.problem.consent-declined":
    "Couldn’t tag: sending excerpts to the AI model’s service isn’t allowed.",
  "tagging.problem.consent-revoked":
    "Couldn’t tag: you turned off sending to the AI model’s service.",
  "tagging.problem.cost-cap": "Couldn’t tag: it could pass your monthly cap.",
  "tagging.problem.cut-short":
    "Couldn’t tag: the AI model’s reply reached its length limit and was cut short.",
  "tagging.problem.data-retention":
    "Couldn’t tag: your organization turned off the data retention this AI model needs. Choose another in Settings.",
  "tagging.problem.local-mode":
    "Couldn’t tag: “Keep everything on this computer” is on, and this AI model isn’t on this computer.",
  "tagging.problem.model":
    "Couldn’t tag: the AI model’s service doesn’t have this model. Choose another in Settings.",
  "tagging.problem.network": "Couldn’t tag: the AI model couldn’t be reached.",
  "tagging.problem.no-answer": "Couldn’t tag: the AI model sent no reply.",
  "tagging.problem.not-signed-in":
    "Couldn’t tag: you’re signed out of the AI model’s service. Sign in again in Settings.",
  "tagging.problem.ollama-not-running": "Couldn’t tag: Ollama isn’t running.",
  "tagging.problem.out-of-credit":
    "Couldn’t tag: the AI model’s service says the credit balance is too low.",
  "tagging.problem.plan-limit": "Couldn’t tag: your plan’s usage limit is reached.",
  "tagging.problem.provider": "Couldn’t tag: the AI model’s service returned an error.",
  "tagging.problem.rate-limit":
    "Couldn’t tag: the AI model’s service is limiting requests for now.",
  "tagging.problem.refused": "Couldn’t tag: the AI model’s service refused the request.",
  "tagging.problem.region":
    "Couldn’t tag: the AI model’s service doesn’t accept requests from your region.",
  "tagging.problem.too-long": "Couldn’t tag: the Document’s excerpt is too long for the AI model.",
  "tagging.problem.unknown": "Couldn’t tag, and the AI model’s service didn’t say why.",
  "tagging.restarted": "Tagging Documents {places} with AI again",
  "tagging.resume": "Resume",
  "tagging.resume.keywords": "resume restart turn on tagging stopped",
  "tagging.retry": "Retry Tagging",
  "tagging.stop": "Stop",
  "tagging.stop.command": "Stop Tagging",
  "tagging.stop.title":
    "Stop, and don’t tag new Documents {places} with AI until you turn it back on",
  "tagging.stopped": "Stopped Tagging {places}",
  "tagging.stopped.notInFolder": "Stopped Tagging Documents {places}",
  "tagging.stoppedIn": "Tagging with AI is stopped for Documents {places}.",
  "tagging.tagNotInFolder": "Tag Documents not in a Folder with AI",
  "tagging.title": "Tagging",
} as const satisfies Record<string, string>;
