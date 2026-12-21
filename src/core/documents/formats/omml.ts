/**
 * Office Math (OMML) to LaTeX conversion for Word import (#1037).
 * Converts standard Word equations (`m:oMath`, `m:oMathPara`) into editable LaTeX verified
 * against both KaTeX (`latexToMathMl`) and Word export (`latexToOmml`). Any unrecognised
 * construct, tracked change inside maths, or non-round-trippable output returns null so the
 * importer keeps the original OMML verbatim as an atom — never lost, never half-converted.
 */
import { latexToMathMl, latexToOmml } from "../../exports/math";
import {
  convertMathText,
  escapeLatexText,
  KNOWN_FUNCTIONS,
  LIMIT_OPERATORS,
  OMML_ACCENTS,
  OMML_DELIMITERS,
  OMML_NARY,
  OMML_SCRIPTS,
} from "./ommlSymbols";
import { child, descendants, elements, type XmlElement } from "./xml";

class Unsupported extends Error {}

const valOf = (parent: XmlElement | undefined, name: string): string | undefined =>
  parent ? child(parent, name)?.attrs["m:val"] : undefined;

const isOmmlOn = (element: XmlElement | undefined): boolean => {
  if (!element) return false;
  const val = element.attrs["m:val"];
  return val === undefined || val === "1" || val === "on" || val === "true";
};

const isHidden = (parent: XmlElement | undefined, name: string): boolean => {
  const el = parent ? child(parent, name) : undefined;
  return el !== undefined && isOmmlOn(el);
};

function convertRun(r: XmlElement): string {
  let text = "";
  let rPr: XmlElement | undefined;
  for (const el of elements(r)) {
    if (el.name === "m:rPr") rPr = el;
    else if (el.name === "w:rPr") continue;
    else if (el.name === "m:t") {
      text += el.children.filter((c): c is string => typeof c === "string").join("");
    } else {
      throw new Unsupported(`run child ${el.name}`);
    }
  }
  if (text === "") return "";
  if (rPr && child(rPr, "m:nor") && isOmmlOn(child(rPr, "m:nor"))) {
    return `\\text{${escapeLatexText(text)}}`;
  }
  const scr = valOf(rPr, "m:scr");
  const sty = valOf(rPr, "m:sty");
  const converted = convertMathText(text);
  if (scr && scr !== "roman") {
    const cmd = OMML_SCRIPTS[scr];
    if (!cmd) throw new Unsupported(`script ${scr}`);
    return `${cmd}{${converted.trim()}}`;
  }
  if (sty === "p") return `\\mathrm{${converted.trim()}}`;
  if (sty === "b") return `\\mathbf{${converted.trim()}}`;
  if (sty === "bi") return `\\boldsymbol{${converted.trim()}}`;
  return converted;
}

function convertChildren(nodes: readonly XmlElement[]): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (node.name.endsWith("Pr") || node.name === "m:argPr" || node.name === "m:ctrlPr") continue;
    parts.push(convertElement(node));
  }
  return parts.join("").replace(/ {2,}/g, " ").trim();
}

const partOf = (el: XmlElement, name: string): string => {
  const part = child(el, name);
  return part ? convertChildren(elements(part)) : "";
};

function convertFraction(el: XmlElement): string {
  const type = valOf(child(el, "m:fPr"), "m:type") ?? "bar";
  const num = partOf(el, "m:num");
  const den = partOf(el, "m:den");
  if (type === "bar") return `\\frac{${num}}{${den}}`;
  if (type === "noBar") return `{${num} \\atop ${den}}`;
  if (type === "skw" || type === "lin") return `{${num}}/{${den}}`;
  throw new Unsupported(`fraction type ${type}`);
}

function convertRadical(el: XmlElement): string {
  const pr = child(el, "m:radPr");
  const deg = isHidden(pr, "m:degHide") ? "" : partOf(el, "m:deg");
  const body = partOf(el, "m:e");
  return deg ? `\\sqrt[${deg}]{${body}}` : `\\sqrt{${body}}`;
}

function convertNary(el: XmlElement): string {
  const pr = child(el, "m:naryPr");
  const chr = valOf(pr, "m:chr") ?? "∫";
  const op = OMML_NARY[chr];
  if (!op) throw new Unsupported(`nary ${chr}`);
  const sub = isHidden(pr, "m:subHide") ? "" : partOf(el, "m:sub");
  const sup = isHidden(pr, "m:supHide") ? "" : partOf(el, "m:sup");
  const body = partOf(el, "m:e");
  return `${op}${sub ? `_{${sub}}` : ""}${sup ? `^{${sup}}` : ""}${body ? ` ${body}` : ""}`;
}

