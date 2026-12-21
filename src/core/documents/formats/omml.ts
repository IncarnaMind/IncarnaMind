/**
 * Office Math (OMML) to LaTeX conversion for Word import (#1037).
 * Converts standard Word equations (`m:oMath`, `m:oMathPara`) into editable LaTeX verified
 * against both KaTeX (`latexToMathMl`) and Word export (`latexToOmml`), then structurally
 * compared against the original OMML (`ommlEquivalent`). Anything that loses structure,
 * formatting or characters returns null so the importer keeps the original OMML verbatim.
 */
import { latexToMathMl, latexToOmml } from "../../exports/math";
import { ommlEquivalent } from "./ommlCompare";
import { isOn } from "./ommlNormalise";
import {
  convertMathText,
  escapeLatexText,
  KNOWN_FUNCTIONS,
  LIMIT_OPERATORS,
  OMML_ACCENTS,
  OMML_BORDER_FLAGS,
  OMML_DELIMITERS,
  OMML_INTEGRALS,
  OMML_NARY,
  OMML_SCRIPTS,
  OMML_TRACKED_TAGS,
} from "./ommlSymbols";
import { child, descendants, elements, parseXml, type XmlElement } from "./xml";

class Unsupported extends Error {}

const valOf = (parent: XmlElement | undefined, name: string): string | undefined =>
  parent ? child(parent, name)?.attrs["m:val"] : undefined;
const isHidden = (parent: XmlElement | undefined, name: string): boolean =>
  isOn(parent ? child(parent, name) : undefined);
const trimLatex = (text: string): string => text.replace(/^ +/, "").replace(/(?<!\\) +$/, "");
const soleGroup = (part: XmlElement | undefined): boolean => {
  const inside = part ? elements(part).filter((each) => !each.name.endsWith("Pr")) : [];
  return inside.length === 1 && inside[0]?.name === "m:groupChr";
};

function convertRun(r: XmlElement): string {
  let text = "";
  let rPr: XmlElement | undefined;
  for (const el of elements(r)) {
    if (el.name === "m:rPr") rPr = el;
    else if (el.name === "w:rPr") continue;
    else if (el.name === "m:t")
      text += el.children.filter((c): c is string => typeof c === "string").join("");
    else throw new Unsupported(`run child ${el.name}`);
  }
  if (text === "") return "";
  if (rPr && isOn(child(rPr, "m:nor"))) return `\\text{${escapeLatexText(text)}}`;
  const scr = valOf(rPr, "m:scr");
  const sty = valOf(rPr, "m:sty");
  const converted = convertMathText(text);
  if (scr && scr !== "roman") {
    const cmd = OMML_SCRIPTS[scr];
    if (!cmd) throw new Unsupported(`script ${scr}`);
    return `${cmd}{${trimLatex(converted)}}`;
  }
  if (sty === "p") return `\\mathrm{${trimLatex(converted)}}`;
  if (sty === "b") return `\\mathbf{${trimLatex(converted)}}`;
  if (sty === "bi") return `\\boldsymbol{${trimLatex(converted)}}`;
  return converted;
}

function convertChildren(nodes: readonly XmlElement[], display: boolean): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (node.name.endsWith("Pr") || node.name === "m:argPr" || node.name === "m:ctrlPr") continue;
    parts.push(convertElement(node, display));
  }
  return trimLatex(parts.join(""));
}

const partOf = (el: XmlElement, name: string, display: boolean): string => {
  const part = child(el, name);
  return part ? convertChildren(elements(part), display) : "";
};

function convertFraction(el: XmlElement, display: boolean): string {
  const type = valOf(child(el, "m:fPr"), "m:type") ?? "bar";
  const num = partOf(el, "m:num", display);
  const den = partOf(el, "m:den", display);
  if (type === "bar") return `\\frac{${num}}{${den}}`;
  if (type === "noBar") return `{${num} \\atop ${den}}`;
  if (type === "skw" || type === "lin") return `{${num}}/{${den}}`;
  throw new Unsupported(`fraction type ${type}`);
}

function convertNary(el: XmlElement, display: boolean): string {
  const pr = child(el, "m:naryPr");
  const chr = valOf(pr, "m:chr") ?? "∫";
  const op = OMML_NARY[chr];
  if (!op) throw new Unsupported(`nary ${chr}`);
  const sub = isHidden(pr, "m:subHide") ? "" : partOf(el, "m:sub", display);
  const sup = isHidden(pr, "m:supHide") ? "" : partOf(el, "m:sup", display);
  const integral = OMML_INTEGRALS.has(chr);
  const loc = valOf(pr, "m:limLoc") ?? (integral ? "subSup" : "undOvr");
  const place = !(sub || sup)
    ? ""
    : loc === "undOvr"
      ? !display || integral
        ? "\\limits"
        : ""
      : display && !integral
        ? "\\nolimits"
        : "";
  const bodyEl = child(el, "m:e");
  const body = bodyEl ? convertChildren(elements(bodyEl), display) : "";
  const bodyItems = bodyEl ? elements(bodyEl).filter((c) => !c.name.endsWith("Pr")) : [];
  const multiRun =
    bodyItems.length === 1 &&
    bodyItems[0]?.name === "m:r" &&
    [...body].length > 1 &&
    !/^\\[A-Za-z]+$/.test(body);
  const grouped = body && (bodyItems.length > 1 || multiRun) ? `{${body}}` : body;
  return `${op}${place}${sub ? `_{${sub}}` : ""}${sup ? `^{${sup}}` : ""}${grouped ? ` ${grouped}` : ""}`;
}

