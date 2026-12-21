/** Symbol, accent, delimiter, and operator tables for OMML → LaTeX conversion (#1037). */

export const OMML_SYMBOLS: Readonly<Record<string, string>> = {
  // Greek lowercase
  α: "\\alpha",
  β: "\\beta",
  γ: "\\gamma",
  δ: "\\delta",
  ε: "\\varepsilon",
  ϵ: "\\epsilon",
  ζ: "\\zeta",
  η: "\\eta",
  θ: "\\theta",
  ϑ: "\\vartheta",
  ι: "\\iota",
  κ: "\\kappa",
  λ: "\\lambda",
  μ: "\\mu",
  ν: "\\nu",
  ξ: "\\xi",
  π: "\\pi",
  ϖ: "\\varpi",
  ρ: "\\rho",
  ϱ: "\\varrho",
  σ: "\\sigma",
  ς: "\\varsigma",
  τ: "\\tau",
  υ: "\\upsilon",
  φ: "\\varphi",
  ϕ: "\\phi",
  χ: "\\chi",
  ψ: "\\psi",
  ω: "\\omega",
  // Greek uppercase (non-Latin shapes)
  Γ: "\\Gamma",
  Δ: "\\Delta",
  Θ: "\\Theta",
  Λ: "\\Lambda",
  Ξ: "\\Xi",
  Π: "\\Pi",
  Σ: "\\Sigma",
  Υ: "\\Upsilon",
  Φ: "\\Phi",
  Ψ: "\\Psi",
  Ω: "\\Omega",
  // Operators, relations, arrows, misc math
  "−": "-",
  "±": "\\pm",
  "∓": "\\mp",
  "×": "\\times",
  "÷": "\\div",
  "·": "\\cdot",
  "⋅": "\\cdot",
  "∗": "\\ast",
  "∘": "\\circ",
  "⊕": "\\oplus",
  "⊗": "\\otimes",
  "≤": "\\le",
  "≥": "\\ge",
  "≠": "\\ne",
  "≈": "\\approx",
  "≡": "\\equiv",
  "∼": "\\sim",
  "≃": "\\simeq",
  "≅": "\\cong",
  "∝": "\\propto",
  "≪": "\\ll",
  "≫": "\\gg",
  "∞": "\\infty",
  "∂": "\\partial",
  "∇": "\\nabla",
  "∈": "\\in",
  "∉": "\\notin",
  "∋": "\\ni",
  "⊂": "\\subset",
  "⊃": "\\supset",
  "⊆": "\\subseteq",
  "⊇": "\\supseteq",
  "∪": "\\cup",
  "∩": "\\cap",
  "∅": "\\emptyset",
  "∀": "\\forall",
  "∃": "\\exists",
  "¬": "\\neg",
  "∧": "\\wedge",
  "∨": "\\vee",
  "→": "\\to",
  "←": "\\leftarrow",
  "↔": "\\leftrightarrow",
  "⇒": "\\Rightarrow",
  "⇐": "\\Leftarrow",
  "⇔": "\\Leftrightarrow",
  "↦": "\\mapsto",
  "↑": "\\uparrow",
  "↓": "\\downarrow",
  "…": "\\dots",
  "⋯": "\\cdots",
  "⋮": "\\vdots",
  "⋱": "\\ddots",
  "′": "'",
  "″": "''",
  "°": "\\text{°}",
  "⟹": "\\Longrightarrow",
  "∖": "\\setminus",
  "∠": "\\angle",
  "⊥": "\\perp",
  "∥": "\\parallel",
  "△": "\\triangle",
  "⟨": "\\langle",
  "⟩": "\\rangle",
  "⌊": "\\lfloor",
  "⌋": "\\rfloor",
  "⌈": "\\lceil",
  "⌉": "\\rceil",
  "‖": "\\|",
  ℝ: "\\mathbb{R}",
  ℤ: "\\mathbb{Z}",
  ℕ: "\\mathbb{N}",
  ℚ: "\\mathbb{Q}",
  ℂ: "\\mathbb{C}",
  ℏ: "\\hbar",
  ℓ: "\\ell",
  ℘: "\\wp",
  ℜ: "\\Re",
  ℑ: "\\Im",
  ℵ: "\\aleph",
  "†": "\\dagger",
  "‡": "\\ddagger",
  // Invisible OMML operators
  "\u2061": "",
  "\u2062": "",
  "\u2063": "",
  "\u2064": "",
};

