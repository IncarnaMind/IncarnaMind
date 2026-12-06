export const messages = {
  "error.connector.authChoice": "Choose an API key or an OAuth app.",
  "error.connector.changeKeyInstead": "Change this Connector’s key instead.",
  "error.connector.clientIdInvalid": "That client ID isn’t valid.",
  "error.connector.clientIdMissing": "Enter the client ID.",
  "error.connector.clientSecretInvalid": "That client secret isn’t valid.",
  "error.connector.commandInvalid": "That command isn’t valid.",
  "error.connector.commandMissing": "Enter the command that starts the Connector.",
  "error.connector.envNameInvalid": "“{name}” isn’t a valid environment variable name.",
  "error.connector.envValueInvalid": "The value of {name} isn’t valid.",
  "error.connector.headersInvalid": "Each header name must be unique, and its value on one line.",
  "error.connector.jsonInvalid": "That isn’t valid JSON. Check the configuration and try again.",
  "error.connector.keyChangeCancelled":
    "The Connector stopped before the key was saved. Try again.",
  "error.connector.localMode": "Connector paused: “Keep everything on this computer” is on.",
  "error.connector.nameEmpty": "A Connector’s name can’t be empty.",
  "error.connector.nameTaken": "A Connector named “{name}” already exists.",
  "error.connector.nameTooLong": "A Connector’s name can’t be longer than {max} characters.",
  "error.connector.noServers": "No MCP servers found: expected an “mcpServers” object.",
  "error.connector.notFound": "That Connector doesn’t exist.",

  "error.connector.notInDirectory": "That Connector isn’t in the directory.",
  "error.connector.off": "Turn the Connector on first.",
  "error.connector.urlCredentials":
    "Leave the login out of the URL: you sign in through the browser.",
  "error.connector.urlInsecure":
    "A remote Connector’s URL must start with https:// (http:// only on this computer).",
  "error.connector.urlInvalid": "“{url}” isn’t a valid URL.",
  "error.connector.urlMissing": "Enter the server’s URL.",
  "error.connector.urlTooLong": "That URL is too long.",
} as const satisfies Record<string, string>;
