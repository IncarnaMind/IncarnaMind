/**
 * Structural OMML equivalence check for Word equation import (#1037).
 * Uses the centralised normalisation rules in `./ommlNormalise` and compares structural forms
 * (`m:func` vs sequence, `m:eqArr` vs aligned/gathered `m:m`, `#(tag)` vs `\tag`, non-pipe `m:d`
 * separators, plain `m:box`) in order.
 */
import {
  ACCENT_EQUIV,
  DELIM_EQUIV,
  ELEMENT_SPECS,
  elNode,
  isOn,
  mergeRuns,
  type NormNode,
  normaliseProps,
  normaliseRun,
  normaliseText,
  rawSignature,
} from "./ommlNormalise";
import { OMML_INTEGRALS } from "./ommlSymbols";
import { child, elements, type XmlElement } from "./xml";

function normaliseChildren(nodes: readonly XmlElement[]): NormNode[] {
  const out: NormNode[] = [];
  for (const el of nodes) {
    if (el.name === "m:ctrlPr") continue;
    if (el.name === "m:argPr") {
      const argSz = child(el, "m:argSz");
      if (argSz && (argSz.attrs["m:val"] ?? "0") !== "0") {
        out.push(elNode("m:argPr", rawSignature(el), []));
      }
      continue;
    }
    if (el.name.endsWith("Pr")) continue;
    out.push(...normaliseElement(el));
  }
  return mergeRuns(out);
}

const partNode = (parent: XmlElement, name: string, hidden = false): NormNode => {
  const part = hidden ? undefined : child(parent, name);
  return elNode(name, "", part ? normaliseChildren(elements(part)) : []);
};

function extractTag(
  nodes: readonly NormNode[],
  marker: "#" | "  ",
): { eq: NormNode[]; tag: string } | null {
  const last = nodes.at(-1);
  if (last?.kind !== "run") return null;
  if (marker === "  ") {
    const prev = nodes.at(-2);
    if (prev?.kind === "run" && prev.text.endsWith("  ") && /^\([^()]+\)$/.test(last.text)) {
      const trimmed = prev.text.slice(0, -2);
      const eq = [...nodes.slice(0, -2), ...(trimmed ? [{ ...prev, text: trimmed }] : [])];
      return { eq: mergeRuns(eq), tag: last.text };
    }
  } else if (last.props !== "") {
    return null;
  }
  const at = last.text.lastIndexOf(marker);
  if (at < 0) return null;
  const tag = last.text.slice(at + marker.length);
  if (!/^\([^()]+\)$/.test(tag)) return null;
  const before = last.text.slice(0, at);
  const eq = [...nodes.slice(0, -1), ...(before ? [{ ...last, text: before }] : [])];
  return { eq: mergeRuns(eq), tag };
}

function matrixAlignments(mcs: XmlElement): string | null {
  const jc: string[] = [];
  for (const mc of elements(mcs)) {
    if (mc.name !== "m:mc") return rawSignature(mcs);
    const pr = child(mc, "m:mcPr");
    const count = Number(child(pr ?? mc, "m:count")?.attrs["m:val"] ?? "1");
    const align = child(pr ?? mc, "m:mcJc")?.attrs["m:val"] ?? "center";
    if (!Number.isInteger(count) || count < 1 || count > 200) return rawSignature(mcs);
    for (let i = 0; i < count; i++) jc.push(align);
  }
  return jc.every((each) => each === "center") ? null : jc.join(",");
}

