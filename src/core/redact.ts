export const REDACTED = "[redacted]";

export const MAX_MESSAGE_LENGTH = 300;

/** A shorter secret isn't taken out: it would clip ordinary words. */
const MIN_SECRET_LENGTH = 6;

/** Quoted text, in the quote marks of English and Chinese. Single quotes only when not an apostrophe. */
const QUOTED = [
  /"(?:[^"\\\n]|\\.)*"/gu,
  /`[^`\n]*`/gu,
  /(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gu,
  /“[^”\n]*”/gu,
  /‘[^’\n]*’/gu,
  /„[^“”\n]*[“”]/gu,
  /「[^」\n]*」/gu,
  /『[^』\n]*』/gu,
  /《[^》\n]*》/gu,
  /«[^»\n]*»/gu,
];
/**
 * A quote mark still open once the pairs are gone: its text runs past the first line, or has an
 * apostrophe inside (Ollama's raw='Acme's …'). All that follows it is cut.
 */
const OPEN_QUOTE = /(?:["`“‘„「『《«]|(?<![\p{L}\p{N}])').*$/u;
/** Keys, tokens and hashes: long runs of letters and digits with both in them. */
const SECRET_LIKE =
  /(?<![\p{L}\p{N}_-])(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{24,}(?![\p{L}\p{N}_-])/gu;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const CREDENTIAL =
  /(?<![\w-])(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|(?:im_|gh[pousr]_|github_pat_|xox[baprs]-|AIza)[A-Za-z0-9_-]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|(?:AKIA|ASIA)[A-Z\d]{16})(?![\w-])/g;
const AUTH_VALUE = /(\b(?:bearer|authorization\s*[:=]\s*basic)\s+)[A-Za-z\d+./_=-]{4,}/gi;
const URL_CREDENTIAL = /(\b[a-z][\w+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi;
const NAMED_SECRET =
  /(\b(?:[\w-]*[_-])?(?:(?:api|access|private|secret)[_-]?key|(?:access[_-]?|auth[_-]?|refresh[_-]?|session[_-]?|id[_-]?)?token|password|passwd|jwt|client[_-]?secret|authorization|cookie)(?:\\?["'])?\s*[:=]\s*)(?:\$?"(?:[^"\\\r\n]|\\.)*"|\$?'(?:[^'\\\r\n]|\\.)*'|\x60[^\x60\r\n]*\x60|\\?"[^\r\n"]*\\?"|(?:\\[^\r\n]|[^\\,;&\s}\]"'])+)/gi;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;

export function redactSecrets(value: string, secrets: readonly string[] = []): string {
  if (value.length < MIN_SECRET_LENGTH) return value;
  let result =
    value.length >= 10 && /bearer|authorization/i.test(value)
      ? value.replace(AUTH_VALUE, "$1[redacted]")
      : value;
  if (secrets.length > 0) {
    const known = secrets.filter((secret) => secret.length >= MIN_SECRET_LENGTH);
    for (const secret of known.toSorted((a, b) => b.length - a.length)) {
      if (result.includes(secret)) result = result.split(secret).join(REDACTED);
    }
  }
  if (result.includes("PRIVATE KEY")) result = result.replace(PRIVATE_KEY, REDACTED);
  if (result.includes("://") && result.includes("@")) {
    result = result.replace(URL_CREDENTIAL, "$1[redacted]@");
  }
  if (result.includes(":") || result.includes("=")) {
    result = result.replace(NAMED_SECRET, (match, label: string) => {
      const secret = match.slice(label.length);
      const quote = /^(?:[$\\]?["']|\x60)/.exec(secret)?.[0];
      return label + (quote ? quote + REDACTED + quote.replace(/^\$/, "") : REDACTED);
    });
  }
  if (result.length >= 8) result = result.replace(CREDENTIAL, REDACTED);
  if (result.length >= 24) {
    result = result.replace(SECRET_LIKE, (match) => (UUID.test(match) ? match : REDACTED));
  }
  return result;
}

/**
 * What a log or a crash report keeps of a message that can quote anything (a provider's, an
 * error's): its first line, without anything quoted or anything like a key or a hash, shortened.
 * Errors quote the text they fail on, which may be Document text, Mind content, a Question or an Answer.
 * `secrets` are values the run has handled (API keys): they go wherever they appear, however short
 * or plain, which the shape of a key can't promise.
 */
export function redactMessage(message: string, secrets: readonly string[] = []): string {
  let result = redactSecrets(message.split(/\r?\n/, 1)[0] ?? "", secrets).replace(
    SECRET_LIKE,
    REDACTED,
  );
  for (const quoted of QUOTED) result = result.replace(quoted, REDACTED);
  result = result.replace(OPEN_QUOTE, REDACTED);
  return result.length > MAX_MESSAGE_LENGTH
    ? `${result.slice(0, MAX_MESSAGE_LENGTH - 1)}…`
    : result;
}
