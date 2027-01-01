/**
 * Seeded clipboard payloads shaped like the HTML, plain text and images real programs write,
 * in English and Simplified Chinese, for the copy-and-paste walk.
 */
import { random } from "./random";

export type ClipboardSourceKind =
  | "word"
  | "excel"
  | "wps"
  | "google-docs"
  | "google-sheets"
  | "web-page"
  | "chatgpt"
  | "claude"
  | "pdf-viewer"
  | "plain-text"
  | "plain-inline-marks"
  | "plain-literal-signs"
  | "markdown-plain"
  | "picture";

export const CLIPBOARD_SOURCES: readonly ClipboardSourceKind[] = [
  "word",
  "excel",
  "wps",
  "google-docs",
  "google-sheets",
  "web-page",
  "chatgpt",
  "claude",
  "pdf-viewer",
  "plain-text",
  "plain-inline-marks",
  "plain-literal-signs",
  "markdown-plain",
  "picture",
];

export type PasteLanguage = "en" | "zh-CN";

export interface ClipboardFixture {
  kind: ClipboardSourceKind;
  language: PasteLanguage;
  html?: string;
  text: string;
  picture?: { name: string; type: string; bytes: Uint8Array; dataUrl: string };
  /** Visible words/tokens that must arrive once and in order in block-level targets. */
  expectedTokens: string[];
  /** Numbers formatted as shown (percent, currency, dates, leading zeros) that must survive intact. */
  expectedNumbers: string[];
  /** Invisible/disallowed strings (scripts, styles, comments, hidden text, tracking URLs) that must never enter. */
  forbidden: string[];
  /** Expected structural checks when pasted into a block-level target (empty Note, etc.). */
  expectTable?: { rows: number; cols: number; hasMerged?: boolean };
  expectNestedList?: boolean;
  expectCodeBlock?: string;
  expectMath?: string;
  expectPicture?: boolean;
  /** Markdown plain text uses a two-step Undo (1st undo -> raw clipboard text, 2nd -> original). */
  twoStepUndo?: boolean;
  /** Expected inline marks on specific pasted substrings in non-code-block targets. */
  expectInlineMarks?: readonly { text: string; mark: string }[];
  /** Plain-text pastes whose literal signs must never receive inline formatting marks. */
  expectNoInlineMarks?: boolean;
}

/** 1x1 transparent GIF data URL (as tracking pixels in web pages use). */
export const TRACKING_PIXEL_DATA_URL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** Small valid 4x4 PNG for standalone picture paste tests. */
export const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAADklEQVQIW2NgGAWjAAQAAQAAAd6y4h4AAAAASUVORK5CYII=";
export const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;
export const SAMPLE_PNG_BYTES = Uint8Array.from(Buffer.from(SAMPLE_PNG_BASE64, "base64"));

const EN_TOPICS = [
  "harbour",
  "estuary",
  "railway",
  "foundry",
  "reservoir",
  "timber",
  "orchard",
  "windmill",
] as const;

const ZH_TOPICS = ["港口", "渡轮", "铁路", "水库", "林场", "风电", "码头", "航道"] as const;

const EN_METRICS = ["Freight", "Passengers", "Tonnage", "Revenue", "Capacity", "Outflow"] as const;

const ZH_METRICS = ["货运量", "客流量", "吞吐量", "营收额", "库容量", "发电量"] as const;

function uniqueTag(rng: ReturnType<typeof random>, prefix: string): string {
  const num = 1000 + Math.floor(rng.next() * 8999);
  return `${prefix}${num}`;
}

function makeNumbers(rng: ReturnType<typeof random>, lang: PasteLanguage) {
  const pct = `${1 + Math.floor(rng.next() * 88)}.${Math.floor(rng.next() * 9) + 1}%`;
  const raw = 1000 + Math.floor(rng.next() * 89000);
  const comma = raw.toLocaleString("en-US");
  const currency = lang === "en" ? `$${comma}.50` : `¥${comma}.50`;
  const month = String(1 + Math.floor(rng.next() * 9)).padStart(2, "0");
  const day = String(10 + Math.floor(rng.next() * 18));
  const date = lang === "en" ? `2026-${month}-${day}` : `2026年${Number(month)}月${day}日`;
  const leadingZero = `00${100 + Math.floor(rng.next() * 899)}`;
  return { pct, currency, date, leadingZero };
}

