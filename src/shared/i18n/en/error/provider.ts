export const messages = {
  "error.provider.embeddingLocalMode":
    "Cloud models unavailable: “Keep everything on this computer” is on.",
  "error.provider.embeddingModelMissing": "Enter a search model name.",
  "error.provider.embeddingsOff": "Search by meaning is off: turn it on in Settings › AI.",
  "error.provider.fieldInvalid": "“{value}” can’t be used in this provider’s address.",
  "error.provider.fieldMissing": "This provider’s address needs a value. Fill it in first.",
  "error.provider.keyCharacter":
    "This key has a character keys don’t use ({character}). Paste it again.",
  "error.provider.keyMissing": "Enter an API key for {provider}.",
  "error.provider.modelMissing": "Enter a model name.",
  "error.provider.notePicksRequest": "That isn’t a list of notes’ models IncarnaMind can read.",
  "error.provider.ollamaCantOpen":
    "This computer can’t open Ollama from here. Get it from ollama.com.",
  "error.provider.ollamaCloud": "{model} runs on ollama.com, not here. Choose a local model.",
  "error.provider.ollamaNotRunning": "Ollama isn’t running on this computer.",
  "error.provider.openrouterCapabilities":
    "OpenRouter couldn’t confirm a service that supports this request’s Tools and reply format. Try again or choose another model.",
  "error.provider.removed": "This provider was removed.",
  "error.provider.rerankLocalMode":
    "Cloud models unavailable: “Keep everything on this computer” is on.",
  "error.provider.rerankModelMissing": "Enter a model name for ordering results.",
  "error.provider.unknown": "IncarnaMind doesn’t know the provider “{provider}”.",
  "error.provider.urlExtras":
    "The server URL can’t contain a user name, password, query or fragment. Use the key field.",
  "error.provider.urlInvalid": "“{url}” isn’t a valid server URL.",
  "error.provider.urlMissing": "Enter the server’s URL.",
  "error.provider.urlScheme": "The server URL must start with http:// or https://.",
} as const satisfies Record<string, string>;
