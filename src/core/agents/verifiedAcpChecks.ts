import {
  isNoteConversationClient,
  isSealedCheckClient,
  type NoteConversationClientId,
} from "./clientDefinitions";

/**
 * Named ACP-only Note-conversation programs whose sealed-Check tool-prevention seal has been
 * verified on the real binary (#4213, #4335). Adding a program here enables parallel sealed
 * whole-Note Checks for it; unlisted ACP programs stay on the single-request conversation path.
 */
export const VERIFIED_ACP_CHECK_CLIENTS: readonly NoteConversationClientId[] = [];

/**
 * Whether `client` is a named ACP-only Note-conversation program in `verified` whose launch flags
 * and tool-prevention seal IncarnaMind controls for parallel whole-Note Checks (#4213, #4335).
 * Excludes `custom-acp`, whose user-supplied command may carry arbitrary permission-bypass flags.
 */
export const isAcpCheckClient = (
  c: string | null | undefined,
  verified: readonly NoteConversationClientId[] = VERIFIED_ACP_CHECK_CLIENTS,
): c is NoteConversationClientId =>
  isNoteConversationClient(c) &&
  !isSealedCheckClient(c) &&
  c !== "custom-acp" &&
  verified.includes(c);
