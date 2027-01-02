const normText = (s: string) =>
  s
    .replace(/^…+|…+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** True when an item already listed by name only matched its own title in text search. */
export function isNamedTitleOnly(
  namedIds: ReadonlySet<string> | undefined,
  id: string,
  excerpt: string,
  title: string,
  stripExtension = false,
): boolean {
  if (!namedIds?.has(id)) return false;
  const text = normText(excerpt);
  if (text === "") return false;
  if (normText(title) === text) return true;
  return stripExtension && normText(title.replace(/\.[a-z0-9]{1,5}$/i, "")) === text;
}