function wordFixture(rng: ReturnType<typeof random>, language: PasteLanguage): ClipboardFixture {
  const topic = language === "en" ? rng.pick(EN_TOPICS) : rng.pick(ZH_TOPICS);
  const tag = uniqueTag(rng, "WD");
  const nums = makeNumbers(rng, language);
  const title = language === "en" ? `${tag} ${topic} survey` : `${tag} ${topic}运营简报`;
  const intro =
    language === "en"
      ? `The ${topic} reached ${nums.currency} on ${nums.date} with ${nums.pct} growth.`
      : `${topic}在${nums.date}达到${nums.currency}，同比增长${nums.pct}。`;
  const trackedInserted =
    language === "en" ? `Revised batch ${nums.leadingZero}` : `修订批次${nums.leadingZero}`;
  const trackedDeleted = language === "en" ? `ObsoleteWD${tag}` : `作废旧稿${tag}`;
  const commentText = language === "en" ? `PrivateComment${tag}` : `内部批注${tag}`;
  const hiddenText = `HiddenWord${tag}`;
  const item1 = language === "en" ? `Inspect ${topic} berth` : `核查${topic}泊位`;
  const item1Sub =
    language === "en" ? `Verify code ${nums.leadingZero}` : `核对编号${nums.leadingZero}`;
  const item2 = language === "en" ? `Archive gauge log` : `归档水位日志`;
  const footnoteText = language === "en" ? `FootnoteSource${tag}` : `脚注说明${tag}`;

  const listP = (level: number, marker: string, words: string) =>
    `<p class=MsoListParagraphCxSpMiddle style='margin-left:${36 * level}.0pt;text-indent:-18.0pt;mso-list:l0 level${level} lfo1'><![if !supportLists]><span><span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;</span></span></span><![endif]><span>${words}<o:p></o:p></span></p>`;

  const html =
    `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">` +
    `<head><style>p.MsoNormal{margin:0;}</style></head><body><!--StartFragment-->` +
    `<p class=MsoTitle>${title}<o:p></o:p></p>` +
    `<p class=MsoNormal><a style='mso-comment-reference:AB_1'>${intro}</a>` +
    `<span class=MsoCommentReference><a class=msocomanchor href="#_msocom_1">[AB1]</a></span>` +
    `<span style="mso-hide:all;display:none">${hiddenText}</span><o:p></o:p></p>` +
    `<p class=MsoNormal><del cite="mailto:editor" datetime="2026-03-01">${trackedDeleted}</del><ins cite="mailto:editor" datetime="2026-03-02">${trackedInserted}</ins><o:p></o:p></p>` +
    listP(1, "1.", item1) +
    listP(2, "·", item1Sub) +
    listP(1, "2.", item2) +
    `<p class=MsoNormal>See note<a style='mso-footnote-id:ftn1' href="#_ftn1" name="_ftnref1"><span class=MsoFootnoteReference>[1]</span></a>.<o:p></o:p></p>` +
    `<div style='mso-element:footnote-list'><div style='mso-element:footnote' id=ftn1><p class=MsoFootnoteText>${footnoteText}</p></div></div>` +
    `<div style='mso-element:comment-list'><div class=msocomtxt id=_com_1><p class=MsoCommentText>${commentText}</p></div></div>` +
    `<!--EndFragment--></body></html>`;

  return {
    kind: "word",
    language,
    html,
    text: `${title}\n${intro}\n${trackedInserted}\n1. ${item1}\n- ${item1Sub}\n2. ${item2}`,
    expectedTokens: [title, intro, trackedInserted, item1, item1Sub, item2, footnoteText],
    expectedNumbers: [nums.currency, nums.date, nums.pct, nums.leadingZero],
    forbidden: [commentText, "[AB1]", hiddenText, "p.MsoNormal", trackedDeleted],
    expectNestedList: true,
  };
}