function normaliseEqArr(el: XmlElement): NormNode[] {
  const props = normaliseProps(child(el, "m:eqArrPr"), {});
  const rows = elements(el)
    .filter((e) => e.name === "m:e")
    .map((e) => normaliseChildren(elements(e)));
  if (props === "" && rows.length === 1) {
    const tagged = extractTag(rows[0] ?? [], "#");
    if (tagged) return [elNode("tagged", tagged.tag, tagged.eq)];
  }
  if (props !== "" || rows.length === 0) {
    return [
      elNode(
        "m:eqArr",
        props,
        rows.map((row) => elNode("m:e", "", row)),
      ),
    ];
  }
  const split = rows.map((row) => {
    const cols: NormNode[][] = [[]];
    for (const node of row) {
      if (node.kind === "run" && node.props === "" && node.text.includes("&")) {
        node.text.split("&").forEach((part, idx) => {
          if (idx > 0) cols.push([]);
          if (part) (cols.at(-1) as NormNode[]).push({ kind: "run", props: "", text: part });
        });
      } else (cols.at(-1) as NormNode[]).push(node);
    }
    return cols.map(mergeRuns);
  });
  const maxCols = Math.max(...split.map((r) => r.length));
  const aligns =
    maxCols > 1
      ? Array.from({ length: maxCols }, (_, i) => (i % 2 === 0 ? "right" : "left")).join(",")
      : "";
  const matrixRows = split.map((cols) =>
    elNode(
      "m:mr",
      "",
      Array.from({ length: maxCols }, (_, i) => elNode("m:e", "", cols[i] ?? [])),
    ),
  );
  return [elNode("m:m", aligns ? `m:mcs=${aligns}` : "", matrixRows)];
}

function normaliseDelim(el: XmlElement): NormNode {
  const pr = child(el, "m:dPr");
  const normD = (chr: string) => DELIM_EQUIV[chr] ?? chr;
  const sepChr = child(pr ?? el, "m:sepChr")?.attrs["m:val"] ?? "|";
  const items = elements(el)
    .filter((e) => e.name === "m:e")
    .map((e) => normaliseChildren(elements(e)));
  const flattenSep = items.length > 1 && sepChr !== "|" && sepChr !== "∣";
  const delimProp =
    (def: string, drop = false) =>
    (p: XmlElement) => {
      if (drop) return null;
      const v = normD(p.attrs["m:val"] ?? def);
      return v === def ? null : v;
    };
  const props = normaliseProps(
    pr,
    { "m:grow": "1", "m:shp": "centered" },
    {
      "m:begChr": delimProp("("),
      "m:endChr": delimProp(")"),
      "m:sepChr": delimProp("|", flattenSep),
    },
  );
  if (!flattenSep)
    return elNode(
      "m:d",
      props,
      items.map((item) => elNode("m:e", "", item)),
    );
  const joined: NormNode[] = [];
  items.forEach((item, index) => {
    if (index > 0 && sepChr !== "") {
      joined.push({ kind: "run", props: "", text: normaliseText(sepChr) });
    }
    joined.push(...item);
  });
  return elNode("m:d", props, [elNode("m:e", "", mergeRuns(joined))]);
}

