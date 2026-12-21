/**
 * Pure focus-indicator classifier for `e2e/audit/harness.ts` (#1741).
 * Recognises outlines, shadows, accent fills, gradients, accent borders,
 * focus-revealed pseudo-elements (e.g. `.pane-divider::before` grip dots),
 * and CSS Custom Highlights (e.g. `::highlight(cited-words-focus)` on hidden
 * Citation markers).
 */

export interface BoxStyleSample {
  outlineStyle: string;
  outlineWidth: string;
  outlineColor: string;
  boxShadow?: string;
  backgroundColor: string;
  backgroundImage: string;
  borderTopColor?: string;
  borderTopWidth?: string;
  borderRightColor?: string;
  borderRightWidth?: string;
  borderBottomColor?: string;
  borderBottomWidth?: string;
  borderLeftColor?: string;
  borderLeftWidth?: string;
}

export interface PseudoStyleSample extends BoxStyleSample {
  content: string;
  opacity: number;
  width: number;
  height: number;
}

export interface FocusStyleSample {
  accent: string;
  isTextField: boolean;
  isSeparator: boolean;
  element: BoxStyleSample;
  before: PseudoStyleSample | null;
  after: PseudoStyleSample | null;
  children: readonly BoxStyleSample[];
  row: BoxStyleSample | null;
  cssHighlight: boolean;
}

export interface FocusClassification {
  visibleFocus: boolean;
  indicator: string;
}

const hasOutline = (style: BoxStyleSample): boolean =>
  style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0;

const hasGradient = (value: string): boolean => /(?:linear|radial|conic)-gradient\(/i.test(value);

const accentBorder = (style: BoxStyleSample, accent: string): string | null => {
  const sides: Array<[string | undefined, string | undefined]> = [
    [style.borderTopWidth, style.borderTopColor],
    [style.borderRightWidth, style.borderRightColor],
    [style.borderBottomWidth, style.borderBottomColor],
    [style.borderLeftWidth, style.borderLeftColor],
  ];
  for (const [width, color] of sides) {
    if (width && Number.parseFloat(width) > 0 && color === accent) {
      return `border ${width} ${accent}`;
    }
  }
  return null;
};

const isVisiblePseudo = (pseudo: PseudoStyleSample | null): pseudo is PseudoStyleSample =>
  pseudo !== null && pseudo.opacity > 0 && pseudo.content !== "none" && pseudo.content !== "normal";

const hasNonEmptyPseudoContent = (pseudo: PseudoStyleSample): boolean =>
  pseudo.content !== '""' && pseudo.content !== "''";

export function classifyFocusIndicator(sample: FocusStyleSample): FocusClassification {
  const { accent, element, before, after, children, row } = sample;
  const outlineTargets: BoxStyleSample[] = [
    element,
    ...(before ? [before] : []),
    ...(after ? [after] : []),
    ...children,
    ...(row ? [row] : []),
  ];
  const ringed = outlineTargets.find(hasOutline);
  if (ringed) {
    return {
      visibleFocus: true,
      indicator: `outline ${ringed.outlineWidth} ${ringed.outlineColor}`,
    };
  }

  if (element.boxShadow && element.boxShadow !== "none") {
    return {
      visibleFocus: true,
      indicator: `shadow ${element.boxShadow.slice(0, 50)}`,
    };
  }
  for (const [name, pseudo] of [
    ["::before", before],
    ["::after", after],
  ] as const) {
    if (
      isVisiblePseudo(pseudo) &&
      pseudo.boxShadow &&
      pseudo.boxShadow !== "none" &&
      pseudo.boxShadow.includes(accent)
    ) {
      return {
        visibleFocus: true,
        indicator: `pseudo-shadow ${name} ${pseudo.boxShadow.slice(0, 50)}`,
      };
    }
  }

  if (element.backgroundColor === accent) {
    return { visibleFocus: true, indicator: `fill ${accent}` };
  }
  for (const [name, pseudo] of [
    ["::before", before],
    ["::after", after],
  ] as const) {
    if (isVisiblePseudo(pseudo) && pseudo.backgroundColor === accent) {
      return { visibleFocus: true, indicator: `pseudo-fill ${name} ${accent}` };
    }
  }
  for (const child of [...children, ...(row ? [row] : [])]) {
    if (child.backgroundColor === accent) {
      return { visibleFocus: true, indicator: `child-fill ${accent}` };
    }
  }

  const gradientTargets: Array<[string, BoxStyleSample]> = [
    ["element", element],
    ...(isVisiblePseudo(before) ? [["::before", before] as [string, BoxStyleSample]] : []),
    ...(isVisiblePseudo(after) ? [["::after", after] as [string, BoxStyleSample]] : []),
    ...children.map((c, idx) => [`child[${idx}]`, c] as [string, BoxStyleSample]),
    ...(row ? [["row", row] as [string, BoxStyleSample]] : []),
  ];
  for (const [where, style] of gradientTargets) {
    if (
      hasGradient(style.backgroundImage) &&
      (style.backgroundImage.includes(accent) || sample.isSeparator)
    ) {
      return {
        visibleFocus: true,
        indicator: `gradient ${where} ${style.backgroundImage.slice(0, 60)}`,
      };
    }
  }

  for (const [where, style] of [
    ["element", element],
    ...(isVisiblePseudo(before) ? [["::before", before] as [string, BoxStyleSample]] : []),
    ...(isVisiblePseudo(after) ? [["::after", after] as [string, BoxStyleSample]] : []),
  ] as const) {
    const border = accentBorder(style, accent);
    if (border) {
      return {
        visibleFocus: true,
        indicator: where === "element" ? border : `pseudo-${border} (${where})`,
      };
    }
  }

  for (const [name, pseudo] of [
    ["::before", before],
    ["::after", after],
  ] as const) {
    if (
      isVisiblePseudo(pseudo) &&
      hasNonEmptyPseudoContent(pseudo) &&
      (pseudo.width > 0 || pseudo.height > 0)
    ) {
      return {
        visibleFocus: true,
        indicator: `pseudo ${name} ${pseudo.content.slice(0, 30)}`,
      };
    }
  }

  if (sample.cssHighlight) {
    return { visibleFocus: true, indicator: "highlight cited-words-focus" };
  }

  if (sample.isTextField) {
    const edgeAccent = accentBorder(element, accent) !== null;
    return {
      visibleFocus: true,
      indicator: `caret, edge ${edgeAccent ? "accent" : "unchanged"}`,
    };
  }

  return { visibleFocus: false, indicator: "none" };
}