function sheetFixture(
  rng: ReturnType<typeof random>,
  kind: "excel" | "wps" | "google-sheets",
  language: PasteLanguage,
): ClipboardFixture {
  const m1 = language === "en" ? rng.pick(EN_METRICS) : rng.pick(ZH_METRICS);
  const m2 = language === "en" ? "Share" : "占比";
  const tag = uniqueTag(rng, kind === "excel" ? "XL" : kind === "wps" ? "WP" : "GS");
  const nums = makeNumbers(rng, language);
  const banner = language === "en" ? `${tag} Summary` : `${tag} 汇总表`;
  const rowLabel = language === "en" ? `Code ${nums.leadingZero}` : `编号${nums.leadingZero}`;

  const tableRows =
    `<tr><th colspan="3">${banner}</th></tr>` +
    `<tr><th>${language === "en" ? "Item" : "项目"}</th><th>${m1}</th><th>${m2}</th></tr>` +
    `<tr><td style="mso-number-format:'\\@'">${rowLabel}</td><td align="right">${nums.currency}</td><td align="right">${nums.pct}</td></tr>` +
    `<tr><td>${nums.date}</td><td style="mso-number-format:'\\@'">${nums.leadingZero}</td><td>${tag}</td></tr>`;

  let html: string;
  if (kind === "excel") {
    html =
      `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">` +
      `<head><style><!--table{mso-displayed-decimal-separator:"\\.";}.xl65{mso-number-format:"\\@";}--></style></head>` +
      `<body><table border=0 cellpadding=0 cellspacing=0><!--StartFragment-->${tableRows}<!--EndFragment--></table></body></html>`;
  } else if (kind === "wps") {
    html =
      `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">` +
      `<head><style>@font-face{font-family:"宋体";}td{padding:1pt;}</style></head>` +
      `<body><!--StartFragment--><table class=MsoTableGrid border=1>${tableRows}</table><!--EndFragment--></body></html>`;
  } else {
    html =
      `<google-sheets-html-origin><style type="text/css">td{border:1px solid #ccc;}</style>` +
      `<table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0"><tbody>${tableRows}</tbody></table></google-sheets-html-origin>`;
  }

  return {
    kind,
    language,
    html,
    text: `${banner}\n${m1}\t${m2}\n${rowLabel}\t${nums.currency}\t${nums.pct}\n${nums.date}\t${nums.leadingZero}\t${tag}`,
    expectedTokens: [
      banner,
      m1,
      m2,
      rowLabel,
      nums.currency,
      nums.pct,
      nums.date,
      nums.leadingZero,
      tag,
    ],
    expectedNumbers: [nums.currency, nums.pct, nums.date, nums.leadingZero],
    forbidden: ["mso-displayed-decimal-separator", "@font-face", "border:1px solid"],
    expectTable: { rows: 4, cols: 3, hasMerged: true },
  };
}

function googleDocsFixture(
  rng: ReturnType<typeof random>,
  language: PasteLanguage,
): ClipboardFixture {
  const topic = language === "en" ? rng.pick(EN_TOPICS) : rng.pick(ZH_TOPICS);
  const tag = uniqueTag(rng, "GD");
  const nums = makeNumbers(rng, language);
  const heading = language === "en" ? `${tag} ${topic} memo` : `${tag} ${topic}备忘录`;
  const p1 =
    language === "en"
      ? `Budget for ${topic} is ${nums.currency} (${nums.pct}) on ${nums.date}, code ${nums.leadingZero}.`
      : `${topic}预算为${nums.currency}（${nums.pct}），日期${nums.date}，编号${nums.leadingZero}。`;
  const li1 = language === "en" ? `Primary route ${tag}` : `主航线${tag}`;
  const li2 = language === "en" ? `Reserve channel` : `备用航道`;
  const linkWord = language === "en" ? `schedule` : `时刻表`;

  // Google Docs wraps copied HTML in <b style="font-weight:normal" id="docs-internal-guid-...">
  const html =
    `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-${tag}">` +
    `<h2 dir="ltr"><span style="font-weight:700;">${heading}</span></h2>` +
    `<p dir="ltr"><span>${p1} </span><a href="https://docs.example/${tag}"><span>${linkWord}</span></a></p>` +
    `<ul><li dir="ltr"><p dir="ltr"><span>${li1}</span></p><ul><li dir="ltr"><p dir="ltr"><span>${li2}</span></p></li></ul></li></ul>` +
    `</b>`;

  return {
    kind: "google-docs",
    language,
    html,
    text: `${heading}\n${p1} ${linkWord}\n- ${li1}\n  - ${li2}`,
    expectedTokens: [heading, p1, linkWord, li1, li2],
    expectedNumbers: [nums.currency, nums.pct, nums.date, nums.leadingZero],
    forbidden: ["docs-internal-guid"],
    expectNestedList: true,
  };
}

