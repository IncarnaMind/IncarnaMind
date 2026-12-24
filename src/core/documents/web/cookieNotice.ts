/**
 * Whether what was read of a page is only the notice a site shows until its cookies are accepted
 * (#5152). A page about cookies, and a short item under a banner, are pages like any other.
 */

/** Of a cookie notice there is less than this; a longer text has something else to say. */
const LONGEST_NOTICE = 1500;
/** Besides the notice, less than this is a site's name and its buttons. */
const LEAST_BESIDE = 150;

const NAMES_COOKIES = /\bcookies?\b|小型文本文件/i;
const TOPIC =
  /\bcookies?\b|\bconsent|\bpartners?\b|\bvendors?\b|\bprivacy\b|\btracking\b|\bpersonali[sz]ed\b|\byour (?:choices?|preferences|settings|device|data)\b|\bsubscri|小型文本文件|隐私|同意|合作伙伴|跟踪|追踪|个性化|偏好|设备|设置|选择|订阅/i;
const TO_THE_READER =
  /\b(?:we|us|our|you|your)\b|\b(?:accept|agree|reject|manage|allow)\b|我们|您|你|本网站|本站|接受|拒绝/i;
/** A notice speaks for its site, or asks to be accepted; advice on a browser's cookies does neither. */
const ASKS =
  /\b(?:we|us|our|accept|agree|consent)\b|\bthis (?:web)?site\b|我们|接受|同意|本网站|本站/i;
/** What a page about cookies or privacy calls itself. */
const POLICY =
  /(?:cookies?|privacy)[\s_-]*(?:policy|policies|statement|declaration)|policy on cookies|about[\s_-]cookies|(?:cookies?|隐私|小型文本文件)\s*(?:政策|声明|说明|条款)/i;

const sentencesOf = (text: string) => text.split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/u);

/** `names`: the page's title and address. `readable` counts a text's letters as `snapshotOf` does. */
export function isCookieNotice(
  texts: readonly string[],
  names: readonly string[],
  readable: (text: string) => number,
): boolean {
  if (names.some((name) => POLICY.test(name))) return false;
  const sentences = texts.flatMap(sentencesOf);
  if (readable(sentences.join(" ")) >= LONGEST_NOTICE) return false;
  const notice = (sentence: string) => TOPIC.test(sentence) && TO_THE_READER.test(sentence);
  if (!sentences.some((each) => notice(each) && NAMES_COOKIES.test(each))) return false;
  if (!sentences.some((each) => notice(each) && ASKS.test(each))) return false;
  return readable(sentences.filter((each) => !notice(each)).join(" ")) < LEAST_BESIDE;
}
