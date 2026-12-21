/**
 * Normalisation rules for structural OMML equivalence (`./ommlCompare`, #1037).
 * Every difference dropped before comparison is listed in this file:
 * - Run splits (adjacent runs with identical normalised properties merge)
 * - `m:ctrlPr` and empty `*Pr` containers
 * - Font, size, language and proofing marks inside `w:rPr` (`IGNORED_W_RPR`); colour, strike,
 *   underline, highlight, shading, hidden text and `w:rPrChange` stay and fail comparison
 * - Properties that explicitly state their OOXML default (`ELEMENT_SPECS`)
 * - Equivalent math character encodings (`CHAR_EQUIV`, `ACCENT_EQUIV`, `DELIM_EQUIV`)
 */
import { elements, type XmlElement } from "./xml";

export type NormNode =
  | { kind: "run"; props: string; text: string }
  | { kind: "el"; name: string; props: string; children: NormNode[] };

export interface ElementSpec {
  parts: readonly string[];
  defaults: Readonly<Record<string, string>>;
}

export const elNode = (name: string, props: string, children: NormNode[]): NormNode => ({
  kind: "el",
  name,
  props,
  children,
});

export const IGNORED_W_RPR = new Set(["w:rFonts", "w:sz", "w:szCs", "w:lang", "w:noProof"]);
export const ACCENT_EQUIV: Readonly<Record<string, string>> = {
  "^": "\u0302",
  "\u02C6": "\u0302",
  "~": "\u0303",
  "\u02DC": "\u0303",
  "\u00AF": "\u0304",
  "\u02D9": "\u0307",
  "\u00A8": "\u0308",
};
export const DELIM_EQUIV: Readonly<Record<string, string>> = { "∣": "|", "〈": "⟨", "〉": "⟩" };
export const CHAR_EQUIV: Readonly<Record<string, string>> = {
  "−": "-",
  "∣": "|",
  "⋅": "·",
  "′": "'",
  "″": "''",
  "〈": "⟨",
  "〉": "⟩",
  "\u00A0": " ",
  "\u2061": "",
  "\u2062": "",
  "\u2063": "",
  "\u2064": "",
};

export const ELEMENT_SPECS: Readonly<Record<string, ElementSpec>> = {
  "m:f": { parts: ["m:num", "m:den"], defaults: { "m:type": "bar" } },
  "m:sSup": { parts: ["m:e", "m:sup"], defaults: {} },
  "m:sSub": { parts: ["m:e", "m:sub"], defaults: {} },
  "m:sSubSup": { parts: ["m:e", "m:sub", "m:sup"], defaults: {} },
  "m:sPre": { parts: ["m:sub", "m:sup", "m:e"], defaults: {} },
  "m:bar": { parts: ["m:e"], defaults: { "m:pos": "bot" } },
  "m:limLow": { parts: ["m:e", "m:lim"], defaults: {} },
  "m:limUpp": { parts: ["m:e", "m:lim"], defaults: {} },
  "m:groupChr": { parts: ["m:e"], defaults: { "m:chr": "⏟", "m:pos": "bot", "m:vertJc": "top" } },
  "m:borderBox": {
    parts: ["m:e"],
    defaults: {
      "m:hideTop": "0",
      "m:hideBot": "0",
      "m:hideLeft": "0",
      "m:hideRight": "0",
      "m:strikeH": "0",
      "m:strikeV": "0",
      "m:strikeBLTR": "0",
      "m:strikeTLBR": "0",
    },
  },
  "m:phant": {
    parts: ["m:e"],
    defaults: {
      "m:show": "1",
      "m:zeroWid": "0",
      "m:zeroAsc": "0",
      "m:zeroDesc": "0",
      "m:transp": "0",
    },
  },
};

export const isOn = (el: XmlElement | undefined): boolean => {
  if (!el) return false;
  const v = el.attrs["m:val"];
  return v === undefined || v === "1" || v === "on" || v === "true";
};

export const normaliseText = (raw: string): string =>
  [...raw].map((ch) => CHAR_EQUIV[ch] ?? ch).join("");

const INVISIBLE_FORM_ELEMENTS = new Set(["w:lang", "w:noProof"]);
const INVISIBLE_PARA_ATTRS = new Set(["w14:paraId", "w14:textId"]);
const RSID_ATTR = /^(?:w:)?rsid/i;

/**
 * Serialises an imported equation element (`m:oMath`, `m:oMathPara`, or a display `<w:p>`) to tell
 * whether two equations with the same LaTeX share the same original XML (#1037). Leaves out only
 * invisible editing metadata (`rsid*` attributes, `w14:paraId`/`w14:textId` on `<w:p>`, `<w:lang>`
 * and `<w:noProof>`); size, font and everything else count.
 */