function webPageFixture(rng: ReturnType<typeof random>, language: PasteLanguage): ClipboardFixture {
  const topic = language === "en" ? rng.pick(EN_TOPICS) : rng.pick(ZH_TOPICS);
  const tag = uniqueTag(rng, "WB");
  const nums = makeNumbers(rng, language);
  const heading = language === "en" ? `${tag} ${topic} report` : `${tag} ${topic}公开报告`;
  const body =
    language === "en"
      ? `Output stood at ${nums.currency} (${nums.pct}) on ${nums.date} for lot ${nums.leadingZero}.`
      : `${nums.date}批次${nums.leadingZero}产值为${nums.currency}，占比${nums.pct}。`;
  const linkText = language === "en" ? `source ledger` : `原始台账`;
  const code = `const lot_${tag} = "${nums.leadingZero}";`;
  const scriptSecret = `SCRIPT_TOKEN_${tag}`;
  const styleSecret = `STYLE_TOKEN_${tag}`;
  const hiddenDisplay = `HIDDEN_DISPLAY_${tag}`;
  const hiddenAttr = `HIDDEN_ATTR_${tag}`;
  const hiddenVis = `HIDDEN_VIS_${tag}`;
  const noscriptSecret = `NOSCRIPT_${tag}`;
  const templateSecret = `TEMPLATE_${tag}`;

  const html =
    `<!doctype html><html><head><style>.${styleSecret}{color:red;}</style></head><body>` +
    `<div class="outer"><div class="inner">` +
    `<script>window.__pwn="${scriptSecret}";</script>` +
    `<noscript>${noscriptSecret}</noscript>` +
    `<template><p>${templateSecret}</p></template>` +
    `<h2>${heading}</h2>` +
    `<p>${body} <a class="ext-link" href="https://web.example/${tag}">${linkText}</a></p>` +
    `<span style="display: none">${hiddenDisplay}</span>` +
    `<div hidden>${hiddenAttr}</div>` +
    `<span style="visibility: hidden">${hiddenVis}</span>` +
    `<img src="https://tracker.example/pixel-${tag}.gif" width="1" height="1" alt="">` +
    `<img src="${TRACKING_PIXEL_DATA_URL}" width="1" height="1" alt="">` +
    `<img src="https://cdn.example/photo-${tag}.jpg" width="400" height="300" alt="Photo">` +
    `<pre><code class="language-ts">${code}</code></pre>` +
    `</div></div></body></html>`;

  return {
    kind: "web-page",
    language,
    html,
    text: `${heading}\n${body} ${linkText}\n${code}`,
    expectedTokens: [heading, body, linkText, code],
    expectedNumbers: [nums.currency, nums.pct, nums.date, nums.leadingZero],
    forbidden: [
      scriptSecret,
      styleSecret,
      hiddenDisplay,
      hiddenAttr,
      hiddenVis,
      noscriptSecret,
      templateSecret,
      `tracker.example/pixel-${tag}`,
      `cdn.example/photo-${tag}`,
    ],
    expectCodeBlock: code,
  };
}

