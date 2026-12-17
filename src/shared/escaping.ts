// biome-ignore lint/suspicious/noControlCharactersInRegex: XML does not allow these characters.
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const escapeXml = (text: string): string =>
  text.replace(/[&<>"]/g, (char) =>
    char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : "&quot;",
  );

export const escapeXmlForWord = (text: string): string => escapeXml(text.replace(NOT_XML, ""));
