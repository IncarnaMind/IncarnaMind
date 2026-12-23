const HANDLES = /\[(?:cite:|:(?=[1-9]))[^\]]*\]/gu;
const TAG = `\`?${HANDLES.source}\`?`;
const TAGS = new RegExp(`${TAG}(?:\\s*(?:[,，、;；&]|and|or|和|及|与|或)?\\s*${TAG})*`, "gu");

const LEADS_EN =
  "(?<!\\p{L})(?:(?:according|based)\\s+)?(?:by|in|from|of|per|with|to|on|at|see|via|against|under|than|match(?:es)?|contradicts?|cites?)";
const LEADS_ZH = "参见|(?<![意可常])见|来自|出自|引自|根据|依据|按照|符合|引用";
/** Words that lead on only where the clause runs on after them: “在…中”, “由…支持”. */
const LEADS_ON_ZH =
  "(?<![理自])由|被|(?<![根依证数收单票占])据|按|(?<![存现实正所])在|从|(?<!参)与|(?<!总)和";
const LEADS = new RegExp(`(?:${LEADS_EN}|${LEADS_ZH})\\s*$`, "iu");
const LEADS_ON = new RegExp(`(?:${LEADS_ON_ZH})\\s*$`, "u");
const RUNS_ON = /^\s*\p{Script=Han}/u;

const OPENS =
  /(?:^|[.!?;:,。！？；：，]|(?<!\p{L})(?:and|but|as|while|because|since|that)|但|而|因为|所以)\s*$/iu;
const SAYS =
  /^(?:'s|’s|\s+(?:says?|states?|shows?|gives?|names?|lists?|puts?|has|is|confirms?|supports?|reads|records?|sets?|writes|mentions?|contradicts?|does|doesn['’]t|only|also)(?!\p{L})|\s*(?:显示|写|记载|载明|说|指出|表明|列|给出|称|中|里|上|支持|证实|确认|提到|规定|注明|明确|没有|未|的))/iu;

const GONE = "\u0000";
const STOPS = "[\\s,，、;；:：–—-]*";
const BRACKETED = new RegExp(`\\s*[(（]${STOPS}${GONE}${STOPS}[)）]`, "gu");
const OPENING = new RegExp(`([(（])${STOPS}${GONE}${STOPS}`, "gu");
const CLOSING = new RegExp(`${STOPS}${GONE}(?=\\s*(?:[)）.。!！?？]|$))`, "gu");
const LISTED = new RegExp(`([,，、;；])\\s*${GONE}\\s*[,，、;；]`, "gu");
const BETWEEN = new RegExp(`(\\s*)${GONE}(\\s*)([,，、;；:：]?)`, "gu");

/**
 * The reason an AI gives for its verdict without the handles only the AI knows a Passage by, as the
 * User reads it on the card. Where the words lean on one ("is supported by [:1.3iv]"), its
 * Document's name stands there, or "the source" with no name to give.
 */
export function reasonWithoutHandles(
  reason: string,
  nameOf: (tag: string) => string | null,
): string {
  const marked = reason.replace(TAGS, (tags, ...rest) => {
    const [at, whole] = rest.slice(-2) as [number, string];
    const before = whole.slice(0, at);
    const after = whole.slice(at + tags.length);
    const leansOn =
      LEADS.test(before) ||
      (LEADS_ON.test(before) && RUNS_ON.test(after)) ||
      (OPENS.test(before) && SAYS.test(after));
    if (!leansOn) return GONE;
    const names = new Set((tags.match(HANDLES) ?? []).map(nameOf).filter(Boolean));
    const chinese = /\p{Script=Han}/u.test(before + after);
    if (names.size === 0) return chinese ? "来源" : "the source";
    return [...names].map((name) => `“${name}”`).join(chinese ? "、" : ", ");
  });
  if (marked === reason) return reason;
  return marked
    .replace(BRACKETED, "")
    .replace(OPENING, "$1")
    .replace(CLOSING, "")
    .replace(LISTED, "$1")
    .replace(BETWEEN, (_, left: string, right: string, stop: string) =>
      stop || !(left || right) ? stop : " ",
    )
    .trim();
}
