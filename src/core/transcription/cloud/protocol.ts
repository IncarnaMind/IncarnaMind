export const QWEN_REALTIME_PATH = "/api-ws/v1/inference";
/** The socket's close code when the handshake was refused for the key. */
export const HANDSHAKE_REFUSED = 4401;
/** The socket's close code when the handshake was refused because the account has no credit. */
export const HANDSHAKE_NO_CREDIT = 4402;
/** The socket's close code when the handshake was refused for what the address asked (a 400 or 422). */
export const HANDSHAKE_BAD_REQUEST = 4400;

export const DEEPGRAM_URL = "wss://api.deepgram.com/v1/listen";
export const DEEPGRAM_MODEL = "nova-3";
export const ASSEMBLYAI_MODEL = "universal-3-6-pro";
export const GEMINI_LIVE_MODEL = "gemini-3.5-transcribe-live";
export const ELEVENLABS_MODEL = "scribe_v2_realtime";
export const SPEECHMATICS_MODEL = "enhanced";
export const GLADIA_MODEL = "solaria-1";
export const XAI_STT_MODEL = "grok-voice-transcribe-2.0";

/** The header a service reads the key from, and what comes before the key in it. */
export interface CloudAuth {
  header: string;
  prefix: string;
}

export const BEARER: CloudAuth = { header: "Authorization", prefix: "Bearer " };

/** No header at all for an empty key: a server of the User's own may take none. */
export const authHeaders = (apiKey: string, auth: CloudAuth = BEARER): Record<string, string> =>
  apiKey === "" ? {} : { [auth.header]: `${auth.prefix}${apiKey}` };
