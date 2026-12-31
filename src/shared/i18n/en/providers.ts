export const messages = {
  "providers.choice.local": "Stays on this computer",
  "providers.form.apiKey": "API key",
  "providers.form.apiKeyOptional": "API key (optional)",
  "providers.form.apiKeySaved": "A key is saved. Leave this empty to keep it.",
  "providers.form.apiKeyUnreadable": "The saved key can’t be read. Enter it again.",
  "providers.form.badKey": "This key isn’t valid for {provider}. Check it on {site}.",
  "providers.form.badKeyAt": "{region}: {host} refused this key. Check it on {site}.",
  "providers.form.baseUrl": "Server URL",
  "providers.form.baseUrlHint":
    "For example https://api.deepseek.com/v1 or http://localhost:1234/v1",
  "providers.form.checking": "Checking the key…",
  "providers.form.dataUse": "{summary}",
  "providers.form.dataUseLink": "Data use",
  "providers.form.details": "Details",
  "providers.form.keyAnyway": "Use it for {provider} anyway",
  "providers.form.keyIs": "This is {service}’s key",
  "providers.form.keyNot": "This isn’t {provider}’s key: its keys start with {prefixes}.",
  "providers.form.keyNot.pick": "Choose the service it belongs to.",
  "providers.form.keyPage": "Open {provider}’s key page",
  "providers.form.keyRefused": "{provider} refused this key ({when}).",
  "providers.form.keyRefusedNow": "{provider} refused this key.",
  "providers.form.needsField": "Fill in {field} first.",
  "providers.form.needsKey": "Paste the key first.",
  "providers.form.pricing": "Pricing",
  "providers.form.region": "Region",
  "providers.form.saving": "Saving…",
  "providers.form.sendTo": "Send it to {region}",
  "providers.form.sendTo.aria": "Send it to {region} ({host})",
  "providers.form.test": "Test connection",
  "providers.form.testing": "Testing…",
  "providers.form.title": "Paste your {provider} key",
  "providers.form.title.server": "Connect an OpenAI-compatible server",
  "providers.form.useKey": "Use this key",
  "providers.form.whereKey": "Where do I find it?",
  "providers.key.notChecked": "Saved, not checked: nothing was sent to {provider}.",
  "providers.kind.anthropic": "Anthropic",
  "providers.kind.chatgpt": "ChatGPT plan",

  "providers.kind.claude-account": "Claude account",
  "providers.kind.copilot": "GitHub Copilot plan",
  "providers.kind.deepseek": "DeepSeek",
  "providers.kind.glm": "GLM (Zhipu / Z.ai)",
  "providers.kind.google": "Google",
  "providers.kind.kimi": "Kimi (Moonshot AI)",
  "providers.kind.mistral": "Mistral",
  "providers.kind.ollama": "Ollama",

  "providers.kind.openai": "OpenAI",
  "providers.kind.openai-compatible": "OpenAI-compatible server",
  "providers.kind.openrouter": "OpenRouter",
  "providers.kind.qwen": "Qwen (Alibaba Cloud Model Studio)",
  "providers.kind.short.deepseek": "DeepSeek",
  "providers.kind.short.kimi": "Kimi",
  "providers.kind.short.qwen": "Qwen",
  "providers.kind.siliconflow": "SiliconFlow",
  "providers.kind.xai": "xAI",

  "providers.ollama.get": "Get Ollama",
  "providers.ollama.pulling": "Downloading {model} (3.3 GB)… This can take a while.",
  "providers.ollama.use": "Use local models ({model}, 3.3 GB)",
  "providers.readiness.api-key-unreadable":
    "The saved API key for {service} on this device can’t be read. Enter it again.",
  "providers.readiness.consent-declined": "AI is off: you chose not to send to {service}.",
  "providers.readiness.local-mode":
    "Not sent to {service}: “Keep everything on this computer” is on.",
  "providers.readiness.missing-api-key":
    "No API key for {service} on this device. Add it in Settings.",

  "providers.readiness.no-provider": "Asking needs your AI",
  "providers.readiness.setUp": "Set up",
  "providers.region.cn": "China",
  "providers.region.intl": "International",
  "providers.secrets.plainText.accept":
    "Store keys without a keyring anyway. Anyone who can read my files could read them.",
  "providers.secrets.plainText.body":
    "No keyring is running: keys would be saved as plain text. Start GNOME Keyring or KWallet, then restart IncarnaMind.",

  "providers.secrets.plainText.title": "No keyring is running",
  "providers.secrets.readFailed": "Couldn’t check key storage",
  "providers.secrets.unavailable":
    "This system can’t encrypt API keys, so they can’t be saved. Use Ollama or a server that needs no key.",
  "providers.sends.chat":
    "for call help, meeting notes and meeting briefs: the meeting note’s text, earlier call-help replies, matching passages with their Document names and pages, the names, Folders and Tags of up to 50 searchable Documents, a Meeting’s Transcript, and, while you share a window, the text of up to three of its screens and, for a visual question, one frame of it",
  "providers.sends.checks":
    "each sentence you check, with its paragraph, the lines of the note above it that say what it is about (the headings it is under and its section so far, up to about 2,000 characters, never text you excluded), the first words of the clauses, sections or tables of the same text it names (five at most, up to about 150 characters each, never text you excluded) and its figures, and for a worked-out figure, how it was worked out: its label, formula and inputs with their quotes and Document names (for a workbook’s figure, the cells and formulas it was worked out through), or an Analysis’s label and unit, the columns and rows it read and the heading above it; the passages it’s checked against with their Document names, pages or locations and which of a workbook’s rows hold values its formulas worked out; for a figure a check you start works out again over a sheet or a CSV file, the capped report of the code that worked it out (the file’s name and size, the figures and table rows it gave, what it printed, its warnings and errors); for a sentence about your Library itself, which a check you start, or the one on what your own AI writes, counts on this computer from IncarnaMind’s own lists, only the numbers its code gives, never the lists; every sentence of a note or file you check whole, to find its claims, and with each claim how the note or file begins and ends (up to about 400 characters, never text you excluded); the claims of a document you verify, once more with their numbers and pages, to write what it concludes; the heading above a sentence your own AI wrote; and after a new version of a Document, the cited sentences of the notes in its Folder, without how their figures were worked out",
  "providers.sends.edits":
    "the text you ask Edit with AI to change, the paragraphs it is in and, when the change rewrites or removes cited text, that Citation’s quote",
  "providers.sends.suggestions":
    "the paragraph you pause on and up to 8 matching passages, each with its Document name and location, for writing suggestions",
  "providers.sendsLine":
    "What you check, edit or ask in a call, with the notes and the parts of your Documents it needs, goes to {provider}.",
  "providers.settings.cancel": "Cancel",
  "providers.settings.cloud": "cloud, on ollama.com",
  "providers.settings.local": "on this computer",
  "providers.settings.remove": "Remove",

  "providers.setup.later": "Set up later",
  "providers.test.api-key-unreadable": "The saved key can’t be read. Enter it again.",
  "providers.test.auth": "The key was refused. Check that it is correct and still active.",
  "providers.test.consent-declined":
    "Nothing was sent, because you chose not to send data to this service.",
  "providers.test.consent-revoked": "Not sent: you turned off sending to this service.",
  "providers.test.cost-cap":
    "Nothing sent: this month’s spending cap is reached. Change it in Settings → AI.",
  "providers.test.cut-short": "The model’s reply reached its length limit and was cut short.",
  "providers.test.data-retention":
    "The key works, but your organization disallows 30-day retention for {model}. Choose another model.",
  "providers.test.local-mode": "Not sent: “Keep everything on this computer” is on.",
  "providers.test.model": "The provider doesn’t know this model. Check its name.",
  "providers.test.network": "Couldn’t reach the server. Check its URL and your connection.",
  "providers.test.no-answer": "The model sent no reply.",

  "providers.test.ok": "Connected: the provider answered.",
  "providers.test.ollama-not-running":
    "Ollama isn’t running on this computer. Open it, then test again.",
  "providers.test.out-of-credit": "The provider says the credit balance is too low.",
  "providers.test.provider": "The provider returned an error.",
  "providers.test.rate-limit": "The provider is limiting requests for this key. Try again shortly.",
  "providers.test.refused": "The provider refused the request.",
  "providers.test.region": "The provider doesn’t accept requests from your region.",
  "providers.test.too-long": "The model’s context window is too small for even a short request.",
  "providers.test.unknown": "The test didn’t work.",
} as const satisfies Record<string, string>;