export function equationFormSignature(el: XmlElement): string {
  const attrs = Object.entries(el.attrs)
    .filter(
      ([name]) => !RSID_ATTR.test(name) && !(el.name === "w:p" && INVISIBLE_PARA_ATTRS.has(name)),
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(" ");
  const kids: string[] = [];
  for (const child of el.children) {
    if (typeof child === "string") {
      kids.push(child);
      continue;
    }
    if (INVISIBLE_FORM_ELEMENTS.has(child.name)) continue;
    const sig = equationFormSignature(child);
    if (
      (child.name === "w:rPr" && sig === "<w:rPr></w:rPr>") ||
      (child.name === "w:pPr" && sig === "<w:pPr></w:pPr>") ||
      (child.name === "m:ctrlPr" && sig === "<m:ctrlPr></m:ctrlPr>")
    ) {
      continue;
    }
    kids.push(sig);
  }
  return `<${el.name}${attrs ? ` ${attrs}` : ""}>${kids.join("")}</${el.name}>`;
}

export function rawSignature(el: XmlElement): string {
  const attrs = Object.entries(el.attrs)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
  const kids = el.children.map((c) => (typeof c === "string" ? c : rawSignature(c))).join("");
  return `<${el.name}${attrs ? ` ${attrs}` : ""}>${kids}</${el.name}>`;
}

export function mergeRuns(nodes: NormNode[]): NormNode[] {
  const out: NormNode[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (node.kind === "run" && last?.kind === "run" && last.props === node.props) {
      last.text += node.text;
    } else out.push(node);
  }
  return out;
}

export function normaliseRun(r: XmlElement): NormNode[] {
  let text = "";
  let mRPr: XmlElement | undefined;
  let wRPr: XmlElement | undefined;
  const extra: NormNode[] = [];
  for (const el of elements(r)) {
    if (el.name === "m:rPr") mRPr = el;
    else if (el.name === "w:rPr") wRPr = el;
    else if (el.name === "m:t") {
      text += el.children.filter((c): c is string => typeof c === "string").join("");
    } else extra.push(elNode(el.name, rawSignature(el), []));
  }
  const wProps = wRPr
    ? elements(wRPr)
        .filter((e) => !IGNORED_W_RPR.has(e.name))
        .map(rawSignature)
        .sort()
        .join(",")
    : "";
  const mProps: Record<string, string> = {};
  for (const prop of mRPr ? elements(mRPr) : []) {
    if (prop.name === "m:nor") {
      if (isOn(prop)) mProps.nor = "1";
    } else if (prop.name === "m:scr") {
      const v = prop.attrs["m:val"] ?? "";
      if (v && v !== "roman") mProps.scr = v;
    } else if (prop.name === "m:sty") {
      if (prop.attrs["m:val"]) mProps.sty = prop.attrs["m:val"];
    } else mProps[prop.name] = rawSignature(prop);
  }
  const norm = normaliseText(text);
  if (norm === "" && extra.length === 0) return [];
  const out: NormNode[] = [];
  for (const ch of norm) {
    const props: string[] = wProps ? [`w:${wProps}`] : [];
    if (/\p{L}/u.test(ch)) {
      if (mProps.nor) props.push("nor=1");
      if (mProps.scr) props.push(`scr=${mProps.scr}`);
      if (mProps.sty && mProps.sty !== "i") props.push(`sty=${mProps.sty}`);
    } else if (!/\s/.test(ch)) {
      if (mProps.scr) props.push(`scr=${mProps.scr}`);
      if (mProps.sty && mProps.sty !== "p" && mProps.sty !== "i") props.push(`sty=${mProps.sty}`);
    }
    for (const [k, v] of Object.entries(mProps)) {
      if (k !== "nor" && k !== "scr" && k !== "sty") props.push(`${k}=${v}`);
    }
    const key = props.sort().join(";");
    const last = out.at(-1);
    if (last?.kind === "run" && last.props === key) last.text += ch;
    else out.push({ kind: "run", props: key, text: ch });
  }
  return [...out, ...extra];
}

export function normaliseProps(
  pr: XmlElement | undefined,
  defaults: Readonly<Record<string, string>>,
  transforms?: Readonly<Record<string, (el: XmlElement) => string | null>>,
): string {
  if (!pr) return "";
  const entries: string[] = [];
  for (const prop of elements(pr)) {
    if (prop.name === "m:ctrlPr") continue;
    const transform = transforms?.[prop.name];
    if (transform) {
      const value = transform(prop);
      if (value !== null) entries.push(`${prop.name}=${value}`);
      continue;
    }
    const def = defaults[prop.name];
    if (def !== undefined) {
      const v = prop.attrs["m:val"] ?? (def === "0" || def === "1" ? "1" : "");
      const normV = v === "on" || v === "true" ? "1" : v === "off" || v === "false" ? "0" : v;
      if (normV !== def) entries.push(`${prop.name}=${normV}`);
    } else entries.push(rawSignature(prop));
  }
  return entries.sort().join(";");
}
