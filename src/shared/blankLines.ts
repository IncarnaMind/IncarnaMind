/**
 * A line left to be filled in or signed ("签订日期：  年  月  日", "甲方（盖章）：", "Signature: ____"):
 * it states nothing until someone writes in it, so no check reads it (#5023). One with anything
 * written in it, or that may be a sentence, isn't one.
 */
const BLANK = "[\\s_＿]";
const EMPTY_DATE = `${BLANK}*年${BLANK}*月${BLANK}*日`;
/** What stands where the answer goes: a rule to write on, or a date with no figures. */
const TO_FILL = `(?:${BLANK}*[_＿]{2,}${BLANK}*|${EMPTY_DATE})`;
const COLON = "\\s*[:：]";
const LABEL = "[\\p{L}\\p{M}（）()/、 ]{1,30}?";

const SIGNED =
  "(?:盖章|签章|签字|签名|公章|签字或盖章|签字盖章|盖公章|加盖公章|seal|signature|signed)";
/** Who signs: a party or its person, so that "双方已签字（盖章）" is not one. */
const SIGNER = "[\\p{Script=Han}、或/]{0,16}(?:方|人|者|代表|单位)";
const SIGNER_SIGNS = `(?:${SIGNER})?\\s*[（(]\\s*${SIGNED}\\s*[)）]`;
/** Labels with nothing after them that ask for a signature or its date, and are never a heading. */
const ASKS =
  "(?:签订日期|签署日期|签字日期|签约日期|日期|签字|签名|盖章|签章|公章|法定代表人|授权代表|法定代表人或授权代表|signature|signed|signed by|by|name|title|date|date signed|witness|seal)";

const FIELD = `(?:${LABEL}${COLON}${TO_FILL}|${SIGNER_SIGNS}(?:${COLON})?(?:${TO_FILL})?|${ASKS}${COLON}(?:${TO_FILL})?|${TO_FILL})`;
const FIELDS = new RegExp(`^\\s*${FIELD}(?:[\\s,，;；]*${FIELD})*\\s*$`, "iu");

const NO_TEXT =
  /^\s*[（([【]?\s*(?:以下无正文|本页无正文|此页无正文|(?:this page (?:is )?)?intentionally (?:left )?blank)[\s.。]*[）)\]】]?\s*$/iu;

export const isLeftBlank = (text: string): boolean =>
  text.length <= 200 && (FIELDS.test(text) || NO_TEXT.test(text));