function aiReplyFixture(
  rng: ReturnType<typeof random>,
  kind: "chatgpt" | "claude",
  language: PasteLanguage,
): ClipboardFixture {
  const topic = language === "en" ? rng.pick(EN_TOPICS) : rng.pick(ZH_TOPICS);
  const tag = uniqueTag(rng, kind === "chatgpt" ? "CG" : "CL");
  const nums = makeNumbers(rng, language);
  const heading = language === "en" ? `${tag} ${topic} analysis` : `${tag} ${topic}分析`;
  const intro =
    language === "en"
      ? `The ${topic} moved by ${nums.pct} to ${nums.currency} on ${nums.date}.`
      : `${topic}在${nums.date}变动${nums.pct}，达到${nums.currency}。`;
  const latex = `r_{${tag.slice(2)}} = \\frac{12}{100}`;
  const code = `rate = "${nums.pct}" # ${tag}`;
  const copyLabel = kind === "chatgpt" ? "Copy code" : "Copy";

  const katex =
    `<span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML">` +
    `<semantics><mrow><mi>r</mi></mrow><annotation encoding="application/x-tex">${latex}</annotation></semantics>` +
    `</math></span><span class="katex-html" aria-hidden="true"><span>r = 12/100</span></span></span>`;

  const html =
    `<div><h3>${heading}</h3>` +
    `<p>${intro}</p>` +
    `<table><thead><tr><th>${language === "en" ? "Code" : "编号"}</th><th>${language === "en" ? "Amount" : "金额"}</th></tr></thead>` +
    `<tbody><tr><td>${nums.leadingZero}</td><td>${nums.currency}</td></tr></tbody></table>` +
    `<p>${language === "en" ? "Formula:" : "公式："} ${katex}</p>` +
    `<pre><div class="header"><span>python</span><button>${copyLabel}</button></div><code class="language-python">${code}</code></pre>` +
    `</div>`;

  return {
    kind,
    language,
    html,
    text: `${heading}\n${intro}\n${nums.leadingZero}\t${nums.currency}\n${code}`,
    expectedTokens: [heading, intro, nums.leadingZero, nums.currency, code],
    expectedNumbers: [nums.pct, nums.currency, nums.date, nums.leadingZero],
    forbidden: [copyLabel, "r = 12/100"],
    expectTable: { rows: 2, cols: 2 },
    expectCodeBlock: code,
    expectMath: latex,
  };
}

function pdfViewerFixture(
  rng: ReturnType<typeof random>,
  language: PasteLanguage,
): ClipboardFixture {
  const topic = language === "en" ? rng.pick(EN_TOPICS) : rng.pick(ZH_TOPICS);
  const tag = uniqueTag(rng, "PF");
  const nums = makeNumbers(rng, language);

  if (language === "en") {
    const line1 = `The ${tag} ${topic} survey recorded ${nums.currency} across forty berths during the`;
    const line2 = `spring season, representing a ${nums.pct} increase over the prior year on ${nums.date}.`;
    const line3 = `Batch ${nums.leadingZero} completed inspection ahead of schedule without any`;
    const line4 = `recorded interruption to scheduled ferry crossings.`;
    const text = `${line1}\n${line2}\n${line3}\n${line4}`;
    return {
      kind: "pdf-viewer",
      language,
      text,
      expectedTokens: [
        `The ${tag} ${topic} survey recorded ${nums.currency} across forty berths during the spring season, representing a ${nums.pct} increase over the prior year on ${nums.date}.`,
        `Batch ${nums.leadingZero} completed inspection ahead of schedule without any recorded interruption to scheduled ferry crossings.`,
      ],
      expectedNumbers: [nums.currency, nums.pct, nums.date, nums.leadingZero],
      forbidden: [],
    };
  }
  const line1 = `${tag}${topic}春季专项核查录得总营收${nums.currency}，较上年同期增长${nums.pct}，统计`;
  const line2 = `截止日期为${nums.date}，其中编号${nums.leadingZero}泊位按期完成全部例行检验。`;
  const text = `${line1}\n${line2}`;
  return {
    kind: "pdf-viewer",
    language,
    text,
    expectedTokens: [
      `${tag}${topic}春季专项核查录得总营收${nums.currency}，较上年同期增长${nums.pct}，统计截止日期为${nums.date}，其中编号${nums.leadingZero}泊位按期完成全部例行检验。`,
    ],
    expectedNumbers: [nums.currency, nums.pct, nums.date, nums.leadingZero],
    forbidden: [],
  };
}

