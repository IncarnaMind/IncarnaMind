export const messages = {
  "scripts.call.args": "Arguments",
  "scripts.call.cantRun": "Couldn’t run {script} ({skill})",
  "scripts.call.denied": "Not allowed: {script} ({skill})",
  "scripts.call.details": "Its arguments and what it wrote",
  "scripts.call.diskUnmeasured":
    "{script} ({skill}) was stopped because its disk use couldn’t be measured",
  "scripts.call.exited": "Ran {script} ({skill}): exit code {code}",
  "scripts.call.running": "Running {script} ({skill})…",
  "scripts.call.stderr": "Errors",
  "scripts.call.stderrTruncated": "Cut: only the last {bytes} bytes are kept.",
  "scripts.call.stdout": "Output",
  "scripts.call.stdoutTruncated": "Cut: only the first {bytes} bytes are kept.",
  "scripts.call.stopped": "{script} ({skill}) was stopped",
  "scripts.call.timedOut": "{script} ({skill}) ran too long and was stopped",
  "scripts.call.waiting": "Waiting for your approval: {script} ({skill})",
  "scripts.card.noArgs": "No arguments.",
  "scripts.settings.problem.sandboxMissing":
    "No sandbox, so whole-file analyses are off: install {packages}, then restart IncarnaMind.",
  "scripts.settings.problem.sandboxStart":
    "This computer doesn’t let IncarnaMind start a sandbox, so whole-file analyses are off.",
} as const satisfies Record<string, string>;