function convertDelim(el: XmlElement): string {
  const pr = child(el, "m:dPr");
  const begChr = valOf(pr, "m:begChr") ?? "(";
  const endChr = valOf(pr, "m:endChr") ?? ")";
  const sepChr = valOf(pr, "m:sepChr") ?? "|";
  const beg = OMML_DELIMITERS[begChr];
  const end = OMML_DELIMITERS[endChr];
  if (beg === undefined || end === undefined) throw new Unsupported(`delim ${begChr}/${endChr}`);
  const items = elements(el)
    .filter((each) => each.name === "m:e")
    .map((each) => convertChildren(elements(each)));
  const sep = sepChr === "|" ? " \\middle| " : ` ${convertMathText(sepChr).trim()} `;
  return `\\left${beg}${items.join(sep)}\\right${end}`;
}

function convertMatrix(el: XmlElement): string {
  const rows = elements(el)
    .filter((each) => each.name === "m:mr")
    .map((row) =>
      elements(row)
        .filter((cell) => cell.name === "m:e")
        .map((cell) => convertChildren(elements(cell)))
        .join(" & "),
    );
  if (rows.length === 0) throw new Unsupported("empty matrix");
  return `\\begin{matrix}${rows.join(" \\\\ ")}\\end{matrix}`;
}

function convertAccent(el: XmlElement): string {
  const chr = valOf(child(el, "m:accPr"), "m:chr") ?? "\u0302";
  const cmd = OMML_ACCENTS[chr];
  if (!cmd) throw new Unsupported(`accent ${chr}`);
  return `${cmd}{${partOf(el, "m:e")}}`;
}

function convertFunc(el: XmlElement): string {
  const fNameEl = child(el, "m:fName");
  const rawName = fNameEl ? convertChildren(elements(fNameEl)) : "";
  const arg = partOf(el, "m:e");
  const plain = rawName.replace(/^\\mathrm\{([^}]+)\}$/, "$1").trim();
  const fn = KNOWN_FUNCTIONS.has(plain)
    ? `\\${plain}`
    : /^[A-Za-z]{2,}$/.test(plain)
      ? `\\operatorname{${plain}}`
      : rawName;
  return `${fn}${arg ? ` ${arg}` : ""}`;
}

function convertGroupChr(el: XmlElement): string {
  const pr = child(el, "m:groupChrPr");
  const chr = valOf(pr, "m:chr") ?? "⏟";
  const pos = valOf(pr, "m:pos") ?? "bot";
  const body = partOf(el, "m:e");
  if (chr === "⏞" || (chr === "{" && pos === "top")) return `\\overbrace{${body}}`;
  if (chr === "⏟" || (chr === "}" && pos === "bot")) return `\\underbrace{${body}}`;
  if (chr === "→" || chr === "\u2192") {
    return pos === "top" ? `\\overrightarrow{${body}}` : `\\underrightarrow{${body}}`;
  }
  if (chr === "←" || chr === "\u2190") {
    return pos === "top" ? `\\overleftarrow{${body}}` : `\\underleftarrow{${body}}`;
  }
  throw new Unsupported(`groupChr ${chr}`);
}

function convertBorderBox(el: XmlElement): string {
  const pr = child(el, "m:borderBoxPr");
  if (pr) {
    const flags = [
      "m:hideTop",
      "m:hideBot",
      "m:hideLeft",
      "m:hideRight",
      "m:strikeH",
      "m:strikeV",
      "m:strikeBLTR",
      "m:strikeTLBR",
    ];
    if (flags.some((flag) => isHidden(pr, flag))) throw new Unsupported("borderBox flags");
  }
  return `\\boxed{${partOf(el, "m:e")}}`;
}

function convertPhantom(el: XmlElement): string {
  const pr = child(el, "m:phantPr");
  const show = child(pr ?? el, "m:show");
  if (!pr || !show || isOmmlOn(show) || isHidden(pr, "m:transp")) {
    throw new Unsupported("visible or transparent phantom");
  }
  const zeroWid = isHidden(pr, "m:zeroWid");
  const zeroV = isHidden(pr, "m:zeroAsc") && isHidden(pr, "m:zeroDesc");
  const body = partOf(el, "m:e");
  if (zeroWid && !zeroV) return `\\vphantom{${body}}`;
  if (zeroV && !zeroWid) return `\\hphantom{${body}}`;
  if (!zeroWid && !zeroV) return `\\phantom{${body}}`;
  throw new Unsupported("zero-size phantom");
}

