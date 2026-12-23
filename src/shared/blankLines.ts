/** Each run of rule and space, and each date with no figures, as one character no line holds. */
const FILL = "\u0001";
const BLANK_RUN = /[\s_＿]+/gu;
const EMPTY_DATE = new RegExp(`[${FILL} _]?年[${FILL} _]?月[${FILL} _]?日`, "gu");
const FILLS = new RegExp(` ?${FILL}(?: ?${FILL})* ?`, "gu");

const SEPARATOR = "[ ,，;；]*";
const SIGNED =
  "(?:盖章|签章|签字|签名|公章|签字或盖章|签字盖章|盖公章|加盖公章|seal|signature|signed)";
/** Who signs: a party or its person, so that "双方已签字（盖章）" is not one. */
const SIGNER = "[\\p{Script=Han}、或/]{0,16}(?:方|人|者|代表|单位)";
const SIGNERS = new RegExp(
  `^(?:${SEPARATOR}(?:${SIGNER} ?)?[（(] ?${SIGNED} ?[)）])*${SEPARATOR}`,
  "iu",
);
/** Labels with nothing after them that ask for a signature or its date, and are never a heading. */
const ASKS =
  /^(?:签订日期|签署日期|签字日期|签约日期|日期|签字|签名|盖章|签章|公章|法定代表人|授权代表|法定代表人或授权代表|signature|signed|signed by|by|name|title|date|date signed|witness|seal)$/iu;

const LABEL = /^[\p{L}\p{M}（）()/、 ]{1,30}$/u;
const SPACED_LETTER = /[^\P{L}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** A label with one of these may be a sentence: "No injuries were reported: ____", "未发现隐患：____". */
const STATES =
  /[已未无不没]|(?:^| )(?:no|not|none|never|is|are|was|were|has|have|had|been|will|did)(?: |$)/iu;

function isLabel(text: string): boolean {
  if (!LABEL.test(text) || STATES.test(text)) return false;
  return SPACED_LETTER.test(text) ? text.split(" ").length <= 4 : text.length <= 12;
}

const NO_TEXT =
  /^[（([【]? ?(?:以下无正文|本页无正文|此页无正文|(?:this page (?:is )?)?intentionally (?:left )?blank)[ .。]*[）)\]】]?$/iu;

/** Whether what stands between two blanks, or after the last one, only labels them. */
function onlyLabels(piece: string, filled: boolean): boolean {
  const parts = piece.split(/[:：]/u);
  return parts.every((part, index) => {
    const rest = part.replace(SIGNERS, "").trimEnd();
    const signs = rest === "" && /[)）]/u.test(part);
    if (index === parts.length - 1) return rest === "";
    const beforeBlank = filled && index === parts.length - 2 && parts.at(-1)?.trim() === "";
    return signs || ASKS.test(rest) || (beforeBlank && isLabel(rest));
  });
}

/**
 * A line left to be filled in or signed ("签订日期：  年  月  日", "甲方（盖章）：", "Signature: ____"):
 * it states nothing until someone writes in it, so no check reads it (#5023). One with anything
 * written in it, or that may be a sentence, isn't one.
 */
export function isLeftBlank(text: string): boolean {
  if (text.length > 200) return false;
  const line = text
    .trim()
    .replace(BLANK_RUN, (run) => {
      const rules = run.replace(/\s/gu, "").length;
      return rules >= 2 ? FILL : rules === 1 ? "_" : " ";
    })
    .replace(EMPTY_DATE, FILL)
    .replace(FILLS, FILL);
  if (NO_TEXT.test(line)) return true;
  if (!/[:：)）]/u.test(line) && !line.includes(FILL)) return false;
  const pieces = line.split(FILL);
  return pieces.every((piece, index) => onlyLabels(piece, index < pieces.length - 1));
}