function normaliseElement(el: XmlElement): NormNode[] {
  const spec = ELEMENT_SPECS[el.name];
  if (spec) {
    const props = normaliseProps(child(el, `${el.name}Pr`), spec.defaults);
    return [
      elNode(
        el.name,
        props,
        spec.parts.map((part) => partNode(el, part)),
      ),
    ];
  }
  switch (el.name) {
    case "m:r":
      return normaliseRun(el);
    case "m:rad": {
      const pr = child(el, "m:radPr");
      const props = normaliseProps(pr, {}, { "m:degHide": () => null });
      const hidden = isOn(pr ? child(pr, "m:degHide") : undefined);
      return [elNode("m:rad", props, [partNode(el, "m:deg", hidden), partNode(el, "m:e")])];
    }
    case "m:nary": {
      const pr = child(el, "m:naryPr");
      const chr = (pr ? child(pr, "m:chr")?.attrs["m:val"] : undefined) ?? "∫";
      const props = normaliseProps(
        pr,
        { "m:chr": "∫", "m:limLoc": OMML_INTEGRALS.has(chr) ? "subSup" : "undOvr", "m:grow": "0" },
        { "m:subHide": () => null, "m:supHide": () => null },
      );
      const subHidden = isOn(pr ? child(pr, "m:subHide") : undefined);
      const supHidden = isOn(pr ? child(pr, "m:supHide") : undefined);
      return [
        elNode("m:nary", props, [
          partNode(el, "m:sub", subHidden),
          partNode(el, "m:sup", supHidden),
          partNode(el, "m:e"),
        ]),
      ];
    }
    case "m:d":
      return [normaliseDelim(el)];
    case "m:m": {
      const props = normaliseProps(
        child(el, "m:mPr"),
        {},
        { "m:plcHide": () => null, "m:mcs": matrixAlignments },
      );
      const rows = elements(el)
        .filter((e) => e.name === "m:mr")
        .map((row) =>
          elNode(
            "m:mr",
            "",
            elements(row)
              .filter((c) => c.name === "m:e")
              .map((c) => elNode("m:e", "", normaliseChildren(elements(c)))),
          ),
        );
      return [elNode("m:m", props, rows)];
    }
    case "m:acc": {
      const props = normaliseProps(
        child(el, "m:accPr"),
        {},
        {
          "m:chr": (p) => {
            const raw = p.attrs["m:val"] ?? "\u0302";
            const norm = ACCENT_EQUIV[raw] ?? raw;
            return norm === "\u0302" ? null : norm;
          },
        },
      );
      return [elNode("m:acc", props, [partNode(el, "m:e")])];
    }
    case "m:func": {
      const props = normaliseProps(child(el, "m:funcPr"), {});
      if (props !== "") {
        return [elNode("m:func", props, [partNode(el, "m:fName"), partNode(el, "m:e")])];
      }
      const fName = child(el, "m:fName");
      const e = child(el, "m:e");
      return mergeRuns([
        ...(fName ? normaliseChildren(elements(fName)) : []),
        ...(e ? normaliseChildren(elements(e)) : []),
      ]);
    }
    case "m:eqArr":
      return normaliseEqArr(el);
    case "m:box": {
      const props = normaliseProps(child(el, "m:boxPr"), {
        "m:opEmu": "0",
        "m:noBreak": "0",
        "m:diff": "0",
      });
      const e = child(el, "m:e");
      return props === "" && e
        ? normaliseChildren(elements(e))
        : [elNode("m:box", props, [partNode(el, "m:e")])];
    }
    default:
      return [elNode(el.name, rawSignature(el), [])];
  }
}

function normaliseMath(el: XmlElement): NormNode[] {
  let children: NormNode[];
  if (el.name === "m:oMathPara") {
    const maths = elements(el).filter((e) => e.name === "m:oMath");
    children =
      maths.length === 1 && maths[0]
        ? normaliseChildren(elements(maths[0]))
        : [
            elNode(
              "m:m",
              "",
              maths.map((m) =>
                elNode("m:mr", "", [elNode("m:e", "", normaliseChildren(elements(m)))]),
              ),
            ),
          ];
  } else {
    children = normaliseChildren(elements(el));
  }
  const exportedTag = extractTag(children, "  ");
  return exportedTag ? [elNode("tagged", exportedTag.tag, exportedTag.eq)] : children;
}

function nodesEqual(a: readonly NormNode[], b: readonly NormNode[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (!left || !right || left.kind !== right.kind || left.props !== right.props) return false;
    if (left.kind === "run" && right.kind === "run" && left.text !== right.text) return false;
    if (
      left.kind === "el" &&
      right.kind === "el" &&
      (left.name !== right.name || !nodesEqual(left.children, right.children))
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Returns true when `original` (`<m:oMath>` or `<m:oMathPara>`) and `roundTripped` (parsed from
 * `latexToOmml`) represent the same mathematical structure, properties, and characters in order.
 */
export function ommlEquivalent(original: XmlElement, roundTripped: XmlElement): boolean {
  return nodesEqual(normaliseMath(original), normaliseMath(roundTripped));
}