function convertElement(el: XmlElement): string {
  switch (el.name) {
    case "m:r":
      return convertRun(el);
    case "m:f":
      return convertFraction(el);
    case "m:rad":
      return convertRadical(el);
    case "m:sSup":
      return `{${partOf(el, "m:e")}}^{${partOf(el, "m:sup")}}`;
    case "m:sSub":
      return `{${partOf(el, "m:e")}}_{${partOf(el, "m:sub")}}`;
    case "m:sSubSup":
      return `{${partOf(el, "m:e")}}_{${partOf(el, "m:sub")}}^{${partOf(el, "m:sup")}}`;
    case "m:sPre":
      return `{}_{${partOf(el, "m:sub")}}^{${partOf(el, "m:sup")}}{${partOf(el, "m:e")}}`;
    case "m:nary":
      return convertNary(el);
    case "m:d":
      return convertDelim(el);
    case "m:m":
      return convertMatrix(el);
    case "m:acc":
      return convertAccent(el);
    case "m:bar": {
      const pos = valOf(child(el, "m:barPr"), "m:pos") ?? "top";
      return pos === "bot"
        ? `\\underline{${partOf(el, "m:e")}}`
        : `\\overline{${partOf(el, "m:e")}}`;
    }
    case "m:func":
      return convertFunc(el);
    case "m:limLow": {
      const base = partOf(el, "m:e");
      const lim = partOf(el, "m:lim");
      if (base.startsWith("\\underbrace{")) return `${base}_{${lim}}`;
      const plain = base.replace(/^\\mathrm\{([^}]+)\}$/, "$1").trim();
      const op = KNOWN_FUNCTIONS.has(plain) ? `\\${plain}` : base;
      return LIMIT_OPERATORS.has(op) ? `${op}_{${lim}}` : `\\underset{${lim}}{${op}}`;
    }
    case "m:limUpp": {
      const base = partOf(el, "m:e");
      const lim = partOf(el, "m:lim");
      if (base.startsWith("\\overbrace{")) return `${base}^{${lim}}`;
      return `\\overset{${lim}}{${base}}`;
    }
    case "m:groupChr":
      return convertGroupChr(el);
    case "m:eqArr": {
      const rows = elements(el)
        .filter((each) => each.name === "m:e")
        .map((each) => convertChildren(elements(each)));
      if (rows.length === 0) throw new Unsupported("empty eqArr");
      return `\\begin{aligned}${rows.join(" \\\\ ")}\\end{aligned}`;
    }
    case "m:box": {
      const pr = child(el, "m:boxPr");
      if (pr && elements(pr).some((c) => c.name === "m:opEmu" || c.name === "m:brk")) {
        throw new Unsupported("box properties");
      }
      return partOf(el, "m:e");
    }
    case "m:borderBox":
      return convertBorderBox(el);
    case "m:phant":
      return convertPhantom(el);
    default:
      throw new Unsupported(el.name);
  }
}

/**
 * Converts an OMML `<m:oMath>` or `<m:oMathPara>` element to LaTeX, or returns null if any
 * construct is unsupported or cannot round-trip cleanly through KaTeX and OMML export.
 */
const TRACKED_IN_MATH = ["w:ins", "w:del", "w:moveFrom", "w:moveTo"] as const;

export function ommlToLatex(element: XmlElement, display: boolean): string | null {
  try {
    if (TRACKED_IN_MATH.some((tag) => descendants(element, tag).length > 0)) return null;
    let latex: string;
    if (element.name === "m:oMathPara") {
      const maths: XmlElement[] = [];
      for (const each of elements(element)) {
        if (each.name === "m:oMathParaPr") continue;
        if (each.name === "m:oMath") maths.push(each);
        else return null;
      }
      if (maths.length === 0) return null;
      const converted = maths.map((m) => convertChildren(elements(m)));
      latex =
        converted.length === 1
          ? (converted[0] ?? "")
          : `\\begin{aligned}${converted.join(" \\\\ ")}\\end{aligned}`;
    } else if (element.name === "m:oMath") {
      latex = convertChildren(elements(element));
    } else {
      return null;
    }
    const trimmed = latex.trim();
    if (trimmed === "") return null;
    // Verify both editor/PDF rendering (KaTeX) and Word export (OMML) succeed cleanly.
    if (latexToMathMl(trimmed, display) === null) return null;
    if (latexToOmml(trimmed, display) === null) return null;
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * If a paragraph holds nothing but a single display equation (`m:oMathPara`) with no section
 * break or paragraph-level tracked change, returns its converted LaTeX for a `blockMath` node.
 */
export function standaloneOmml(p: XmlElement, pPr: XmlElement | undefined): string | null {
  if (pPr && child(pPr, "w:sectPr")) return null;
  const markRPr = pPr && child(pPr, "w:rPr");
  if (markRPr && elements(markRPr).some((c) => c.name === "w:ins" || c.name === "w:del")) {
    return null;
  }
  const body = elements(p).filter(
    (c) =>
      c.name !== "w:pPr" &&
      c.name !== "w:proofErr" &&
      c.name !== "w:lastRenderedPageBreak" &&
      c.name !== "w:noProof",
  );
  if (body.length !== 1 || body[0]?.name !== "m:oMathPara") return null;
  return ommlToLatex(body[0], true);
}
