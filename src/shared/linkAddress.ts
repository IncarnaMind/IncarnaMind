const MAIL_ADDRESS = /^[^\s@,;:?&<>()[\]\\"%]+@[^\s@,;:?&<>()[\]\\"%/]+$/u;

/**
 * The e-mail addresses a `mailto:` link names, without the subject, text, copies or attachment it
 * asks for; null when it names none.
 */
export function mailAddressOf(url: string): string | null {
  const parsed = URL.parse(url);
  if (parsed?.protocol !== "mailto:") return null;
  let named: string;
  try {
    named = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  const addresses = named.split(",").map((each) => each.trim());
  return addresses.every((each) => MAIL_ADDRESS.test(each)) ? addresses.join(",") : null;
}

/** Where a web or e-mail link goes, to read before it is pressed; null for any other link. */
export function shownAddress(url: string): string | null {
  const parsed = URL.parse(url);
  if (parsed?.protocol === "mailto:") return mailAddressOf(url);
  if (parsed?.protocol !== "https:" && parsed?.protocol !== "http:") return null;
  // What stands before an @ is a name, and can look like the website.
  parsed.username = "";
  parsed.password = "";
  return parsed.href;
}
