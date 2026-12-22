// biome-ignore lint/suspicious/noControlCharactersInRegex: XML does not allow these characters.
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const escapeXml = (text: string): string =>
  text.replace(/[&<>"]/g, (char) =>
    char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : "&quot;",
  );

/** The text as a Word file can hold it: without the characters XML does not allow. */
export const textForWord = (text: string): string => text.replace(NOT_XML, "");

export const escapeXmlForWord = (text: string): string => escapeXml(textForWord(text));