function plainTextFixture(
  rng: ReturnType<typeof random>,
  language: PasteLanguage,
): ClipboardFixture {
  const topic = language === "en" ? rng.pick(EN_TOPICS) : rng.pick(ZH_TOPICS);
  const tag = uniqueTag(rng, "PT");
  const nums = makeNumbers(rng, language);
  const p1 =
    language === "en"
      ? `${tag} ${topic} report shows ${nums.currency} and ${nums.pct} on ${nums.date}.`
      : `${tag} ${topic}简报显示${nums.date}收入${nums.currency}，增幅${nums.pct}。`;
  const p2 =
    language === "en"
      ? `Reference code ${nums.leadingZero} was confirmed.`
      : `参考编号${nums.leadingZero}已复核确认。`;
  return {
    kind: "plain-text",
    language,
    text: `${p1}\n\n${p2}`,
    expectedTokens: [p1, p2],
    expectedNumbers: [nums.currency, nums.pct, nums.date, nums.leadingZero],
    forbidden: [],
  };
}

function plainInlineMarksFixture(
  rng: ReturnType<typeof random>,
  language: PasteLanguage,
): ClipboardFixture {
  const topic = language === "en" ? rng.pick(EN_TOPICS) : rng.pick(ZH_TOPICS);
  const tag = uniqueTag(rng, "PM");
  const nums = makeNumbers(rng, language);
  if (language === "en") {
    const bold = `up ${nums.pct}`;
    const code = `run_${uniqueTag(rng, "CMD")}`;
    const strike = `400`;
    const highlight = `key ${topic} date`;
    const italic1 = `verified`;
    const italic2 = `signed`;
    const p1 = `${tag} revenue was **${bold}** on ${nums.date}; it was ~~${strike}~~ ${nums.leadingZero} calls.`;
    const p2 = `Run \`${code}\` first. The ==${highlight}== is *${italic1}* and _${italic2}_.`;
    return {
      kind: "plain-inline-marks",
      language,
      text: `${p1}\n\n${p2}`,
      expectedTokens: [
        tag,
        bold,
        nums.date,
        strike,
        nums.leadingZero,
        code,
        highlight,
        italic1,
        italic2,
      ],
      expectedNumbers: [nums.pct, nums.date, nums.leadingZero],
      forbidden: [],
      twoStepUndo: true,
      expectInlineMarks: [
        { text: bold, mark: "bold" },
        { text: strike, mark: "strike" },
        { text: code, mark: "code" },
        { text: highlight, mark: "highlight" },
        { text: italic1, mark: "italic" },
        { text: italic2, mark: "italic" },
      ],
    };
  }
  const bold = `同比增长 ${nums.pct}`;
  const code = `run_${uniqueTag(rng, "CMD")}`;
  const strike = `400`;
  const highlight = `重点${topic}日期`;
  const italic1 = `已复核`;
  const italic2 = `已签发`;
  const p1 = `${tag}营收**${bold}**，${nums.date}原为~~${strike}~~，现为${nums.leadingZero}次。`;
  const p2 = `先运行 \`${code}\`，这是==${highlight}==，状态 *${italic1}* 且 _${italic2}_。`;
  return {
    kind: "plain-inline-marks",
    language,
    text: `${p1}\n\n${p2}`,
    expectedTokens: [
      tag,
      bold,
      nums.date,
      strike,
      nums.leadingZero,
      code,
      highlight,
      italic1,
      italic2,
    ],
    expectedNumbers: [nums.pct, nums.date, nums.leadingZero],
    forbidden: [],
    twoStepUndo: true,
    expectInlineMarks: [
      { text: bold, mark: "bold" },
      { text: strike, mark: "strike" },
      { text: code, mark: "code" },
      { text: highlight, mark: "highlight" },
      { text: italic1, mark: "italic" },
      { text: italic2, mark: "italic" },
    ],
  };
}

function plainLiteralSignsFixture(
  rng: ReturnType<typeof random>,
  language: PasteLanguage,
): ClipboardFixture {
  const tag = uniqueTag(rng, "PL");
  const nums = makeNumbers(rng, language);
  const ident = `snake_case_${uniqueTag(rng, "ID")}`;
  const dunder = `__init__`;
  const power = `2**3**4`;
  const mult = `5*3*2`;
  const call = `f(**kwargs, **opts)`;
  const glob = `*.ts and *.js`;
  const path = `src/_internal_/${uniqueTag(rng, "FP")}.ts`;
  const formula = `$x_1 + x_2 = y$`;
  const footnote =
    language === "en"
      ? `(*) estimated, (**) audited, (*) again`
      : `带*为必填项，带*为选填项；约10~~20人，30~~40天`;
  const text =
    language === "en"
      ? `${tag} keeps ${ident}, ${dunder}, ${power}, ${mult}, ${call}, ${glob}, ${path}, ${formula} and ${footnote} (${nums.leadingZero}).`
      : `${tag}保留 ${ident}、${dunder}、${power}、${mult}、${call}、${glob}、${path}、${formula} 与 ${footnote}（编号${nums.leadingZero}）。`;
  return {
    kind: "plain-literal-signs",
    language,
    text,
    expectedTokens: [
      tag,
      ident,
      dunder,
      power,
      mult,
      call,
      glob,
      path,
      formula,
      footnote,
      nums.leadingZero,
    ],
    expectedNumbers: [nums.leadingZero],
    forbidden: [],
    expectNoInlineMarks: true,
  };
}

