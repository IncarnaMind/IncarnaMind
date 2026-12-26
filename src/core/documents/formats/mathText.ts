/**
 * An Office equation (OMML) as one line of text: "2^22 = 4", "(a + b)/c", "√(x)". A deck's text
 * boxes hold equations between their words (#5099); without the marks for a power or a fraction
 * the digits would run together into another figure.
 */
import { child, elements, local, textOf, type XmlElement } from "./xml";

/** The slanted, bold and double-struck letters equations are set in, as the plain ones. */
const MATH_LETTERS = /[\u{1d400}-\u{1d7ff}]/gu;

const SINGLE = /^(?:\p{L}|[\d.,]+|\([^()]*\))$/u;
const grouped = (text: string): string => (SINGLE.test(text) ? text : `(${text})`);

/** What a power is set on whole: "(1/2)^2", where "km^2" and "-2^2" raise only the last letter or number. */
const RAISED_WHOLE = new Set(["f", "rad", "sSup", "sSubSup"]);

const SCRIPTS = new Set(["sSup", "sSub", "sSubSup", "limLow", "limUpp"]);

/** What hides a run inside an equation (./wordHidden): its words go into `hidden`, not the text. */
export interface MathTextOptions {
  hides?: (rPr: XmlElement | undefined) => boolean;
  hidden?: string[];
}

/** The parts of a line of an equation, a raised or lowered one kept apart from the letter after it. */
const joined = (element: XmlElement, options?: MathTextOptions): { line: string; last: string } =>
  elements(element).reduce(
    ({ line }, part, at, all) => {
      const text = mathText(part, options);
      const scripted = SCRIPTS.has(local(all[at - 1]?.name ?? ""));
      const apart = scripted && /[\p{L}\p{N}]$/u.test(line) && /^[\p{L}\p{N}]/u.test(text);
      return { line: apart ? `${line} ${text}` : line + text, last: text };
    },
    { line: "", last: "" },
  );

export function mathText(element: XmlElement, options?: MathTextOptions): string {
  const part = (name: string) => {
    const found = child(element, name);
    return found ? mathText(found, options).trim() : "";
  };
  const parts = (of: XmlElement, name: string) =>
    elements(of)
      .filter((each) => local(each.name) === name)
      .map((each) => mathText(each, options).trim());
  const property = (properties: string, name: string, usual: string) => {
    const found = child(child(element, properties) ?? element, name);
    return found ? (found.attrs["m:val"] ?? "") : usual;
  };
  const base = () => {
    const set = child(element, "e");
    if (!set) return "";
    const { line, last } = joined(set, options);
    const text = line.trim();
    const whole = last.trim();
    if (!whole || !RAISED_WHOLE.has(local(elements(set).at(-1)?.name ?? ""))) return text;
    return `${text.slice(0, text.length - whole.length)}(${whole})`;
  };
  const raised = (text: string) => (text ? `^${grouped(text)}` : "");
  const lowered = (text: string) => (text ? `_${grouped(text)}` : "");

  const name = local(element.name);
  if (/Pr$/u.test(name)) return "";
  switch (name) {
    case "del":
    case "moveFrom":
      return "";
    case "r": {
      if (options?.hides?.(child(element, "w:rPr"))) {
        const words = mathText(element);
        if (words.trim()) options.hidden?.push(words);
        return "";
      }
      return joined(element, options).line;
    }
    case "t":
      return textOf(element).replace(MATH_LETTERS, (letter) => letter.normalize("NFKC"));
    case "sSup":
      return `${base()}${raised(part("sup"))}`;
    case "sSub":
      return `${base()}${lowered(part("sub"))}`;
    case "sSubSup":
      return `${base()}${lowered(part("sub"))}${raised(part("sup"))}`;
    case "sPre":
      return `${lowered(part("sub"))}${raised(part("sup"))}${part("e")}`;
    case "limLow":
      return `${part("e")}${lowered(part("lim"))}`;
    case "limUpp":
      return `${part("e")}${raised(part("lim"))}`;
    case "f": {
      const num = part("num");
      const den = part("den");
      return !num && !den ? "" : `${grouped(num)}/${grouped(den)}`;
    }
    case "rad": {
      const deg = part("deg");
      const body = part("e");
      return !deg && !body ? "" : `${raised(deg)}√${grouped(body)}`;
    }
    case "nary": {
      const sub = part("sub");
      const sup = part("sup");
      const body = part("e");
      return !sub && !sup && !body
        ? ""
        : `${property("m:naryPr", "m:chr", "∫")}${lowered(sub)}${raised(sup)} ${body}`;
    }
    case "func": {
      const fn = part("fName");
      const body = part("e");
      return !fn && !body ? "" : `${fn} ${body}`;
    }
    case "acc": {
      const body = part("e");
      return body ? `${grouped(body)}${property("m:accPr", "m:chr", "\u0302")}` : "";
    }
    case "bar": {
      const body = part("e");
      return body
        ? `${grouped(body)}${property("m:barPr", "m:pos", "bot") === "top" ? "\u0305" : "\u0332"}`
        : "";
    }
    case "d": {
      const items = parts(element, "e");
      return items.some(Boolean)
        ? `${property("m:dPr", "m:begChr", "(")}${items.join(
            property("m:dPr", "m:sepChr", "|"),
          )}${property("m:dPr", "m:endChr", ")")}`
        : "";
    }
    case "m": {
      const rows = elements(element)
        .filter((each) => local(each.name) === "mr")
        .map((row) => parts(row, "e"));
      return rows.some((row) => row.some(Boolean))
        ? rows.map((row) => row.join(", ")).join("; ")
        : "";
    }
    case "eqArr": {
      const items = parts(element, "e");
      // Its "&" only align the lines.
      return items.some(Boolean) ? items.join("; ").replaceAll("&", "") : "";
    }
    default:
      return joined(element, options).line;
  }
}