function convertDelim(el: XmlElement, display: boolean): string {
  const pr = child(el, "m:dPr");
  const begChr = valOf(pr, "m:begChr") ?? "(";
  const endChr = valOf(pr, "m:endChr") ?? ")";
  const sepChr = valOf(pr, "m:sepChr") ?? "|";
  const beg = OMML_DELIMITERS[begChr];
  const end = OMML_DELIMITERS[endChr];
  if (beg === undefined || end === undefined) throw new Unsupported(`delim ${begChr}/${endChr}`);
  const items = elements(el)
    .filter((e) => e.name === "m:e")
    .map((e) => convertChildren(elements(e), display));
  const sep = sepChr === "|" ? " \\middle| " : ` ${trimLatex(convertMathText(sepChr))} `;
  return `\\left${beg}${items.join(sep)}\\right${end}`;
}

function convertGroupChr(el: XmlElement, display: boolean): string {
  const pr = child(el, "m:groupChrPr");
  const chr = valOf(pr, "m:chr") ?? "⏟";
  const pos = valOf(pr, "m:pos") ?? "bot";
  const body = partOf(el, "m:e", display);
  if (chr === "⏞" || (chr === "{" && pos === "top")) return `\\overbrace{${body}}`;
  if (chr === "⏟" || (chr === "}" && pos === "bot")) return `\\underbrace{${body}}`;
  if (chr === "→" || chr === "\u2192")
    return pos === "top" ? `\\overrightarrow{${body}}` : `\\underrightarrow{${body}}`;
  if (chr === "←" || chr === "\u2190")
    return pos === "top" ? `\\overleftarrow{${body}}` : `\\underleftarrow{${body}}`;
  throw new Unsupported(`groupChr ${chr}`);
}

function convertEqArr(el: XmlElement, display: boolean): string {
  const rowEls = elements(el).filter((e) => e.name === "m:e");
  if (rowEls.length === 0) throw new Unsupported("empty eqArr");
  const rawRows = rowEls.map((e) => convertChildren(elements(e), display));
  if (rawRows.some((row) => row.trim() === "")) throw new Unsupported("empty eqArr row");
  if (display && rawRows.length === 1) {
    const row = rawRows[0] ?? "";
    const tagged = /^(.*?)\\#\(([^()]+)\)$/.exec(row);
    if (tagged && !row.includes("\\&"))
      return `${trimLatex(tagged[1] ?? "")} \\tag{${tagged[2] ?? ""}}`;
  }
  return rawRows.some((row) => row.includes("\\&"))
    ? `\\begin{aligned}${rawRows.map((row) => row.replaceAll("\\&", " & ")).join(" \\\\ ")}\\end{aligned}`
    : `\\begin{gathered}${rawRows.join(" \\\\ ")}\\end{gathered}`;
}

