export const messages = {
  "scripts.alwaysRun.body":
    "With no sandbox, they can delete your files and send your data online.",
  "scripts.alwaysRun.bodySandboxed":
    "They run in a sandbox, but can still read some files on this computer.",
  "scripts.alwaysRun.bodySandboxed.details":
    "They can’t open your home folder, IncarnaMind’s data, other apps’ temporary files or plugged-in drives, can only write in their own working folder, and have no internet.",
  "scripts.alwaysRun.cancel": "Cancel",
  "scripts.alwaysRun.confirm": "Always run {skill}’s scripts",
  "scripts.alwaysRun.title": "Always run the scripts of {skill}?",
  "scripts.alwaysRun.trust": "Only for a Skill you trust. Reset in Settings › Approvals.",
  "scripts.call.args": "Arguments",
  "scripts.call.cantRun": "Couldn’t run {script} ({skill})",
  "scripts.call.denied": "Not allowed: {script} ({skill})",
  "scripts.call.details": "Its arguments and what it wrote",
  "scripts.call.diskUnmeasured":
    "{script} ({skill}) was stopped because its disk use couldn’t be measured",
  "scripts.call.exited": "Ran {script} ({skill}): exit code {code}",
  "scripts.call.missingPackage":
    "This Skill needs the Python package “{package}”, which isn’t included in IncarnaMind.",
  "scripts.call.missingPackage.model":
    "{problem} Installing it on this computer won’t help: IncarnaMind runs Skills on its own Python.",
  "scripts.call.running": "Running {script} ({skill})…",
  "scripts.call.stderr": "Errors",
  "scripts.call.stderrTruncated": "Cut: only the last {bytes} bytes are kept.",
  "scripts.call.stdout": "Output",
  "scripts.call.stdoutTruncated": "Cut: only the first {bytes} bytes are kept.",
  "scripts.call.stopped": "{script} ({skill}) was stopped",
  "scripts.call.timedOut": "{script} ({skill}) ran too long and was stopped",
  "scripts.call.waiting": "Waiting for your approval: {script} ({skill})",
  "scripts.card.allowOnce": "Allow once",
  "scripts.card.alwaysRun": "Always run",
  "scripts.card.alwaysRunHint": "Run {skill}’s scripts without asking from now on",
  "scripts.card.args": "Arguments",
  "scripts.card.deny": "Deny",
  "scripts.card.noArgs": "No arguments.",
  "scripts.card.noSandbox":
    "No sandbox: it can read, change or delete your files and use the internet.",
  "scripts.card.sandboxed": "Runs in a sandbox: no internet, no home folder.",
  "scripts.card.sandboxed.details":
    "It can’t open your home folder, IncarnaMind’s data, other apps’ temporary files or plugged-in drives, can only write in its own working folder, and has no internet.",
  "scripts.card.script": "Script",
  "scripts.card.skill": "Skill",
  "scripts.card.title": "{skill} wants to run {script}",
  "scripts.card.wouldRun": "It would run",
  "scripts.settings.body": "No sandbox: scripts run here and ask before each run.",
  "scripts.settings.bodySandboxed": "Scripts run in a sandbox and ask before each run.",
  "scripts.settings.bodySandboxed.details":
    "They can’t open your home folder, IncarnaMind’s data, other apps’ temporary files or plugged-in drives, can only write in their own working folder, and have no internet. Unless you chose “Always run” for a Skill, each run asks first.",
  "scripts.settings.enabled": "Let Skills run their scripts",
  "scripts.settings.problem.sandboxMissing":
    "No sandbox, so whole-file analyses are off: install {packages}, then restart IncarnaMind.",
  "scripts.settings.problem.sandboxStart":
    "This computer doesn’t let IncarnaMind start a sandbox, so whole-file analyses are off.",
  "scripts.settings.seconds": "seconds",
  "scripts.settings.timeout": "Stop a script that runs longer than",

  "scripts.settings.title": "Skill scripts",
} as const satisfies Record<string, string>;
