export const messages = {
  "approvals.answer.waiting": "Waiting for your approval",
  "approvals.call.allowed": "Asked {connector} with your approval: {tool}",
  "approvals.call.denied": "Not allowed: {connector}: {tool}",
  "approvals.call.notSent": "Not sent",
  "approvals.call.waiting": "Waiting for your approval: {connector}: {tool}",
  "approvals.card.allowOnce": "Allow once",
  "approvals.card.alwaysAllow": "Always allow",
  "approvals.card.alwaysAllowHint":
    "Run {tool} without asking from now on · Reset in Settings › Approvals",
  "approvals.card.arguments": "It would send",
  "approvals.card.changes":
    "This Tool may change something in {connector}. Nothing is sent until you choose.",
  "approvals.card.deny": "Deny",
  "approvals.card.noArguments": "No arguments.",
  "approvals.card.readOnly": "{connector} says it only reads. You chose to ask every time.",
  "approvals.card.title": "{connector} wants to run {tool}",
  "approvals.policy.always": "Always allow",
  "approvals.policy.alwaysRun": "Always run",
  "approvals.policy.ask": "Ask every time",
  "approvals.policy.off": "Off",
  "approvals.settings.body": "Tools and Skills you changed from the default.",
  "approvals.settings.none": "None changed",
  "approvals.settings.revoke": "Reset",
  "approvals.settings.revokeLabel": "Reset {name} to its default",
  "approvals.settings.skillScripts": "Scripts of {skill}",
  "approvals.settings.title": "Approvals",
  "approvals.thirdParty.conversation.checkedDocument":
    "Asks first: this conversation has text from the checked document.",
  "approvals.thirdParty.conversation.imported": "Asks first: this conversation has imported text.",
  "approvals.thirdParty.conversation.outsideAgent":
    "Asks first: this conversation has text from a connected agent.",
  "approvals.thirdParty.conversation.sharedScreen":
    "This conversation contains text from a shared screen, so it asks you first.",
  "approvals.thirdParty.conversation.transcript":
    "This conversation contains text from a meeting transcript, so it asks you first.",
  "approvals.thirdParty.conversation.webPage":
    "Asks first: this conversation has text from a web page.",
  "approvals.thirdParty.mind.checkedDocument":
    "Asks first: this note has text from the checked document.",
  "approvals.thirdParty.mind.imported": "Asks first: this note has imported text.",
  "approvals.thirdParty.mind.outsideAgent":
    "Asks first: this note has text from a connected agent.",
  "approvals.thirdParty.mind.sharedScreen":
    "This note has text from a shared screen, so IncarnaMind asks you first.",
  "approvals.thirdParty.mind.transcript":
    "This note has text from a meeting transcript, so IncarnaMind asks you first.",
  "approvals.thirdParty.mind.webPage": "Asks first: this note has text from a web page.",
  "approvals.thirdParty.read.checkedDocument": "Asks first: this Answer read the checked document.",
  "approvals.thirdParty.read.imported": "Asks first: this Answer read a note with imported text.",
  "approvals.thirdParty.read.outsideAgent":
    "Asks first: this Answer read a note with text from a connected agent.",
  "approvals.thirdParty.read.sharedScreen":
    "This Answer read a shared screen, so it asks you first.",
  "approvals.thirdParty.read.transcript":
    "This Answer read what was said in a meeting, so it asks you first.",
  "approvals.thirdParty.read.webPage": "Asks first: this Answer read a web page.",
  "approvals.thirdParty.task.checkedDocument": "Asks first: this Task read the checked document.",
  "approvals.thirdParty.task.imported": "Asks first: this Task read a note with imported text.",
  "approvals.thirdParty.task.outsideAgent":
    "Asks first: this Task read a note with text from a connected agent.",
  "approvals.thirdParty.task.webPage": "Asks first: this Task read web pages.",
  "approvals.tools.always": "Always allow",
  "approvals.tools.ask": "Ask every time",
  "approvals.tools.off": "Off",
  "approvals.tools.select": "When an Answer calls {tool}",
} as const satisfies Record<string, string>;
