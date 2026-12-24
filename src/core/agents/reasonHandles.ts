const HANDLE = /\[(?:cite:|:(?=[1-9]))[^\]]*\]/gu;
const RUN = `${HANDLE.source}(?:[\\s,，、;；]*${HANDLE.source})*`;
const CITED = new RegExp(`(?<!\\s)\\s*(?:[(（]\\s*${RUN}\\s*[)）]|${RUN})`, "gu");

/**
 * The reason an AI gives for its verdict, as the User reads it on the card: the handles only the AI
 * knows a Passage by become their Documents' names in brackets, and go where there is no name.
 */
export function reasonWithoutHandles(
  reason: string,
  nameOf: (handle: string) => string | null,
): string {
  const chinese = /\p{Script=Han}/u.test(reason);
  return reason
    .replace(CITED, (cited) => {
      const names = new Set((cited.match(HANDLE) ?? []).map(nameOf).filter(Boolean));
      if (names.size === 0) return "";
      const quoted = [...names].map((name) => `“${name}”`);
      return chinese ? `（${quoted.join("、")}）` : ` (${quoted.join(", ")})`;
    })
    .trim();
}
