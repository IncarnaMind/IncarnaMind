export const messages = {
  "agents.ownCheck.checkRestWith": "Check the rest with {agent}",
  "agents.ownCheck.checkWith": "Check with {agent}",
  "agents.ownCheck.marksStay": "{why} What it checked keeps its result.",
  "agents.ownCheck.openSettings": "Open Settings",
  // The User's organization switched off its plans in Claude Code, by its own code for it (#4995).
  "agents.ownCheck.problem.org-plan-off":
    "Your organization has switched off Claude plans in {agent}. Use an API key, or ask your admin.",
  "agents.ownCheck.problem.access": "{agent} can no longer read this note, so the check stopped.",
  "agents.ownCheck.problem.access.item": "{agent} can no longer read this, so the check stopped.",
  "agents.ownCheck.problem.bad-config":
    "{agent} couldn’t start because OPENCODE_CONFIG_CONTENT isn’t valid JSON. Fix it, then try again.",
  "agents.ownCheck.problem.beyond-reach":
    "This note checks against Documents {agent} can’t read. Check its Folders in Settings.",
  "agents.ownCheck.problem.beyond-reach.item":
    "This checks against Documents {agent} can’t read. Check its Folders in Settings.",
  "agents.ownCheck.problem.billing":
    "{agent} stopped: its account can’t be billed. Check its billing, then try again.",
  "agents.ownCheck.problem.changed": "The note changed while {agent} was checking it. Try again.",
  "agents.ownCheck.problem.changed.item": "This changed while {agent} was checking it. Try again.",
  "agents.ownCheck.problem.check-unsupported":
    "This version of {agent} can’t run background checks. Ask for a check in this note’s conversation.",
  "agents.ownCheck.problem.check-unsupported.item":
    "This version of {agent} can’t run background checks. Ask it in {agent} instead.",
  "agents.ownCheck.problem.compaction":
    "The check stopped: {agent} spent ten minutes condensing its conversation. Try again.",
  "agents.ownCheck.problem.disk-full":
    "The check stopped because the disk is full. Free up space, then try again.",
  "agents.ownCheck.problem.evidence-unkept":
    "IncarnaMind couldn’t keep the evidence for part of this check. The other marks stand.",
  "agents.ownCheck.problem.evidence-unkept.many":
    "IncarnaMind couldn’t keep the evidence for {count} sentences. The other marks stand.",
  "agents.ownCheck.problem.evidence-unkept.one":
    "IncarnaMind couldn’t keep the evidence for 1 sentence. The other marks stand.",
  "agents.ownCheck.problem.failed": "{agent} stopped before it finished. Try again.",
  "agents.ownCheck.problem.git-bash":
    "Claude Code needs Git for Windows. Install it, then try again.",
  "agents.ownCheck.problem.isolation":
    "A hook or plugin your organization set stops {agent} here. Ask in {agent} instead.",
  "agents.ownCheck.problem.isolation.sealed":
    "{agent} tried an outside action and was stopped. Ask for a check in this note’s conversation.",
  "agents.ownCheck.problem.isolation.sealed.item":
    "{agent} tried an outside action and was stopped. Ask it in {agent} instead.",
  "agents.ownCheck.problem.local-mode":
    "{agent} stopped: “Keep everything on this computer” is on.",
  "agents.ownCheck.problem.managed-settings":
    "Settings here limit {agent} to note conversations. Ask for a check in this note’s conversation.",
  "agents.ownCheck.problem.managed-settings.item":
    "Settings here keep {agent} from background checks. Ask it in {agent} instead.",
  "agents.ownCheck.problem.settings-unreadable":
    "The settings of {agent} couldn’t be read, so the check didn’t start. Try again.",
  "agents.ownCheck.problem.settings-invalid":
    "{agent} can’t start with its current settings. Fix them in {agent}, then try again.",
  "agents.ownCheck.problem.missing":
    "{agent} isn’t installed on this computer. Install it or choose another AI in Settings › AI.",
  "agents.ownCheck.problem.newer-version":
    "A newer IncarnaMind wrote this note. Update to edit it.",
  "agents.ownCheck.problem.newer-version.item":
    "A newer IncarnaMind wrote this. Update to edit it.",
  "agents.ownCheck.problem.no-answer":
    "{agent} didn’t answer on this computer, so the check didn’t start. Try again.",
  "agents.ownCheck.problem.no-new-results":
    "{agent} gave no new result for 15 minutes, so the check stopped. Try again.",
  "agents.ownCheck.problem.no-marks":
    "{agent} finished without marking this note. Try again, or ask it in {agent}.",
  "agents.ownCheck.problem.no-marks.item":
    "{agent} finished without marking anything. Try again, or ask it in {agent}.",
  "agents.ownCheck.problem.offline":
    "{agent} couldn’t reach its AI service. Check your internet connection or sign in to this network.",
  "agents.ownCheck.problem.safety":
    "The safety rules of {agent} stopped it from checking this text. Another AI may check it.",
  "agents.ownCheck.problem.certificate":
    "Your network checks secure connections, and {agent} won’t accept its certificate. Ask your IT team.",
  // A check run on Codex stopped by its watch, or ended by its service with no category (#3639).
  "agents.ownCheck.problem.outside":
    "{agent} asked to act outside this check and was stopped. Open the check in {agent}.",
  "agents.ownCheck.problem.partly-checked":
    "Part of this check didn’t finish. The other marks stand. Try again.",
  "agents.ownCheck.problem.partly-checked.many":
    "{count} sentences weren’t checked. The other marks stand. Try again.",
  "agents.ownCheck.problem.partly-checked.one":
    "1 sentence wasn’t checked. The other marks stand. Try again.",
  "agents.ownCheck.problem.plan-limit":
    "{agent} stopped: your Claude plan or API key has reached its limit. Try again later.",
  "agents.ownCheck.problem.plan-limit.plan": "Your {plan} plan has reached its limit.",
  "agents.ownCheck.problem.plan-limit.other":
    "{agent} stopped: your {agent} plan or API key has reached its limit. Try again later.",
  "agents.ownCheck.quiet": "No answer from {agent} for a minute",
  "agents.ownCheck.unreached": "{agent} can’t reach its AI service. Trying again…",
  "agents.ownCheck.resetsAt": "{why} It resets at {time}.",
  "agents.ownCheck.resetsOn": "{why} It resets {time}.",
  "agents.ownCheck.said": "{agent} said: {words}",
  "agents.ownCheck.problem.reading": "The Documents are still being read. Check again in a minute.",
  "agents.ownCheck.problem.refused":
    "This check stopped because the same report couldn’t be accepted. Try again.",
  "agents.ownCheck.problem.service":
    "{agent} stopped before finishing. Check your sign-in and usage in {agent}.",
  "agents.ownCheck.problem.service.apiKey":
    "{agent} stopped before finishing. Ask for a check in this note’s conversation, or try again.",
  "agents.ownCheck.problem.service.apiKey.item":
    "{agent} stopped before finishing. Ask it in {agent}, or try again.",
  "agents.ownCheck.problem.signed-out": "{agent} isn’t signed in on this computer.",
  "agents.ownCheck.problem.signed-out.apiKey":
    "{agent} has no API key for background checks here. Ask for a check in this note’s conversation.",
  "agents.ownCheck.problem.signed-out.apiKey.item":
    "{agent} has no API key for background checks here. Ask it in {agent} instead.",
  "agents.ownCheck.problem.signed-out.other":
    "{agent} isn’t signed in on this computer. Sign in to {agent}, then Check again.",
  "agents.ownCheck.problem.stalled": "{agent} stopped answering, so the check stopped. Try again.",
  "agents.ownCheck.problem.taken-back":
    "{agent} stopped: running it in the background was turned off in Settings › Privacy.",
  "agents.ownCheck.problem.timeout":
    "{agent} took longer than 15 minutes, so the check stopped. Try again.",
  // A check that kept more than a run may, or one that stopped after some of its marks landed (#3955).
  "agents.ownCheck.problem.too-much":
    "{agent} wrote more than IncarnaMind keeps for one check, so the check stopped. Try again.",
  "agents.ownCheck.problem.too-old":
    "{agent} {found} is too old: update to {lowest} or later, then Check again.",
  "agents.ownCheck.problem.tools-unavailable":
    "{agent} couldn’t connect to IncarnaMind’s tools, so nothing was checked. Try again.",
  "agents.ownCheck.problem.unavailable":
    "Couldn’t reach your AI to run this check. Connect it in Settings and try again.",
  "agents.ownCheck.problem.unreachable": "{agent} can’t be reached right now.",
  "agents.ownCheck.problem.unreadable":
    "{agent} stopped before finishing. Open the check in {agent}.",
} as const satisfies Record<string, string>;