function markdownPlainFixture(
  rng: ReturnType<typeof random>,
  language: PasteLanguage,
): ClipboardFixture {
  const topic = language === "en" ? rng.pick(EN_TOPICS) : rng.pick(ZH_TOPICS);
  const tag = uniqueTag(rng, "MD");
  const nums = makeNumbers(rng, language);
  const heading = language === "en" ? `${tag} ${topic} brief` : `${tag} ${topic}摘要`;
  const item1 = language === "en" ? `Total reached ${nums.currency}` : `总额达到${nums.currency}`;
  const item2 =
    language === "en" ? `Growth hit ${nums.pct} on ${nums.date}` : `${nums.date}增长${nums.pct}`;
  const code = `id_${tag} = "${nums.leadingZero}"`;
  const refUrl = `https://md.example/${tag}`;
  const refLabel = language === "en" ? `archive` : `档案`;

  const text = [
    `## ${heading}`,
    "",
    `- **${item1}**`,
    `  - ${item2}`,
    "",
    `| ${language === "en" ? "Code" : "编号"} | ${language === "en" ? "Value" : "数值"} |`,
    "| --- | --- |",
    `| ${nums.leadingZero} | ${nums.currency} |`,
    "",
    "```python",
    code,
    "```",
    "",
    `${language === "en" ? "See" : "参见"} [${refLabel}][1].`,
    "",
    `[1]: ${refUrl}`,
  ].join("\n");

  return {
    kind: "markdown-plain",
    language,
    text,
    expectedTokens: [heading, item1, item2, nums.leadingZero, nums.currency, code, refLabel],
    expectedNumbers: [nums.currency, nums.pct, nums.date, nums.leadingZero],
    forbidden: [`[1]: ${refUrl}`, "| --- |"],
    expectTable: { rows: 2, cols: 2 },
    expectNestedList: true,
    expectCodeBlock: code,
    twoStepUndo: true,
  };
}

function pictureFixture(rng: ReturnType<typeof random>, language: PasteLanguage): ClipboardFixture {
  const tag = uniqueTag(rng, "PIC");
  return {
    kind: "picture",
    language,
    text: "",
    picture: {
      name: `${tag}.png`,
      type: "image/png",
      bytes: SAMPLE_PNG_BYTES,
      dataUrl: SAMPLE_PNG_DATA_URL,
    },
    expectedTokens: [],
    expectedNumbers: [],
    forbidden: [],
    expectPicture: true,
  };
}

export function makeClipboardFixture(
  seed: number,
  kind: ClipboardSourceKind,
  language: PasteLanguage,
): ClipboardFixture {
  const rng = random(seed);
  switch (kind) {
    case "word":
      return wordFixture(rng, language);
    case "excel":
    case "wps":
    case "google-sheets":
      return sheetFixture(rng, kind, language);
    case "google-docs":
      return googleDocsFixture(rng, language);
    case "web-page":
      return webPageFixture(rng, language);
    case "chatgpt":
    case "claude":
      return aiReplyFixture(rng, kind, language);
    case "pdf-viewer":
      return pdfViewerFixture(rng, language);
    case "plain-text":
      return plainTextFixture(rng, language);
    case "plain-inline-marks":
      return plainInlineMarksFixture(rng, language);
    case "plain-literal-signs":
      return plainLiteralSignsFixture(rng, language);
    case "markdown-plain":
      return markdownPlainFixture(rng, language);
    case "picture":
      return pictureFixture(rng, language);
  }
}
