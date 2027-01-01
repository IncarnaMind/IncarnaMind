/**
 * The lines of a signature or an address in plain text: they belong together, one under the other,
 * and not each as a paragraph (#5028). A list of names or of things to do, one a line, stays
 * paragraphs, so a run of short lines needs what only these have: a closing, a postcode, a street,
 * or a way to reach somebody on some of its lines.
 */
import { widthOf } from "../../../shared/wrappedLines";

const CLOSING =
  /^(?:--|(?:(?:with|many|my) )*(?:(?:best|kind|kindest|warm|warmest) )?(?:regards|wishes)|best|all the best|(?:yours )?(?:sincerely|faithfully|truly)|sincerely yours|respectfully|(?:many )?thanks|thank you|cheers|此致|敬礼|致礼|敬上|祝好|谢谢|顺颂.{2,4})[,，.!！。]?$/iu;
const REACHES_SOMEBODY =
  /\S@\S+\.\S|(?:https?:\/\/|www\.)\S|(?:\+|(?:\b(?:tel|phone|mobile|fax)\b|电话|手机|传真)[.:：\s]*)\+?\d[\d\s()-]{5,}/iu;
const PLACE =
  /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b|\b[A-Z]{2} \d{5}(?:-\d{4})?$|^\d{1,5}[A-Za-z]?,? .*\b(?:Street|St|Road|Rd|Avenue|Ave|Lane|Square|Quay|Drive|Boulevard|Blvd)\b\.?$|(?:路|街|巷|道)\s*\d+\s*号|邮编|邮政编码/u;

const LIST_ITEM = /^(?:[-*•–>]\s?(?!-)|\d{1,3}[.)、]\s*\D)/u;
const ENDS_A_SENTENCE = /[.!?。！？;；:：]$/u;
const ABBREVIATED = /\b(?:Inc|Ltd|Co|Corp|St|Rd|Ave|Blvd|Dr|Jr|Sr)\.$/u;
const WIDEST = 60;
const MOST_LINES = 8;

const mayBelong = (line: string): boolean =>
  CLOSING.test(line) ||
  (line !== "" &&
    widthOf(line) <= WIDEST &&
    !line.includes("\t") &&
    !LIST_ITEM.test(line) &&
    (!ENDS_A_SENTENCE.test(line) || ABBREVIATED.test(line)));

function belongTogether(run: readonly string[]): boolean {
  if (run.length < 2 || run.length > MOST_LINES) return false;
  if (run.some((line) => CLOSING.test(line))) return true;
  const told = run.filter((line) => REACHES_SOMEBODY.test(line) || PLACE.test(line));
  return told.length > 0 && told.length < run.length;
}

/** The paragraphs of plain text, each as its lines; an empty line stands between two and is none itself. */
export function paragraphsOf(text: string): string[][] {
  // Text that starts with a line break starts a paragraph of its own.
  const paragraphs: string[][] = text === "" || text.startsWith("\n") ? [[""]] : [];
  let run: string[] = [];
  let closed = false;
  const end = () => {
    if (run.length === 0) return;
    // "Best regards," and an empty line: the name and what is under it still sign.
    const together = belongTogether(run) || (closed && run.length > 1 && run.length <= MOST_LINES);
    if (together) paragraphs.push(run);
    else for (const line of run) paragraphs.push([line]);
    closed = CLOSING.test(run.at(-1)?.trim() ?? "");
    run = [];
  };
  for (const line of text.split("\n")) {
    if (mayBelong(line.trim())) run.push(line);
    else {
      end();
      if (line !== "") {
        paragraphs.push([line]);
        closed = false;
      }
    }
  }
  end();
  return paragraphs;
}

/** Which of a text's lines sign it: those under a closing such as "Best regards," and its own line. */
export function signingLines(lines: readonly string[]): ReadonlySet<number> {
  const signing = new Set<number>();
  for (const [from, line] of lines.entries()) {
    if (signing.has(from) || !CLOSING.test(line.trim())) continue;
    for (let at = from; at < lines.length && at <= from + MOST_LINES; at++) {
      const said = lines[at]?.trim() ?? "";
      if (said !== "" && !mayBelong(said)) break;
      signing.add(at);
    }
  }
  return signing;
}
