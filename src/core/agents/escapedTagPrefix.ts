/**
 * Prefix check for streaming backslash-escaped citation tags (`\[cite:…]`, `\[:…]`, #4392):
 * holds back an escaped opener while the incoming characters can still finish as a complete,
 * well-formed tag, and releases immediately once they cannot so unclosed prose stays intact.
 */

const MAX_TAG_PREFIX_LENGTH = 600;
const ESCAPED_MINTED = /^[a-z0-9]{1,8}$/;
const ESCAPED_LEGACY_FULL =
  /^[a-z2-9]{5,6}\.[1-9]\d{0,4}(?:[ \t]*[-–—][ \t]*(?:[a-z2-9]{5,6}\.)?[1-9]\d{0,4})?$/;
const ESCAPED_LEGACY_SHORT = /^\.?[1-9]\d{0,4}(?:[ \t]*[-–—][ \t]*\.?[1-9]\d{0,4})?$/;
const ESCAPED_LEGACY_FIRST_TAIL =
  /^[a-z2-9]{1,6}(?:\.(?:\d{0,5}(?:[ \t]*[-–—][ \t]*(?:[a-z2-9]{1,6}\.?)?\d{0,5})?)?)?[ \t]*$/;
const ESCAPED_LEGACY_NEXT_TAIL =
  /^[ \t]*(?:[a-z2-9]{1,6}(?:\.(?:\d{0,5}(?:[ \t]*[-–—][ \t]*(?:[a-z2-9]{1,6}\.?)?\d{0,5})?)?)?|\.\d{0,5}(?:[ \t]*[-–—][ \t]*\.?\d{0,5})?)?[ \t]*$/;
const ESCAPED_SHORT_FULL = /^[1-9]\d{0,8}\.[1-9]\d{0,4}[a-z]{2}$/;
const ESCAPED_SHORT_ITEM = /^(?:[1-9]\d{0,8}\.|\.)[1-9]\d{0,4}[a-z]{2}$/;
const ESCAPED_SHORT_FIRST_TAIL = /^[1-9]\d{0,8}(?:\.(?:[1-9]\d{0,4}(?:[a-z]{1,2}[ \t]*)?)?)?$/;
const ESCAPED_SHORT_NEXT_TAIL =
  /^[ \t]*(?:[1-9]\d{0,8}(?:\.(?:[1-9]\d{0,4}(?:[a-z]{1,2}[ \t]*)?)?)?|\.(?:[1-9]\d{0,4}(?:[a-z]{1,2}[ \t]*)?)?)?$/;
const ESCAPED_QUOTE = /^[^\s[\]:：|｜]+(?:[:：|｜][^\n]*)?$/;

export function isIncompleteEscapedTagPrefix(tail: string): boolean {
  if (tail === "[" || tail === "[:" || "[cite:".startsWith(tail)) return true;
  if (tail.length > MAX_TAG_PREFIX_LENGTH) return false;
  const body = tail.startsWith("[cite:")
    ? tail.slice(6)
    : tail.startsWith("[:")
      ? tail.slice(2)
      : null;
  if (body === null) return false;
  if (body === "") return true;
  const core = body.endsWith("\\") ? body.slice(0, -1) : body;
  const parts = core.split(/[,，、;；]/);
  const last = parts.pop() ?? "";
  if (tail.startsWith("[:")) {
    return (
      parts.every((part, idx) =>
        (idx === 0 ? ESCAPED_SHORT_FULL : ESCAPED_SHORT_ITEM).test(part.trim()),
      ) && (parts.length === 0 ? ESCAPED_SHORT_FIRST_TAIL : ESCAPED_SHORT_NEXT_TAIL).test(last)
    );
  }
  if (ESCAPED_MINTED.test(core) || ESCAPED_QUOTE.test(core)) return true;
  return (
    parts.every((part, idx) =>
      (idx === 0 ? ESCAPED_LEGACY_FULL : ESCAPED_LEGACY_SHORT).test(part.trim()),
    ) && (parts.length === 0 ? ESCAPED_LEGACY_FIRST_TAIL : ESCAPED_LEGACY_NEXT_TAIL).test(last)
  );
}
