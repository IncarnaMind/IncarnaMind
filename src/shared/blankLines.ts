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
const FORM_LABELS =
  /^(?:签订日期|签署日期|签字日期|签约日期|日期|签字|签名|姓名|名称|盖章|签章|公章|法定代表人|授权代表|法定代表人或授权代表|联系电话|signature|signed|signed by|by|name|title|date|date signed|witness|seal|tenant|purchase order number)$/iu;
const SIGNATURE_LABEL_ZH =
  /^(?:(?:甲方|乙方|丙方|丁方)(?:代表)?|法定代表人|授权代表|签署人|签字人|签名人|(?:项目)?负责人|经办人|申请人|委托人|承租人)(?:的)?(?:签字|签名|签章|盖章|姓名|名称|日期|签署日期|签订日期)$/u;
const ROLE =
  "(?:tenant|supplier|applicant|witness|landlord|representative|company|signatory|manager|director|customer|client|employee|employer|buyer|seller|owner|contractor|officer)";
const SIGNATURE_LABEL_EN = new RegExp(
  `^(?:(?:(?:${ROLE}|authorised|authorized|project|full|first|last|printed)(?:['’]s)?\\s+){1,3}(?:signature|signatory|name|date|seal)|(?:name|signature|date|seal)\\s+of\\s+(?:the\\s+)?(?:authorised\\s+|authorized\\s+)?${ROLE})$`,
  "iu",
);

const NO_TEXT =
  /^[（([【]? ?(?:以下无正文|本页无正文|此页无正文|(?:this page (?:is )?)?intentionally (?:left )?blank)[ .。]*[）)\]】]?$/iu;

/** Whether what stands between two blanks, or after the last one, only labels them. */
function onlyLabels(piece: string): boolean {
  const parts = piece.split(/[:：]/u);
  return parts.every((part, index) => {
    const rest = part.replace(SIGNERS, "").trimEnd();
    const signs = rest === "" && /[)）]/u.test(part);
    if (index === parts.length - 1) return rest === "";
    return (
      signs ||
      FORM_LABELS.test(rest) ||
      SIGNATURE_LABEL_ZH.test(rest) ||
      SIGNATURE_LABEL_EN.test(rest)
    );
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
  return pieces.every(onlyLabels);
}