export const OMML_NARY: Readonly<Record<string, string>> = {
  "∑": "\\sum",
  "∏": "\\prod",
  "∐": "\\coprod",
  "∫": "\\int",
  "∬": "\\iint",
  "∭": "\\iiint",
  "∮": "\\oint",
  "⋃": "\\bigcup",
  "⋂": "\\bigcap",
  "⋁": "\\bigvee",
  "⋀": "\\bigwedge",
};

export const OMML_ACCENTS: Readonly<Record<string, string>> = {
  "\u0302": "\\hat",
  "^": "\\hat",
  "\u02C6": "\\hat",
  "\u0303": "\\tilde",
  "~": "\\tilde",
  "\u02DC": "\\tilde",
  "\u0304": "\\bar",
  "\u00AF": "\\bar",
  "\u0305": "\\overline",
  "\u20D7": "\\vec",
  "→": "\\overrightarrow",
  "\u2190": "\\overleftarrow",
  "\u0307": "\\dot",
  "\u02D9": "\\dot",
  "\u0308": "\\ddot",
  "\u00A8": "\\ddot",
  "\u0306": "\\breve",
  "\u030C": "\\check",
  "\u0301": "\\acute",
  "\u0300": "\\grave",
};

export const OMML_DELIMITERS: Readonly<Record<string, string>> = {
  "": ".",
  "(": "(",
  ")": ")",
  "[": "[",
  "]": "]",
  "{": "\\{",
  "}": "\\}",
  "|": "|",
  "‖": "\\|",
  "⟨": "\\langle",
  "⟩": "\\rangle",
  "〈": "\\langle",
  "〉": "\\rangle",
  "⌊": "\\lfloor",
  "⌋": "\\rfloor",
  "⌈": "\\lceil",
  "⌉": "\\rceil",
  "/": "/",
  "\\": "\\backslash",
};

export const KNOWN_FUNCTIONS: ReadonlySet<string> = new Set([
  "sin",
  "cos",
  "tan",
  "cot",
  "sec",
  "csc",
  "arcsin",
  "arccos",
  "arctan",
  "sinh",
  "cosh",
  "tanh",
  "coth",
  "log",
  "ln",
  "lg",
  "exp",
  "lim",
  "limsup",
  "liminf",
  "max",
  "min",
  "sup",
  "inf",
  "det",
  "dim",
  "ker",
  "gcd",
  "arg",
  "deg",
  "Pr",
  "hom",
]);

export const LIMIT_OPERATORS: ReadonlySet<string> = new Set([
  "\\lim",
  "\\limsup",
  "\\liminf",
  "\\max",
  "\\min",
  "\\sup",
  "\\inf",
  "\\sum",
  "\\prod",
  "\\coprod",
]);

export const OMML_SCRIPTS: Readonly<Record<string, string>> = {
  "double-struck": "\\mathbb",
  script: "\\mathcal",
  fraktur: "\\mathfrak",
  monospace: "\\mathtt",
  "sans-serif": "\\mathsf",
};

export const OMML_INTEGRALS: ReadonlySet<string> = new Set(["∫", "∬", "∭", "∮"]);

export const OMML_BORDER_FLAGS: readonly string[] = [
  "m:hideTop",
  "m:hideBot",
  "m:hideLeft",
  "m:hideRight",
  "m:strikeH",
  "m:strikeV",
  "m:strikeBLTR",
  "m:strikeTLBR",
];

export const OMML_TRACKED_TAGS = ["w:ins", "w:del", "w:moveFrom", "w:moveTo"] as const;

export function escapeLatexText(text: string): string {
  return text
    .replace(/\\/g, "\\textbackslash ")
    .replace(/([%#&_${}])/g, "\\$1")
    .replace(/\^/g, "\\textasciicircum ")
    .replace(/~/g, "\\textasciitilde ");
}

export function convertMathText(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const mapped = OMML_SYMBOLS[ch];
    if (mapped !== undefined) {
      out += mapped.startsWith("\\") && /[A-Za-z]$/.test(mapped) ? `${mapped} ` : mapped;
      continue;
    }
    if ("{}$%#&".includes(ch)) out += `\\${ch}`;
    else if (ch === "_") out += "\\_";
    else if (ch === "^") out += "\\text{\\textasciicircum }";
    else if (ch === "~") out += "\\text{\\textasciitilde }";
    else if (ch === "\\") out += "\\text{\\textbackslash }";
    else if (ch === " " || ch === "\u00A0") out += "\\ ";
    else out += ch;
  }
  return out;
}
