export const messages = {
  "agents.request.fromUnknown":
    "That request continuation isn’t available: call read_request without requestId or from for a pending request.",
  "agents.request.left":
    "Not the whole request: {count} characters remain. Call read_request with requestId “{requestId}” and from {from} to read the rest.",
  "agents.request.none":
    "No request from the User is waiting in IncarnaMind: each is read once. Go by what they wrote.",
  "agents.request.scopeMore":
    "call read_request with requestId “{requestId}” and from {from} to read the rest",
} as const satisfies Record<string, string>;