function convertElement(el: XmlElement, display: boolean): string {
  switch (el.name) {
    case "m:r":
      return convertRun(el);
    case "m:f":
      return convertFraction(el, display);
    case "m:rad": {
      const pr = child(el, "m:radPr");
      const deg = isHidden(pr, "m:degHide") ? "" : partOf(el, "m:deg", display);
      return deg
        ? `\\sqrt[{${deg}}]{${partOf(el, "m:e", display)}}`
        : `\\sqrt{${partOf(el, "m:e", display)}}`;
    }
    case "m:sSup": {
      const base = partOf(el, "m:e", display);
      const sup = partOf(el, "m:sup", display);
      return /^'+$/.test(sup) ? `{${base}}${sup}` : `{${base}}^{${sup}}`;
    }
    case "m:sSub":
      return `{${partOf(el, "m:e", display)}}_{${partOf(el, "m:sub", display)}}`;
    case "m:sSubSup":
      return `{${partOf(el, "m:e", display)}}_{${partOf(el, "m:sub", display)}}^{${partOf(el, "m:sup", display)}}`;
    case "m:sPre":
      return `{}_{${partOf(el, "m:sub", display)}}^{${partOf(el, "m:sup", display)}}{${partOf(el, "m:e", display)}}`;
    case "m:nary":
      return convertNary(el, display);
    case "m:d":
      return convertDelim(el, display);
    case "m:m": {
      const rows = elements(el)
        .filter((e) => e.name === "m:mr")
        .map((row) =>
          elements(row)
            .filter((c) => c.name === "m:e")
            .map((c) => convertChildren(elements(c), display))
            .join(" & "),
        );
      if (rows.length === 0) throw new Unsupported("empty matrix");
      return `\\begin{matrix}${rows.join(" \\\\ ")}\\end{matrix}`;
    }
    case "m:acc": {
      const cmd = OMML_ACCENTS[valOf(child(el, "m:accPr"), "m:chr") ?? "\u0302"];
      if (!cmd) throw new Unsupported("accent");
      return `${cmd}{${partOf(el, "m:e", display)}}`;
    }
    case "m:bar":
      return (valOf(child(el, "m:barPr"), "m:pos") ?? "bot") === "bot"
        ? `\\underline{${partOf(el, "m:e", display)}}`
        : `\\overline{${partOf(el, "m:e", display)}}`;
    case "m:func": {
      const fNameEl = child(el, "m:fName");
      const rawName = fNameEl ? convertChildren(elements(fNameEl), display) : "";
      const arg = partOf(el, "m:e", display);
      const plain = rawName.replace(/^\\mathrm\{([^}]+)\}$/, "$1").trim();
      const fn = KNOWN_FUNCTIONS.has(plain)
        ? `\\${plain}`
        : /^[A-Za-z]{2,}$/.test(plain)
          ? `\\operatorname{${plain}}`
          : rawName;
      return `${fn}${arg ? ` ${arg}` : ""}`;
    }
    case "m:limLow": {
      const base = partOf(el, "m:e", display);
      const lim = partOf(el, "m:lim", display);
      if (base.startsWith("\\underbrace{") && soleGroup(child(el, "m:e")))
        return `${base}_{${lim}}`;
      const plain = base.replace(/^\\mathrm\{([^}]+)\}$/, "$1").trim();
      const op = KNOWN_FUNCTIONS.has(plain) ? `\\${plain}` : base;
      return LIMIT_OPERATORS.has(op)
        ? `${op}${display ? "" : "\\limits"}_{${lim}}`
        : `\\underset{${lim}}{${op}}`;
    }
    case "m:limUpp": {
      const base = partOf(el, "m:e", display);
      const lim = partOf(el, "m:lim", display);
      return base.startsWith("\\overbrace{") && soleGroup(child(el, "m:e"))
        ? `${base}^{${lim}}`
        : `\\overset{${lim}}{${base}}`;
    }
    case "m:groupChr":
      return convertGroupChr(el, display);
    case "m:eqArr":
      return convertEqArr(el, display);
    case "m:box": {
      const pr = child(el, "m:boxPr");
      if (pr && elements(pr).some((c) => c.name === "m:opEmu" || c.name === "m:brk"))
        throw new Unsupported("box");
      return partOf(el, "m:e", display);
    }
    case "m:borderBox": {
      const pr = child(el, "m:borderBoxPr");
      if (pr && OMML_BORDER_FLAGS.some((flag) => isHidden(pr, flag)))
        throw new Unsupported("borderBox");
      return `\\boxed{${partOf(el, "m:e", display)}}`;
    }
    case "m:phant": {
      const pr = child(el, "m:phantPr");
      const show = child(pr ?? el, "m:show");
      const bad = ["m:transp", "m:zeroWid", "m:zeroAsc", "m:zeroDesc"];
      if (!pr || !show || isOn(show) || bad.some((flag) => isHidden(pr, flag))) {
        throw new Unsupported("phantom");
      }
      return `\\phantom{${partOf(el, "m:e", display)}}`;
    }
    default:
      throw new Unsupported(el.name);
  }
}

/**
 * Converts an OMML `<m:oMath>` or `<m:oMathPara>` element to LaTeX, or returns null if any
 * construct is unsupported or does not round-trip structurally back to the original OMML.
 */
export function ommlToLatex(element: XmlElement, display: boolean): string | null {
  try {
    if (OMML_TRACKED_TAGS.some((tag) => descendants(element, tag).length > 0)) return null;
    let latex: string;
    if (element.name === "m:oMathPara") {
      const maths: XmlElement[] = [];
      for (const each of elements(element)) {
        if (each.name === "m:oMathParaPr") continue;
        if (each.name === "m:oMath") maths.push(each);
        else return null;
      }
      if (maths.length === 0) return null;
      const converted = maths.map((m) => convertChildren(elements(m), display));
      latex =
        converted.length === 1
          ? (converted[0] ?? "")
          : `\\begin{gathered}${converted.join(" \\\\ ")}\\end{gathered}`;
    } else if (element.name === "m:oMath") {
      latex = convertChildren(elements(element), display);
    } else {
      return null;
    }
    const trimmed = trimLatex(latex);
    if (trimmed === "" || latexToMathMl(trimmed, display) === null) return null;
    const roundTripped = latexToOmml(trimmed, display);
    if (roundTripped === null || !ommlEquivalent(element, parseXml(roundTripped))) return null;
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
  if (markRPr && elements(markRPr).some((c) => c.name === "w:ins" || c.name === "w:del"))
    return null;
  const body = elements(p).filter(
    (c) =>
      c.name !== "w:pPr" &&
      c.name !== "w:proofErr" &&
      c.name !== "w:lastRenderedPageBreak" &&
      c.name !== "w:noProof",
  );
  return body.length === 1 && body[0]?.name === "m:oMathPara" ? ommlToLatex(body[0], true) : null;
}
